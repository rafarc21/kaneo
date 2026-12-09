import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { filterInternalReaders } from "../../apps/api/src/visibility/filter-internal-readers";
import { TASK_READ_INTERNAL } from "../../apps/api/src/visibility/read-internal-permissions";
import { userVisibilityAccess } from "../../apps/api/src/visibility/user-visibility-access";
import { visibleTaskCondition } from "../../apps/api/src/visibility/visible-task-condition";
import {
  FULL_VISIBILITY,
  SHARED_ONLY,
} from "../../apps/api/src/visibility/visibility-access";
import { resetTestDatabase } from "./helpers/database";
import { createWorkspaceMember } from "./helpers/fixtures";
import { CLIENT_ROLE_PERMISSIONS } from "./helpers/visibility/client-role";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

beforeEach(resetTestDatabase);

describe("userVisibilityAccess", () => {
  it.each(["owner", "admin", "member"] as const)(
    "resolves full access for %s",
    async (role) => {
      const member = await createWorkspaceMember({ role });
      const access = await userVisibilityAccess(
        member.user.id,
        member.workspace.id,
      );
      expect(access).toEqual(FULL_VISIBILITY);
    },
  );

  it("resolves shared-only for viewer", async () => {
    const member = await createWorkspaceMember({ role: "viewer" });
    const access = await userVisibilityAccess(
      member.user.id,
      member.workspace.id,
    );
    expect(access).toEqual(SHARED_ONLY);
  });

  it("resolves shared-only for client", async () => {
    const member = await createWorkspaceMember({ role: "client" });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: member.workspace.id,
      role: "client",
      permission: JSON.stringify(CLIENT_ROLE_PERMISSIONS),
    });
    const access = await userVisibilityAccess(
      member.user.id,
      member.workspace.id,
    );
    expect(access).toEqual(SHARED_ONLY);
  });

  it("resolves full access for instance admin non-member", async () => {
    const adminId = `user-${randomUUID()}`;
    const [admin] = await db
      .insert(schema.userTable)
      .values({
        id: adminId,
        email: `${adminId}@example.com`,
        emailVerified: true,
        name: "Instance Admin",
        role: "admin",
      })
      .returning();
    const member = await createWorkspaceMember();

    const access = await userVisibilityAccess(admin.id, member.workspace.id);
    expect(access).toEqual(FULL_VISIBILITY);
  });

  it("scoped key without read_internal resolves shared-only despite owner role", async () => {
    const member = await createWorkspaceMember({ role: "owner" });
    const access = await userVisibilityAccess(
      member.user.id,
      member.workspace.id,
      { apiKeyPermissions: { task: ["read"] } },
    );
    expect(access).toEqual(SHARED_ONLY);
  });
});

describe("filterInternalReaders", () => {
  it("filters internal readers in one batch", async () => {
    const ctx = await createVisibilityWorkspace();
    const readers = await filterInternalReaders(
      ctx.workspace.id,
      [ctx.staff.id, ctx.client.id],
      TASK_READ_INTERNAL,
    );
    expect(readers).toEqual(new Set([ctx.staff.id]));
  });
});

describe("visibleTaskCondition", () => {
  it("keeps only shared rows for SHARED_ONLY", async () => {
    const ctx = await createVisibilityWorkspace();
    const rows = await db
      .select({ id: schema.taskTable.id })
      .from(schema.taskTable)
      .where(
        and(
          eq(schema.taskTable.projectId, ctx.project.id),
          visibleTaskCondition(SHARED_ONLY),
        ),
      );
    const ids = rows.map((row) => row.id);
    expect(ids).toContain(ctx.sharedTask.id);
    expect(ids).not.toContain(ctx.internalTask.id);
    expect(ids).not.toContain(ctx.internalChild.id);
  });

  it("keeps every row for FULL_VISIBILITY (no filter)", async () => {
    const ctx = await createVisibilityWorkspace();
    const rows = await db
      .select({ id: schema.taskTable.id })
      .from(schema.taskTable)
      .where(
        and(
          eq(schema.taskTable.projectId, ctx.project.id),
          visibleTaskCondition(FULL_VISIBILITY),
        ),
      );
    const ids = rows.map((row) => row.id);
    expect(ids).toContain(ctx.sharedTask.id);
    expect(ids).toContain(ctx.internalTask.id);
  });
});
