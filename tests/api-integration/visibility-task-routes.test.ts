import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import type { PermissionMap } from "../../apps/api/src/utils/role-permissions";
import { resetTestDatabase } from "./helpers/database";
import { mockAuthenticatedSession } from "./helpers/auth";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";

beforeEach(resetTestDatabase);

// Every per-resource read/write that resolves its scope through a
// task/comment lookup. The middleware's `assertScopeVisible` is the single
// choke point, so this list is "one path per resource", not "one path per
// route" -- each resource's lookup only needs proving once.
function internalTaskRoutes(ctx: {
  internalTask: { id: string };
  internalComment: { id: string };
}) {
  return [
    { method: "GET", path: `/task/${ctx.internalTask.id}` },
    { method: "GET", path: `/task/${ctx.internalTask.id}/description` },
    { method: "GET", path: `/comment/${ctx.internalTask.id}` },
    { method: "GET", path: `/activity/${ctx.internalTask.id}` },
    { method: "GET", path: `/label/task/${ctx.internalTask.id}` },
    { method: "GET", path: `/external-link/task/${ctx.internalTask.id}` },
    { method: "GET", path: `/task-relation/${ctx.internalTask.id}` },
    {
      method: "PUT",
      path: `/task/title/${ctx.internalTask.id}`,
      body: { title: "New title" },
    },
    {
      method: "PATCH",
      path: "/task/bulk",
      body: {
        taskIds: [ctx.internalTask.id],
        operation: "updatePriority",
        value: "high",
      },
    },
  ] as const;
}

describe("visibility: per-resource lookup 404s on internal items", () => {
  it("returns 404 for every per-task route of an internal task", async () => {
    const ctx = await createVisibilityWorkspace();

    for (const route of internalTaskRoutes(ctx)) {
      const res = await ctx.asClient(route.path, {
        method: route.method,
        body: route.body,
      });
      expect(res.status, `${route.method} ${route.path}`).toBe(404);
      const body = await res.text();
      expectNoInternal(body, ctx);
    }
  });

  it("returns 404 for an internal comment by id", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asClient(`/comment/${ctx.internalComment.id}`, {
      method: "PUT",
      body: { content: "edited" },
    });

    expect(res.status).toBe(404);
    const body = await res.text();
    expectNoInternal(body, ctx);
  });

  it("staff reaches every per-task route of an internal task", async () => {
    const ctx = await createVisibilityWorkspace();

    for (const route of internalTaskRoutes(ctx)) {
      if (route.method === "PATCH" || route.method === "PUT") {
        // Writes to the internal task/subtask are covered by their own
        // route tests; this control only needs the read surfaces to prove
        // staff isn't blocked by the visibility check.
        continue;
      }
      const res = await ctx.asStaff(route.path, { method: route.method });
      expect(res.status, `${route.method} ${route.path}`).toBe(200);
    }
  });

  const LEAD_ROLE_PERMISSIONS: PermissionMap = {
    workspace: ["read"],
    project: ["read"],
    task: ["read", "read_internal"],
  };

  it("role losing read_internal gets 404 on next request", async () => {
    const ctx = await createVisibilityWorkspace();

    const leadId = `user-${randomUUID()}`;
    const [lead] = await db
      .insert(schema.userTable)
      .values({
        id: leadId,
        email: `${leadId}@example.com`,
        emailVerified: true,
        name: "Visibility Lead",
      })
      .returning();
    await db.insert(schema.workspaceUserTable).values({
      workspaceId: ctx.workspace.id,
      userId: lead.id,
      role: "lead",
      joinedAt: new Date(),
    });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: ctx.workspace.id,
      role: "lead",
      permission: JSON.stringify(LEAD_ROLE_PERMISSIONS),
    });

    const { app } = createApp();
    const request = (path: string) => {
      mockAuthenticatedSession(lead);
      return app.request(`/api${path}`, {
        method: "GET",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:5173",
        },
      });
    };

    const before = await request(`/task/${ctx.internalTask.id}`);
    expect(before.status).toBe(200);

    await db
      .update(schema.workspaceRoleTable)
      .set({
        permission: JSON.stringify({
          ...LEAD_ROLE_PERMISSIONS,
          task: ["read"],
        }),
      })
      .where(
        and(
          eq(schema.workspaceRoleTable.workspaceId, ctx.workspace.id),
          eq(schema.workspaceRoleTable.role, "lead"),
        ),
      );

    const after = await request(`/task/${ctx.internalTask.id}`);
    expect(after.status).toBe(404);
  });

  it("client cannot list or read time entries", async () => {
    const ctx = await createVisibilityWorkspace();

    const list = await ctx.asClient(`/time-entry/task/${ctx.sharedTask.id}`);
    expect(list.status).toBe(403);

    const single = await ctx.asClient(`/time-entry/${ctx.timeEntry.id}`);
    expect(single.status).toBe(403);

    const staffList = await ctx.asStaff(
      `/time-entry/task/${ctx.sharedTask.id}`,
    );
    expect(staffList.status).toBe(200);

    const staffSingle = await ctx.asStaff(`/time-entry/${ctx.timeEntry.id}`);
    expect(staffSingle.status).toBe(200);
  });
});

// Round-3 security review (issue #10), finding 3: the task-relation scope
// middleware resolved project/workspace access but skipped the visibility
// check `assertScopeVisible` already does for every other resource type, so
// a hidden source or target task leaked a permission-shaped (403) existence
// oracle instead of the usual 404, and the create route never checked the
// target id's visibility at all.
describe("visibility round-3: task-relation writes", () => {
  it("404s deleting a task relation whose source task is internal, not 403", async () => {
    const ctx = await createVisibilityWorkspace();
    const [relation] = await db
      .insert(schema.taskRelationTable)
      .values({
        sourceTaskId: ctx.internalTask.id,
        targetTaskId: ctx.sharedTask.id,
        relationType: "blocks",
      })
      .returning();

    const res = await ctx.asClient(`/task-relation/${relation.id}`, {
      method: "DELETE",
    });

    expect(res.status).toBe(404);
    expectNoInternal(await res.text(), ctx);
    expect(
      await db.query.taskRelationTable.findFirst({
        where: eq(schema.taskRelationTable.id, relation.id),
      }),
    ).toBeDefined();
  });

  it("404s creating a task relation whose target is internal, without creating it or flipping the source", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asClient("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: ctx.sharedTask.id,
        targetTaskId: ctx.internalTask.id,
        relationType: "related",
      },
    });

    expect(res.status).toBe(404);
    expectNoInternal(await res.text(), ctx);
    expect(
      await db.query.taskRelationTable.findMany({
        where: eq(schema.taskRelationTable.targetTaskId, ctx.internalTask.id),
      }),
    ).toHaveLength(0);
    const refreshedSource = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, ctx.sharedTask.id),
    });
    expect(refreshedSource?.visibility).toBe("shared");
  });
});
