import { eq, getTableColumns } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import { projectTable, taskTable } from "../../database/schema";

export type TaskTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];

// Locks a task row (joined with its project, for `workspaceId`) inside an
// already-open transaction `tx`. The single query every other "read a
// task's current value under a lock" call site should go through, so a
// concurrent `PUT /task/visibility/:id` (which also locks via this same
// query, through `withLockedTask` below) can never commit a flip in the
// gap between one of those reads and its own transaction's commit.
// Returns `undefined` rather than throwing, so callers that need a
// different not-found message (e.g. a boundary-preserving "Source or
// target task not found") can supply their own.
export async function lockTaskRow(tx: TaskTransaction, id: string) {
  const [row] = await tx
    .select({
      before: getTableColumns(taskTable),
      workspaceId: projectTable.workspaceId,
    })
    .from(taskTable)
    .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
    .where(eq(taskTable.id, id))
    .for("update", { of: taskTable });
  return row;
}

export async function withLockedTask<T>(
  id: string,
  mutate: (
    tx: TaskTransaction,
    before: typeof taskTable.$inferSelect,
  ) => Promise<T>,
) {
  return db.transaction(async (tx) => {
    const row = await lockTaskRow(tx, id);
    if (!row) throw new HTTPException(404, { message: "Task not found" });
    return { ...row, after: await mutate(tx, row.before) };
  });
}
