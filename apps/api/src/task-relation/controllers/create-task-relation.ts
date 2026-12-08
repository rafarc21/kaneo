import { and, eq, inArray, or } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  projectTable,
  taskRelationTable,
  taskTable,
} from "../../database/schema";
import { publishEvent } from "../../events";
import { assertProjectAccess } from "../../project-access/assert-project-access";
import { listSubtaskDescendantIds } from "../../task/list-subtask-descendant-ids";

async function createTaskRelation({
  sourceTaskId,
  targetTaskId,
  relationType,
  userId,
  workspaceId,
}: {
  sourceTaskId: string;
  targetTaskId: string;
  relationType: string;
  userId: string;
  workspaceId: string;
}) {
  if (sourceTaskId === targetTaskId) {
    throw new HTTPException(400, {
      message: "Cannot create a relation between a task and itself",
    });
  }

  const { relation, sourceTask } = await db.transaction(async (tx) => {
    // Serialize relation creation with project moves before validating either
    // workspace. A move must see this relation or this request must see the move.
    await tx
      .select({ id: projectTable.id })
      .from(projectTable)
      .where(
        inArray(
          projectTable.id,
          tx
            .select({ projectId: taskTable.projectId })
            .from(taskTable)
            .where(inArray(taskTable.id, [sourceTaskId, targetTaskId])),
        ),
      )
      .orderBy(projectTable.id)
      .for("share");
    // Locked (not a plain read) because this transaction's subtask-
    // inheritance check below acts on `sourceTask.visibility`. Without the
    // lock, a concurrent `PUT /task/visibility/:id` on this same source task
    // could commit a flip in between this read and this transaction's
    // commit, and this transaction would still act on the stale
    // pre-flip value it already read.
    const [sourceTask] = await tx
      .select({
        id: taskTable.id,
        projectId: taskTable.projectId,
        workspaceId: projectTable.workspaceId,
        visibility: taskTable.visibility,
      })
      .from(taskTable)
      .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
      .where(
        and(
          eq(taskTable.id, sourceTaskId),
          eq(projectTable.workspaceId, workspaceId),
        ),
      )
      .limit(1)
      .for("update", { of: taskTable });

    if (!sourceTask) {
      // Identical to the target-missing message below -- the middleware
      // ahead of this controller already unifies the hidden-vs-missing
      // text for source and target; this is unreachable except through a
      // TOCTOU race, but must not reintroduce a distinct message if it is.
      throw new HTTPException(404, {
        message: "Source or target task not found",
      });
    }

    const [targetTask] = await tx
      .select({
        id: taskTable.id,
        projectId: taskTable.projectId,
        workspaceId: projectTable.workspaceId,
      })
      .from(taskTable)
      .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
      .where(
        and(
          eq(taskTable.id, targetTaskId),
          eq(projectTable.workspaceId, workspaceId),
        ),
      )
      .limit(1);

    if (!targetTask) {
      // A genuinely nonexistent target must read identically to a hidden
      // one (round-4 security review, issue #12, finding 3) -- otherwise
      // the two cases are distinguishable by error text alone.
      throw new HTTPException(404, {
        message: "Source or target task not found",
      });
    }

    await assertProjectAccess(userId, targetTask.projectId);

    const existing = await tx
      .select({ id: taskRelationTable.id })
      .from(taskRelationTable)
      .where(
        and(
          eq(taskRelationTable.relationType, relationType),
          or(
            and(
              eq(taskRelationTable.sourceTaskId, sourceTaskId),
              eq(taskRelationTable.targetTaskId, targetTaskId),
            ),
            and(
              eq(taskRelationTable.sourceTaskId, targetTaskId),
              eq(taskRelationTable.targetTaskId, sourceTaskId),
            ),
          ),
        ),
      )
      .limit(1);

    if (existing.length > 0) {
      throw new HTTPException(409, {
        message: "This relation already exists",
      });
    }

    const [relation] = await tx
      .insert(taskRelationTable)
      .values({
        sourceTaskId,
        targetTaskId,
        relationType,
      })
      .returning();

    if (!relation) {
      throw new HTTPException(500, {
        message: "Failed to create task relation",
      });
    }

    // A subtask linked under an internal parent inherits internal
    // immediately, along with any descendants it already had -- a hidden
    // parent can't have a visible child anywhere in its tree.
    if (relationType === "subtask" && sourceTask.visibility === "internal") {
      const existingDescendantIds = await listSubtaskDescendantIds(
        tx,
        targetTaskId,
      );
      await tx
        .update(taskTable)
        .set({ visibility: "internal" })
        .where(inArray(taskTable.id, [targetTaskId, ...existingDescendantIds]));
    }

    return { relation, sourceTask };
  });

  await publishEvent("task-relation.created", {
    ...relation,
    taskId: sourceTaskId,
    projectId: sourceTask.projectId,
    userId,
  });

  return relation;
}

export default createTaskRelation;
