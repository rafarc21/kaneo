import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

beforeEach(resetTestDatabase);

function request(
  path: string,
  method: string,
  body?: unknown,
): Promise<Response> {
  const { app } = createApp();
  return app.request(`/api${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function createWorkspaceRoleRow(
  workspaceId: string,
  role: string,
  permission: Record<string, string[]>,
) {
  await db.insert(schema.workspaceRoleTable).values({
    workspaceId,
    role,
    permission: JSON.stringify(permission),
  });
}

async function seedSourceAndDestination(workspaceId: string) {
  const { project, columns } = await createProjectFixture({ workspaceId });

  const [internalTask] = await db
    .insert(schema.taskTable)
    .values({
      projectId: project.id,
      title: "Internal task",
      status: "to-do",
      columnId: columns.todo.id,
      number: 1,
      visibility: "internal",
    })
    .returning();
  const [sharedTask] = await db
    .insert(schema.taskTable)
    .values({
      projectId: project.id,
      title: "Shared task",
      status: "to-do",
      columnId: columns.todo.id,
      number: 2,
      visibility: "shared",
    })
    .returning();

  const labelMarker = `INTERNAL-LABEL-${randomUUID()}`;
  const [internalLabel] = await db
    .insert(schema.labelTable)
    .values({
      workspaceId,
      taskId: internalTask.id,
      name: labelMarker,
      color: "#abc123",
    })
    .returning();

  return { project, sharedTask, internalLabel, labelMarker };
}

// `addLabel`'s `value` is a label id, not a task id. Every label row is
// attached to the task it was created on (`labelTable.taskId`), so sourcing
// from a label attached to an internal task copies that task's name/color
// onto the destination -- visible to anyone who can see the destination,
// including a caller who was never allowed to know the source task exists.
describe("visibility: bulk addLabel source task", () => {
  it("rejects copying a label sourced from an internal task when the caller lacks task:read_internal", async () => {
    // A custom role with label:update (needed to run bulk addLabel) and
    // task:update, but explicitly without task:read_internal -- the exact
    // caller shape the fix guards against.
    const labeler = await createWorkspaceMember({ role: "labeler" });
    await createWorkspaceRoleRow(labeler.workspace.id, "labeler", {
      workspace: ["read"],
      project: ["read"],
      task: ["read", "update"],
      label: ["read", "update"],
    });
    const { sharedTask, internalLabel, labelMarker } =
      await seedSourceAndDestination(labeler.workspace.id);

    mockAuthenticatedSession(labeler.user);
    const response = await request("/task/bulk", "PATCH", {
      taskIds: [sharedTask.id],
      operation: "addLabel",
      value: internalLabel.id,
    });
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(JSON.stringify(body)).not.toContain(labelMarker);

    const copied = await db.query.labelTable.findFirst({
      where: and(
        eq(schema.labelTable.taskId, sharedTask.id),
        eq(schema.labelTable.name, labelMarker),
      ),
    });
    expect(copied).toBeUndefined();
  });

  it("allows copying a label sourced from an internal task when the caller holds task:read_internal", async () => {
    const admin = await createWorkspaceMember({ role: "admin" });
    const { sharedTask, internalLabel, labelMarker } =
      await seedSourceAndDestination(admin.workspace.id);

    mockAuthenticatedSession(admin.user);
    const response = await request("/task/bulk", "PATCH", {
      taskIds: [sharedTask.id],
      operation: "addLabel",
      value: internalLabel.id,
    });
    expect(response.status).toBe(200);

    const copied = await db.query.labelTable.findFirst({
      where: and(
        eq(schema.labelTable.taskId, sharedTask.id),
        eq(schema.labelTable.name, labelMarker),
      ),
    });
    expect(copied).toBeDefined();
  });
});
