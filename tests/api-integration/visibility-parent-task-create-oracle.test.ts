import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAnonymousSession, mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { readErrorBody } from "./helpers/error-body";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";
import { restrictToProjects } from "./helpers/project-access/restrict-to-projects";

beforeEach(resetTestDatabase);

type Authentication = "session" | "api-key";

function request(path: string, body: unknown, headers: Record<string, string>) {
  const { app } = createApp();
  return app.request(`/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function insertTask(
  projectId: string,
  overrides: Partial<typeof schema.taskTable.$inferInsert> & { number: number },
) {
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId, title: "Task", status: "to-do", ...overrides })
    .returning();
  if (!task) throw new Error("Failed to seed task");
  return task;
}

// Authorizes `userId` in `workspaceId` with exactly `permissions`, either as
// a plain session (role-based) or as a scoped API key layered on an
// otherwise-full "admin" role -- the same dual rig `read-permissions.test.ts`
// uses, since the finding requires both a client-role session AND a scoped
// API key to be proven, not just one.
async function authorize(
  authentication: Authentication,
  user: typeof schema.userTable.$inferSelect,
  workspaceId: string,
  permissions: Record<string, string[]>,
): Promise<Record<string, string>> {
  if (authentication === "session") {
    const role = `role-${randomUUID()}`;
    await db
      .update(schema.workspaceUserTable)
      .set({ role })
      .where(eq(schema.workspaceUserTable.userId, user.id));
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId,
      role,
      permission: JSON.stringify(permissions),
    });
    mockAuthenticatedSession(user);
    return {};
  }

  await db
    .update(schema.workspaceUserTable)
    .set({ role: "admin" })
    .where(eq(schema.workspaceUserTable.userId, user.id));
  mockAnonymousSession();
  const key = `test_${randomUUID()}`;
  await db.insert(schema.apikeyTable).values({
    referenceId: user.id,
    userId: user.id,
    key: createHash("sha256").update(key).digest("base64url"),
    permissions: JSON.stringify(permissions),
    enabled: true,
    rateLimitEnabled: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return { "x-api-key": key };
}

// task:create + task:update, but no task:read_internal -- "caller otherwise
// has normal access" per the finding, isolating the oracle bug from the
// separate missing-task:update case covered below.
const WITH_UPDATE_NO_READ_INTERNAL = {
  task: ["read", "create", "update"],
  project: ["read"],
  workspace: ["read"],
};

// task:create only, no task:update and no task:read_internal.
const CREATE_ONLY = {
  task: ["read", "create"],
  project: ["read"],
  workspace: ["read"],
};

// Full access, including task:read_internal and task:update -- round-4's
// control, proving the fix doesn't break the atomic-subtask-creation
// shortcut for a caller who should be allowed to use it.
const STAFF = {
  task: ["read", "create", "update", "read_internal"],
  project: ["read"],
  workspace: ["read"],
};

describe.each(["session", "api-key"] as const)(
  "parentTaskId create oracle (%s)",
  (authentication) => {
    it("404s identically for a missing parent and a hidden (internal) parent", async () => {
      const member = await createWorkspaceMember();
      const { project, columns } = await createProjectFixture({
        workspaceId: member.workspace.id,
      });
      const internalParent = await insertTask(project.id, {
        status: columns.todo.slug,
        columnId: columns.todo.id,
        number: 1,
        visibility: "internal",
      });
      // `insertTask` seeds a row directly, bypassing the number-claiming
      // route path, so the project's counter must be caught up by hand --
      // otherwise a create-task call below claims the same number 1 and
      // collides with it (see the equivalent note in
      // visibility-task-writes.test.ts's row-lock test).
      await db
        .update(schema.projectTable)
        .set({ lastTaskNumber: internalParent.number ?? 1 })
        .where(eq(schema.projectTable.id, project.id));
      const headers = await authorize(
        authentication,
        member.user,
        member.workspace.id,
        WITH_UPDATE_NO_READ_INTERNAL,
      );

      const missingResponse = await request(
        `/task/${project.id}`,
        {
          title: "Subtask of missing parent",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: "nonexistent-task-id",
        },
        headers,
      );
      expect(missingResponse.status).toBe(404);
      const missingBody = await readErrorBody(missingResponse);

      const hiddenResponse = await request(
        `/task/${project.id}`,
        {
          title: "Subtask of hidden parent",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: internalParent.id,
        },
        headers,
      );
      expect(hiddenResponse.status).toBe(404);
      const hiddenBody = await readErrorBody(hiddenResponse);

      // The core of the fix: a genuinely missing parent and a hidden
      // (internal, caller lacks task:read_internal) parent must be
      // byte-identical, so a caller can't tell them apart.
      expect(hiddenBody).toEqual(missingBody);

      expect(
        await db.query.taskTable.findFirst({
          where: eq(schema.taskTable.title, "Subtask of hidden parent"),
        }),
      ).toBeUndefined();
    });

    it("404s a parent in a project the caller has no access to, same as missing", async () => {
      const member = await createWorkspaceMember();
      const { project: ownProject } = await createProjectFixture({
        workspaceId: member.workspace.id,
      });
      const { project: otherProject, columns: otherColumns } =
        await createProjectFixture({ workspaceId: member.workspace.id });
      const foreignParent = await insertTask(otherProject.id, {
        status: otherColumns.todo.slug,
        columnId: otherColumns.todo.id,
        number: 1,
        visibility: "shared",
      });
      const headers = await authorize(
        authentication,
        member.user,
        member.workspace.id,
        WITH_UPDATE_NO_READ_INTERNAL,
      );
      // Restrict project-level access to `ownProject` only, after
      // `authorize` so a project-access override it applies (if any)
      // doesn't get clobbered.
      await restrictToProjects(member.workspace.id, member.user.id, [
        ownProject.id,
      ]);

      const missingResponse = await request(
        `/task/${ownProject.id}`,
        {
          title: "Subtask of missing parent",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: "nonexistent-task-id",
        },
        headers,
      );
      expect(missingResponse.status).toBe(404);
      const missingBody = await readErrorBody(missingResponse);

      const foreignResponse = await request(
        `/task/${ownProject.id}`,
        {
          title: "Subtask of inaccessible-project parent",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: foreignParent.id,
        },
        headers,
      );

      // Must 404 like a missing parent, not 403 -- a 403 here would itself
      // confirm the task exists in a project the caller can't see.
      expect(foreignResponse.status).toBe(404);
      const foreignBody = await readErrorBody(foreignResponse);
      expect(foreignBody).toEqual(missingBody);

      expect(
        await db.query.taskTable.findFirst({
          where: eq(
            schema.taskTable.title,
            "Subtask of inaccessible-project parent",
          ),
        }),
      ).toBeUndefined();
    });

    it("403s when the caller has task:create but not task:update, even for an accessible shared parent", async () => {
      const member = await createWorkspaceMember();
      const { project, columns } = await createProjectFixture({
        workspaceId: member.workspace.id,
      });
      const sharedParent = await insertTask(project.id, {
        status: columns.todo.slug,
        columnId: columns.todo.id,
        number: 1,
        visibility: "shared",
      });
      // See the equivalent note above: catch the project's number counter
      // up by hand so a create-task call that succeeds (pre-fix, this one
      // currently does) doesn't collide with the directly-seeded row.
      await db
        .update(schema.projectTable)
        .set({ lastTaskNumber: sharedParent.number ?? 1 })
        .where(eq(schema.projectTable.id, project.id));
      const headers = await authorize(
        authentication,
        member.user,
        member.workspace.id,
        CREATE_ONLY,
      );

      const response = await request(
        `/task/${project.id}`,
        {
          title: "Subtask attempt without task:update",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: sharedParent.id,
        },
        headers,
      );

      expect(response.status).toBe(403);
      expect(
        await db.query.taskTable.findFirst({
          where: eq(
            schema.taskTable.title,
            "Subtask attempt without task:update",
          ),
        }),
      ).toBeUndefined();
    });

    it("still allows a caller with task:read_internal and task:update to link under an internal parent", async () => {
      const member = await createWorkspaceMember();
      const { project, columns } = await createProjectFixture({
        workspaceId: member.workspace.id,
      });
      const internalParent = await insertTask(project.id, {
        status: columns.todo.slug,
        columnId: columns.todo.id,
        number: 1,
        visibility: "internal",
      });
      // See the equivalent note in the oracle test above: the direct insert
      // above bypasses the number-claiming route path, so the counter must
      // be caught up by hand before the create-task call below.
      await db
        .update(schema.projectTable)
        .set({ lastTaskNumber: internalParent.number ?? 1 })
        .where(eq(schema.projectTable.id, project.id));
      const headers = await authorize(
        authentication,
        member.user,
        member.workspace.id,
        STAFF,
      );

      const response = await request(
        `/task/${project.id}`,
        {
          title: "Subtask of internal parent, staff",
          description: "",
          priority: "no-priority",
          status: "to-do",
          parentTaskId: internalParent.id,
        },
        headers,
      );

      expect(response.status).toBe(200);
      const created = (await response.json()) as {
        id: string;
        visibility: string;
      };
      expect(created.visibility).toBe("internal");
    });
  },
);
