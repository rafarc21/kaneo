import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import type { PermissionMap } from "../../apps/api/src/utils/role-permissions";
import { mockAnonymousSession, mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";
import { createReadSurfaceReader } from "./helpers/read-surface-reader";

beforeEach(resetTestDatabase);

describe("ticket alias current read grants", () => {
  for (const authentication of ["api-key", "custom-role"] as const) {
    it.each<{ permissions: PermissionMap; allowed: boolean }>([
      { permissions: {}, allowed: false },
      { permissions: { label: ["read"] }, allowed: false },
      { permissions: { project: ["read"] }, allowed: false },
      { permissions: { task: ["read"] }, allowed: true },
    ])(
      `${authentication} filters candidates with $permissions`,
      async ({ permissions, allowed }) => {
        const reader = await createReadSurfaceReader(
          authentication,
          permissions,
        );
        const { project } = await createProjectFixture({
          workspaceId: reader.workspace.id,
          slug: "KAN",
        });
        const [task] = await db
          .insert(schema.taskTable)
          .values({
            projectId: project.id,
            number: 12,
            title: "Private title",
            description: "Private description",
            // This test is about task:read permission scoping, not
            // visibility; keep the task reachable like before the
            // visibility feature existed.
            visibility: "shared",
          })
          .returning();
        const { app } = createApp();
        for (const query of [
          "",
          `?workspaceId=${reader.workspace.id}`,
          `?workspaceSlug=${reader.workspace.slug}`,
          `?projectId=${project.id}`,
        ]) {
          const response = await app.request(
            `/api/task/by-ticket-id/KAN-12${query}`,
            { headers: reader.headers },
          );
          expect(response.status, query).toBe(allowed ? 200 : 404);
          if (allowed) {
            expect(await response.json()).toMatchObject({
              id: task.id,
              description: task.description,
            });
          } else {
            expect(await response.text()).not.toContain(task.title);
          }
        }
      },
    );
  }

  it("a scoped API key without read_internal gets 404 on an internal task even for an instance admin", async () => {
    const admin = await createWorkspaceMember({ role: "owner" });
    await db
      .update(schema.userTable)
      .set({ role: "admin" })
      .where(eq(schema.userTable.id, admin.user.id));
    const { project } = await createProjectFixture({
      workspaceId: admin.workspace.id,
      slug: "ADM",
    });
    const [task] = await db
      .insert(schema.taskTable)
      .values({
        projectId: project.id,
        number: 7,
        title: "Internal admin task",
        visibility: "internal",
      })
      .returning();

    const key = `test_${randomUUID()}`;
    await db.insert(schema.apikeyTable).values({
      referenceId: admin.user.id,
      userId: admin.user.id,
      key: createHash("sha256").update(key).digest("base64url"),
      // Scoped to task:read only -- deliberately missing read_internal.
      permissions: JSON.stringify({ task: ["read"] }),
      enabled: true,
      rateLimitEnabled: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const { app } = createApp();
    const path = "/api/task/by-ticket-id/ADM-7";

    mockAnonymousSession();
    const scopedRes = await app.request(path, {
      headers: { "x-api-key": key },
    });
    expect(scopedRes.status).toBe(404);

    // Control: the same admin through a normal session (no key restriction)
    // can see it -- proving instance-admin status alone grants full
    // visibility, so the scoped key above is what must gate the result.
    mockAuthenticatedSession(admin.user);
    const sessionRes = await app.request(path);
    expect(sessionRes.status).toBe(200);
    expect(await sessionRes.json()).toMatchObject({ id: task.id });
  });

  it("excludes another workspace's identically named role before ambiguity and active-project ranking", async () => {
    const reader = await createReadSurfaceReader("api-key", { task: ["read"] });
    const other = await createWorkspaceMember();
    await db.insert(schema.workspaceUserTable).values({
      workspaceId: other.workspace.id,
      userId: reader.user.id,
      role: "limited",
      joinedAt: new Date(),
    });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: other.workspace.id,
      role: "limited",
      permission: "{}",
    });
    const allowed = await createProjectFixture({
      workspaceId: reader.workspace.id,
      slug: "KAN",
    });
    const hidden = await createProjectFixture({
      workspaceId: other.workspace.id,
      slug: "KAN",
    });
    const [task] = await db
      .insert(schema.taskTable)
      .values({
        projectId: allowed.project.id,
        number: 12,
        title: "Readable",
        // This test is about workspace/project scoping, not visibility;
        // keep both tasks reachable like before the visibility feature
        // existed.
        visibility: "shared",
      })
      .returning();
    await db.insert(schema.taskTable).values({
      projectId: hidden.project.id,
      number: 12,
      title: "Hidden",
      visibility: "shared",
    });
    const { app } = createApp();
    const lookup = (query = "") =>
      app.request(`/api/task/by-ticket-id/KAN-12${query}`, {
        headers: reader.headers,
      });
    expect(await (await lookup()).json()).toMatchObject({ id: task.id });
    await db
      .update(schema.projectTable)
      .set({ archivedAt: new Date() })
      .where(eq(schema.projectTable.id, allowed.project.id));
    expect(await (await lookup()).json()).toMatchObject({ id: task.id });
    for (const query of [
      `?workspaceId=${other.workspace.id}`,
      `?workspaceSlug=${other.workspace.slug}`,
      `?projectId=${hidden.project.id}`,
      `?workspaceId=${reader.workspace.id}&projectId=${hidden.project.id}`,
    ]) {
      expect((await lookup(query)).status).toBe(404);
    }
  });
});
