import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

beforeEach(resetTestDatabase);

describe("visibility: board column totals exclude internal tasks", () => {
  it("omits the internal task's id (and its custom field value) for a caller without task:read_internal", async () => {
    const ctx = await createVisibilityWorkspace();

    const [field] = await db
      .insert(schema.customFieldDefinitionTable)
      .values({
        projectId: ctx.project.id,
        name: "Score",
        type: "number",
      })
      .returning();

    await db.insert(schema.customFieldValueTable).values([
      { taskId: ctx.sharedTask.id, fieldId: field.id, value: "100" },
      { taskId: ctx.internalTask.id, fieldId: field.id, value: "50" },
    ]);

    await db
      .update(schema.projectTable)
      .set({ totalsFieldId: field.id })
      .where(eq(schema.projectTable.id, ctx.project.id));

    // Privileged caller (task:read_internal): board column carries every
    // task in "to-do", including the internal ones (internalTask and its
    // internal subtask, internalChild, both seeded by the fixture there).
    const staffBoardRes = await ctx.asStaff(`/task/tasks/${ctx.project.id}`);
    expect(staffBoardRes.status).toBe(200);
    const staffBoard = await staffBoardRes.json();
    expect(staffBoard.data.totalsFieldId).toBe(field.id);
    const staffColumn = staffBoard.data.columns.find(
      (column: { slug: string }) => column.slug === "to-do",
    );
    expect(
      staffColumn.tasks.map((task: { id: string }) => task.id).sort(),
    ).toEqual(
      [ctx.sharedTask.id, ctx.internalTask.id, ctx.internalChild.id].sort(),
    );

    // Non-privileged caller: the column's tasks (the only thing the web
    // totals calc ever sums over) must contain only the shared task.
    const clientBoardRes = await ctx.asClient(`/task/tasks/${ctx.project.id}`);
    expect(clientBoardRes.status).toBe(200);
    const clientBoard = await clientBoardRes.json();
    const clientColumn = clientBoard.data.columns.find(
      (column: { slug: string }) => column.slug === "to-do",
    );
    expect(clientColumn.tasks.map((task: { id: string }) => task.id)).toEqual([
      ctx.sharedTask.id,
    ]);

    // The custom-field-values endpoint that the web client joins against
    // column.tasks must also drop the internal task's value row, so even
    // if the client somehow had the task id, no value would resolve.
    const clientValuesRes = await ctx.asClient(
      `/custom-field/project/${ctx.project.id}/values`,
    );
    expect(clientValuesRes.status).toBe(200);
    const clientValues = await clientValuesRes.json();
    expect(
      clientValues.map((value: { taskId: string }) => value.taskId),
    ).toEqual([ctx.sharedTask.id]);
    expect(
      clientValues.find(
        (value: { taskId: string }) => value.taskId === ctx.sharedTask.id,
      ).value,
    ).toBe("100");

    const staffValuesRes = await ctx.asStaff(
      `/custom-field/project/${ctx.project.id}/values`,
    );
    const staffValues = await staffValuesRes.json();
    expect(
      staffValues.map((value: { taskId: string }) => value.taskId).sort(),
    ).toEqual([ctx.sharedTask.id, ctx.internalTask.id].sort());
  });
});
