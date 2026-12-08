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
        // Round-5 security review (issue #14): a plain, unlocked read of
        // the descendant set here is a TOCTOU gap -- a concurrent
        // `POST /task-relation` can lock one of these descendants, read
        // its still-pre-flip visibility (this transaction hasn't
        // committed), and link a brand-new subtask under it that
        // inherits "shared" because the descendant wasn't internal yet
        // at that read. That new relation commits before this
        // transaction's cascade UPDATE below ever touches the row, so
        // the computed-once list above would never include the new task.
        //
        // Lock every descendant row found so far, then recompute the
        // descendant list under those locks and repeat until the set
        // stops growing. Locking a descendant forces any concurrent
        // `create-task-relation` targeting it as a relation source to
        // wait for this transaction (it takes the same row lock via
        // `lockTaskRow` before reading visibility or inserting), so a
        // link that raced in before we locked its target shows up on the
        // next recompute, and a link attempted after is simply blocked
        // until this transaction commits and sees the real value.
        let descendantIds = await listSubtaskDescendantIds(tx, id);
        const lockedIds = new Set<string>();
        while (true) {
          const toLock = descendantIds.filter((did) => !lockedIds.has(did));
          if (toLock.length === 0) break;
          // Deterministic order before the multi-row lock, the same
          // convention `create-task-relation.ts` uses for its own
          // multi-row lock -- without it, two concurrent visibility-flip
          // calls whose descendant sets overlap could take these row
          // locks in different orders and deadlock (Postgres `40P01`).
          await tx
            .select({ id: taskTable.id })
            .from(taskTable)
            .where(inArray(taskTable.id, toLock))
            .orderBy(taskTable.id)
            .for("update", { of: taskTable });
          for (const did of toLock) lockedIds.add(did);
          descendantIds = await listSubtaskDescendantIds(tx, id);
          if (descendantIds.every((did) => lockedIds.has(did))) break;
        }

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
