import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { BOARD_DESCRIPTION_MAX_BYTES } from "../../apps/api/src/task/description-pages";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";

beforeEach(resetTestDatabase);

type BoardTask = {
  id: string;
  subtaskCounts: { completed: number; total: number };
};
type Board = {
  columns: { tasks: BoardTask[] }[];
  archivedTasks: BoardTask[];
  plannedTasks: BoardTask[];
};

function allTasks(board: Board): BoardTask[] {
  return [
    ...board.columns.flatMap((column) => column.tasks),
    ...board.archivedTasks,
    ...board.plannedTasks,
  ];
}

function allTaskIds(board: Board) {
  return allTasks(board).map((task) => task.id);
}

describe("visibility: board, detail and subtask counts", () => {
  it("board omits internal tasks and counts for client", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asClient(`/task/tasks/${ctx.project.id}`);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(allTaskIds(body.data)).toEqual([ctx.sharedTask.id]);
    expect(body.pagination.total).toBe(1);
    expectNoInternal(JSON.stringify(body), ctx);
  });

  it("board subtask counts exclude internal children", async () => {
    const ctx = await createVisibilityWorkspace();

    const clientRes = await ctx.asClient(`/task/tasks/${ctx.project.id}`);
    expect(clientRes.status).toBe(200);
    const clientBody = await clientRes.json();
    const clientShared = allTasks(clientBody.data).find(
      (task) => task.id === ctx.sharedTask.id,
    );
    expect(clientShared?.subtaskCounts).toEqual({ completed: 0, total: 0 });

    const staffRes = await ctx.asStaff(`/task/tasks/${ctx.project.id}`);
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json();
    const staffShared = allTasks(staffBody.data).find(
      (task) => task.id === ctx.sharedTask.id,
    );
    expect(staffShared?.subtaskCounts).toEqual({ completed: 0, total: 1 });
  });

  it("description matches skip internal tasks", async () => {
    const ctx = await createVisibilityWorkspace();
    const marker = `needle${randomUUID().replace(/-/g, "")}`;
    const bigDescription = `${"x".repeat(BOARD_DESCRIPTION_MAX_BYTES + 10)} ${marker}`;
    await db
      .update(schema.taskTable)
      .set({ description: bigDescription })
      .where(eq(schema.taskTable.id, ctx.internalTask.id));

    const clientRes = await ctx.asClient(
      `/task/description-matches/${ctx.project.id}?query=${marker}`,
    );
    expect(clientRes.status).toBe(200);
    const clientBody = await clientRes.json();
    expect(clientBody.ids).toEqual([]);

    const staffRes = await ctx.asStaff(
      `/task/description-matches/${ctx.project.id}?query=${marker}`,
    );
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json();
    expect(staffBody.ids).toEqual([ctx.internalTask.id]);
  });
});
