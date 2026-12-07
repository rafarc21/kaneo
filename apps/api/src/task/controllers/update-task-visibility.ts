import { and, eq, inArray, ne } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import { taskRelationTable, taskTable } from "../../database/schema";
import { publishEvent } from "../../events";
import type { Visibility } from "../../visibility/visibility";
import { listSubtaskDescendantIds } from "../list-subtask-descendant-ids";
import { withLockedTask } from "./with-locked-task";

async function updateTaskVisibility(
  id: string,
  visibility: Visibility,
  actorId: string,
): Promise<{ id: string; visibility: Visibility; cascadedTaskIds: string[] }> {
  const { before, after, workspaceId } = await withLockedTask(
    id,
    async (tx) => {
      // A subtask can't go back to shared while its parent is internal --
      // flip the parent first. Check every subtask relation targeting this
      // task, not just the first one found.
      if (visibility === "shared") {
        const parents = await tx
          .select({ parentVisibility: taskTable.visibility })
          .from(taskRelationTable)
          .innerJoin(
            taskTable,
            eq(taskRelationTable.sourceTaskId, taskTable.id),
          )
          .where(
            and(
              eq(taskRelationTable.targetTaskId, id),
              eq(taskRelationTable.relationType, "subtask"),
            ),
          );
        if (parents.some((parent) => parent.parentVisibility === "internal")) {
          throw new HTTPException(409, {
            message: "Parent task is internal",
          });
        }
      }

      const [updatedTask] = await tx
        .update(taskTable)
        .set({ visibility })
        .where(eq(taskTable.id, id))
        .returning();

      if (!updatedTask) {
        throw new HTTPException(500, {
          message: "Failed to update task visibility",
        });
      }

      let cascadedTaskIds: string[] = [];
      if (visibility === "internal") {
        const descendantIds = await listSubtaskDescendantIds(tx, id);
        if (descendantIds.length > 0) {
          const changed = await tx
            .update(taskTable)
            .set({ visibility: "internal" })
            .where(
              and(
                inArray(taskTable.id, descendantIds),
                ne(taskTable.visibility, "internal"),
              ),
            )
            .returning({ id: taskTable.id });
          cascadedTaskIds = changed.map((row) => row.id);
        }
      }

      return { updatedTask, cascadedTaskIds };
    },
  );

  const { updatedTask, cascadedTaskIds } = after;

  await publishEvent("task.visibility_changed", {
    taskId: updatedTask.id,
    projectId: updatedTask.projectId,
    workspaceId,
    visibility: updatedTask.visibility,
    previous: before.visibility,
    cascadedTaskIds,
    userId: actorId,
  });

  return {
    id: updatedTask.id,
    visibility: updatedTask.visibility,
    cascadedTaskIds,
  };
}

export default updateTaskVisibility;
