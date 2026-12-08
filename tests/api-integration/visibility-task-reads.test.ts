import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";

beforeEach(resetTestDatabase);

describe("visibility: secondary task reads", () => {
  it("ticket lookup 404s internal task without leaking via a different status", async () => {
    const ctx = await createVisibilityWorkspace();

    const clientRes = await ctx.asClient(
      `/task/by-ticket-id/VIS-${ctx.internalTask.number}`,
    );
    expect(clientRes.status).toBe(404);
    expectNoInternal(await clientRes.text(), ctx);

    const staffRes = await ctx.asStaff(
      `/task/by-ticket-id/VIS-${ctx.internalTask.number}`,
    );
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.text();
    expect(ctx.markers.some((marker) => staffBody.includes(marker))).toBe(true);
  });

  it("assigned list and count skip internal tasks assigned to the caller", async () => {
    const ctx = await createVisibilityWorkspace();

    // The fixture's `member`-role staff lacks task:assign, and this test is
    // about the read path's visibility filter, not the assign permission;
    // assign directly rather than going through that unrelated check. Both
    // the shared and the internal task go to the client, so the list stays
    // selective rather than coincidentally empty.
    await db
      .update(schema.taskTable)
      .set({ userId: ctx.client.id })
      .where(
        inArray(schema.taskTable.id, [ctx.sharedTask.id, ctx.internalTask.id]),
      );

    const listRes = await ctx.asClient(
      `/task/assigned?workspaceId=${ctx.workspace.id}`,
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.tasks.map((task: { id: string }) => task.id)).toEqual([
      ctx.sharedTask.id,
    ]);
    expectNoInternal(JSON.stringify(listBody), ctx);

    const countRes = await ctx.asClient(
      `/task/assigned?workspaceId=${ctx.workspace.id}&countOnly=true`,
    );
    expect(countRes.status).toBe(200);
    const countBody = await countRes.json();
    expect(countBody.total).toBe(1);
  });

  it("project statistics count only shared tasks for callers without read_internal", async () => {
    const ctx = await createVisibilityWorkspace();

    const clientRes = await ctx.asClient(
      `/project?workspaceId=${ctx.workspace.id}`,
    );
    expect(clientRes.status).toBe(200);
    const clientBody = await clientRes.json();
    const clientProject = clientBody.find(
      (project: { id: string }) => project.id === ctx.project.id,
    );
    expect(clientProject.statistics.totalTasks).toBe(1);

    const staffRes = await ctx.asStaff(
      `/project?workspaceId=${ctx.workspace.id}`,
    );
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json();
    const staffProject = staffBody.find(
      (project: { id: string }) => project.id === ctx.project.id,
    );
    expect(staffProject.statistics.totalTasks).toBe(3);
  });

  it("project list hides the true task-number count from callers without read_internal", async () => {
    const ctx = await createVisibilityWorkspace();
    // The fixture's project has 3 tasks total (1 shared, 2 internal) and
    // its `lastTaskNumber` is set to 3 to match.

    const clientRes = await ctx.asClient(
      `/project?workspaceId=${ctx.workspace.id}`,
    );
    expect(clientRes.status).toBe(200);
    const clientBody = await clientRes.json();
    const clientProject = clientBody.find(
      (project: { id: string }) => project.id === ctx.project.id,
    );
    // The client can only see the one shared task, numbered 1 -- not the
    // true counter of 3, which would otherwise reveal that two higher-
    // numbered (internal) tasks exist.
    expect(clientProject.lastTaskNumber).toBe(1);

    const staffRes = await ctx.asStaff(
      `/project?workspaceId=${ctx.workspace.id}`,
    );
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json();
    const staffProject = staffBody.find(
      (project: { id: string }) => project.id === ctx.project.id,
    );
    expect(staffProject.lastTaskNumber).toBe(3);
  });

  it("single project read hides the true task-number count from callers without read_internal", async () => {
    const ctx = await createVisibilityWorkspace();

    const clientRes = await ctx.asClient(`/project/${ctx.project.id}`);
    expect(clientRes.status).toBe(200);
    const clientBody = await clientRes.json();
    expect(clientBody.lastTaskNumber).toBe(1);

    const staffRes = await ctx.asStaff(`/project/${ctx.project.id}`);
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.json();
    expect(staffBody.lastTaskNumber).toBe(3);
  });

  it("custom field filter values skip values set on internal tasks", async () => {
    const ctx = await createVisibilityWorkspace();
    const internalValueMarker = `INTERNAL-FIELD-VALUE-${randomUUID()}`;

    const [field] = await db
      .insert(schema.customFieldDefinitionTable)
      .values({
        projectId: ctx.project.id,
        name: "Severity",
        type: "text",
        required: false,
      })
      .returning();
    if (!field) throw new Error("Failed to seed custom field definition");

    await db.insert(schema.customFieldValueTable).values([
      { taskId: ctx.sharedTask.id, fieldId: field.id, value: "shared-value" },
      {
        taskId: ctx.internalTask.id,
        fieldId: field.id,
        value: internalValueMarker,
      },
    ]);

    const clientRes = await ctx.asClient(
      `/custom-field/project/${ctx.project.id}/filter-values`,
    );
    expect(clientRes.status).toBe(200);
    const clientBody: { fieldId: string; values: string[] }[] =
      await clientRes.json();
    const clientField = clientBody.find((f) => f.fieldId === field.id);
    expect(clientField?.values).toEqual(["shared-value"]);

    const staffRes = await ctx.asStaff(
      `/custom-field/project/${ctx.project.id}/filter-values`,
    );
    expect(staffRes.status).toBe(200);
    const staffBody: { fieldId: string; values: string[] }[] =
      await staffRes.json();
    const staffField = staffBody.find((f) => f.fieldId === field.id);
    expect([...(staffField?.values ?? [])].sort()).toEqual(
      ["shared-value", internalValueMarker].sort(),
    );
  });

  it("workspace labels hide labels attached to internal tasks", async () => {
    const ctx = await createVisibilityWorkspace();
    const labelMarker = `INTERNAL-LABEL-${randomUUID()}`;
    await db.insert(schema.labelTable).values({
      workspaceId: ctx.workspace.id,
      taskId: ctx.internalTask.id,
      name: labelMarker,
      color: "#000000",
    });

    const clientRes = await ctx.asClient(
      `/label/workspace/${ctx.workspace.id}`,
    );
    expect(clientRes.status).toBe(200);
    expect(await clientRes.text()).not.toContain(labelMarker);

    const staffRes = await ctx.asStaff(`/label/workspace/${ctx.workspace.id}`);
    expect(staffRes.status).toBe(200);
    expect(await staffRes.text()).toContain(labelMarker);
  });
});
