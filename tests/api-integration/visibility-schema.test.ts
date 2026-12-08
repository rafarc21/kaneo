import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { grantInternalReadToDefaultRoles } from "../../apps/api/src/visibility/grant-internal-read-to-default-roles";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

beforeEach(resetTestDatabase);

it("defaults new tasks and projects to internal", async () => {
  const { workspace } = await createWorkspaceMember();
  const { project } = await createProjectFixture({
    workspaceId: workspace.id,
  });
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId: project.id, title: "Untitled" })
    .returning();
  expect(task?.visibility).toBe("internal");

  const [otherProject] = await db
    .insert(schema.projectTable)
    .values({ workspaceId: workspace.id, name: "Other", slug: "other" })
    .returning();
  expect(otherProject?.defaultTaskVisibility).toBe("internal");
});

it("rejects a comment activity without visibility", async () => {
  const { workspace } = await createWorkspaceMember();
  const { project } = await createProjectFixture({
    workspaceId: workspace.id,
  });
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId: project.id, title: "Task" })
    .returning();

  const insert = db.insert(schema.activityTable).values({
    taskId: task.id,
    type: "comment",
    content: "hello",
  });
  await expect(insert).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof Error &&
      /activity_comment_visibility_check/.test(
        error.cause instanceof Error ? error.cause.message : error.message,
      ),
  );
});

it("allows non-comment activity without visibility", async () => {
  const { workspace } = await createWorkspaceMember();
  const { project } = await createProjectFixture({
    workspaceId: workspace.id,
  });
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId: project.id, title: "Task" })
    .returning();

  const [activity] = await db
    .insert(schema.activityTable)
    .values({ taskId: task.id, type: "status_changed" })
    .returning();

  expect(activity?.visibility).toBeNull();
});

it("grants internal reads to stored member/admin rows once", async () => {
  const { workspace } = await createWorkspaceMember();
  const now = new Date();

  const oldMemberPermission = JSON.stringify({
    task: ["create", "read", "update"],
    project: ["create", "read"],
    label: ["create", "read", "update", "delete"],
  });
  const oldAdminPermission = JSON.stringify({
    task: ["create", "read", "update", "delete", "assign"],
    project: ["create", "read", "update", "delete", "share"],
    label: ["create", "read", "update", "delete"],
  });
  const viewerPermission = JSON.stringify({
    task: ["read"],
    project: ["read"],
    label: ["read"],
  });
  const customPermission = JSON.stringify({
    task: ["read"],
    comment: ["create"],
  });

  await db.insert(schema.workspaceRoleTable).values([
    {
      workspaceId: workspace.id,
      role: "member",
      permission: oldMemberPermission,
      createdAt: now,
      updatedAt: now,
    },
    {
      workspaceId: workspace.id,
      role: "admin",
      permission: oldAdminPermission,
      createdAt: now,
      updatedAt: now,
    },
    {
      workspaceId: workspace.id,
      role: "viewer",
      permission: viewerPermission,
      createdAt: now,
      updatedAt: now,
    },
    {
      workspaceId: workspace.id,
      role: "client",
      permission: customPermission,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  expect(await grantInternalReadToDefaultRoles()).toBe(2);

  const rows = await db
    .select()
    .from(schema.workspaceRoleTable)
    .where(eq(schema.workspaceRoleTable.workspaceId, workspace.id));
  const byRole = new Map(rows.map((row) => [row.role, row]));

  const member = JSON.parse(byRole.get("member")?.permission ?? "{}");
  expect(member.task).toEqual(
    expect.arrayContaining(["create", "read", "update", "read_internal"]),
  );
  expect(member.comment).toEqual(["create", "read_internal"]);

  const admin = JSON.parse(byRole.get("admin")?.permission ?? "{}");
  expect(admin.task).toEqual(
    expect.arrayContaining([
      "create",
      "read",
      "update",
      "delete",
      "assign",
      "read_internal",
    ]),
  );
  expect(admin.comment).toEqual(["create", "read_internal"]);

  expect(byRole.get("viewer")?.permission).toBe(viewerPermission);
  expect(byRole.get("client")?.permission).toBe(customPermission);

  expect(await grantInternalReadToDefaultRoles()).toBe(0);
});
