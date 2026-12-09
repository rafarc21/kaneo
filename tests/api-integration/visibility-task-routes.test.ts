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

// Round-4 security review (issue #12), finding 3: round-3 made both the
// hidden and genuinely-missing cases 404, but left the error MESSAGE text
// different between them ("Source task not found"/"Target task not found"
// for missing vs "Source or target task not found" for hidden) -- an
// observable difference in the response body is itself an existence oracle,
// even with identical status codes. Uses the `editor` role (task:update,
// no read_internal) rather than `client` so a 403 for missing task:update
// never masks the comparison.
describe("visibility round-4: task-relation existence oracle (issue #12 #3)", () => {
  it("creating a relation responds identically whether the target is hidden or genuinely missing", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);

    const hidden = await asEditor("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: ctx.sharedTask.id,
        targetTaskId: ctx.internalTask.id,
        relationType: "related",
      },
    });
    const missing = await asEditor("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: ctx.sharedTask.id,
        targetTaskId: `task-${randomUUID()}`,
        relationType: "related",
      },
    });

    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(hidden.status);
    const hiddenBody = await hidden.text();
    expect(await missing.text()).toBe(hiddenBody);
    expectNoInternal(hiddenBody, ctx);
  });

  it("creating a relation responds identically whether the source is hidden or genuinely missing", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);

    const hidden = await asEditor("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: ctx.internalTask.id,
        targetTaskId: ctx.sharedTask.id,
        relationType: "related",
      },
    });
    const missing = await asEditor("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: `task-${randomUUID()}`,
        targetTaskId: ctx.sharedTask.id,
        relationType: "related",
      },
    });

    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(hidden.status);
    const hiddenBody = await hidden.text();
    expect(await missing.text()).toBe(hiddenBody);
    expectNoInternal(hiddenBody, ctx);
  });
});

// Round-3 security review (issue #10), finding 5: the comment resource's
// scope lookup checked the comment's own visibility but never the owning
// task's, so a comment marked `shared` on an `internal` task was fully
// readable and editable -- the task's own hiding has to win over a more
// permissive marking on something attached to it.
describe("visibility round-3: comment writes", () => {
  it("404s reading, editing, and deleting a shared comment attached to an internal task", async () => {
    const ctx = await createVisibilityWorkspace();
    const [comment] = await db
      .insert(schema.activityTable)
      .values({
        taskId: ctx.internalTask.id,
        type: "comment",
        userId: ctx.client.id,
        content: "shared comment on internal task",
        visibility: "shared",
      })
      .returning();

    const putRes = await ctx.asClient(`/comment/${comment.id}`, {
      method: "PUT",
      body: { content: "edited" },
    });
    expect(putRes.status).toBe(404);
    expectNoInternal(await putRes.text(), ctx);

    const deleteRes = await ctx.asClient(`/comment/${comment.id}`, {
      method: "DELETE",
    });
    expect(deleteRes.status).toBe(404);
    expectNoInternal(await deleteRes.text(), ctx);

    const stillThere = await db.query.activityTable.findFirst({
      where: eq(schema.activityTable.id, comment.id),
    });
    expect(stillThere?.content).toBe("shared comment on internal task");
  });
});

// Round-3 security review (issue #10), finding 6: reorder and the two
// label write paths never checked the visibility of the task ids they
// act on, so a hidden task could be reordered outright, its presence in
// a status-matched "expected" snapshot comparison could leak a false
// board-changed 409, and a label could be created/attached targeting a
// hidden task id just by supplying it in the body.
// task:update + label:create/update but no read_internal -- distinct from
// `client` (which holds neither task:update nor label:create/update, so it
// 403s on these routes before the visibility check ever runs) and from
// `staff` (which holds read_internal, so an internal id is legitimately
// visible to it). Needed to isolate the visibility check from unrelated
// permission checks.
async function createEditor(
  ctx: Awaited<ReturnType<typeof createVisibilityWorkspace>>,
) {
  const editorId = `user-${randomUUID()}`;
  const [editor] = await db
    .insert(schema.userTable)
    .values({
      id: editorId,
      email: `${editorId}@example.com`,
      emailVerified: true,
      name: "Visibility Editor",
    })
    .returning();
  await db.insert(schema.workspaceUserTable).values({
    workspaceId: ctx.workspace.id,
    userId: editor.id,
    role: "editor",
    joinedAt: new Date(),
  });
  const permission: PermissionMap = {
    workspace: ["read"],
    project: ["read"],
    task: ["read", "update"],
    label: ["read", "create", "update"],
  };
  await db.insert(schema.workspaceRoleTable).values({
    workspaceId: ctx.workspace.id,
    role: "editor",
    permission: JSON.stringify(permission),
  });
  const { app } = createApp();
  return (path: string, init: { method?: string; body?: unknown } = {}) => {
    mockAuthenticatedSession(editor);
    return app.request(`/api${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  };
}

describe("visibility round-3: reorder and label writes", () => {
  it("excludes a hidden task id from reorder instead of moving it or exposing it through a different status code", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);

    const res = await asEditor("/task/reorder", {
      method: "POST",
      body: {
        projectId: ctx.project.id,
        tasks: [
          { id: ctx.sharedTask.id, position: 5000 },
          { id: ctx.internalTask.id, position: 6000 },
        ],
      },
    });

    expect(res.status).toBe(404);
    expectNoInternal(await res.text(), ctx);
    const internalAfter = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, ctx.internalTask.id),
    });
    expect(internalAfter?.position).toBe(ctx.internalTask.position);
    const sharedAfter = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, ctx.sharedTask.id),
    });
    expect(sharedAfter?.position).toBe(ctx.sharedTask.position);
  });

  it("does not let a hidden task sharing the touched status cause a false board-changed 409", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);

    // A snapshot that accurately describes everything this caller can see
    // (it never learns `internalTask` exists), reordering only the visible
    // task.
    const res = await asEditor("/task/reorder", {
      method: "POST",
      body: {
        projectId: ctx.project.id,
        tasks: [{ id: ctx.sharedTask.id, position: 42 }],
        expectedTasks: [
          {
            id: ctx.sharedTask.id,
            position: ctx.sharedTask.position,
            status: ctx.sharedTask.status,
          },
        ],
      },
    });

    expect(res.status).toBe(200);
  });

  it("404s assigning a label to an internal task, without attaching it", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);
    const [label] = await db
      .insert(schema.labelTable)
      .values({ workspaceId: ctx.workspace.id, name: "Bug", color: "#fff" })
      .returning();

    const res = await asEditor(`/label/${label.id}/task`, {
      method: "PUT",
      body: { taskId: ctx.internalTask.id },
    });

    expect(res.status).toBe(404);
    expectNoInternal(await res.text(), ctx);
    const refreshed = await db.query.labelTable.findFirst({
      where: eq(schema.labelTable.id, label.id),
    });
    expect(refreshed?.taskId).toBeNull();
  });

  it("404s creating a label targeting an internal task, without creating it", async () => {
    const ctx = await createVisibilityWorkspace();
    const asEditor = await createEditor(ctx);

    const res = await asEditor("/label", {
      method: "POST",
      body: {
        name: "Urgent",
        color: "#f00",
        workspaceId: ctx.workspace.id,
        taskId: ctx.internalTask.id,
      },
    });

    expect(res.status).toBe(404);
    expectNoInternal(await res.text(), ctx);
    const created = await db.query.labelTable.findFirst({
      where: and(
        eq(schema.labelTable.workspaceId, ctx.workspace.id),
        eq(schema.labelTable.name, "Urgent"),
      ),
    });
    expect(created).toBeUndefined();
  });
});

// Round-4 security review (issue #12), finding 3: a hidden task id in a bulk
// update's id list correctly 404s the whole batch, but a genuinely
// nonexistent id mixed into an otherwise-valid batch was silently dropped
// and the request succeeded (200) for the rest -- letting a caller tell
// "exists but hidden" apart from "never existed" by comparing the two.
describe("visibility round-4: bulk update existence oracle (issue #12 #3)", () => {
  it("responds identically to a hidden id and a genuinely nonexistent id in the same batch", async () => {
    const ctx = await createVisibilityWorkspace();
    const before = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, ctx.sharedTask.id),
    });

    const hidden = await ctx.asClient("/task/bulk", {
      method: "PATCH",
      body: {
        taskIds: [ctx.sharedTask.id, ctx.internalTask.id],
        operation: "updatePriority",
        value: "high",
      },
    });
    const missing = await ctx.asClient("/task/bulk", {
      method: "PATCH",
      body: {
        taskIds: [ctx.sharedTask.id, `task-${randomUUID()}`],
        operation: "updatePriority",
        value: "high",
      },
    });

    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(hidden.status);
    const hiddenBody = await hidden.text();
    expect(await missing.text()).toBe(hiddenBody);
    expectNoInternal(hiddenBody, ctx);

    const refreshedShared = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, ctx.sharedTask.id),
    });
    expect(refreshedShared?.priority).toBe(before?.priority);
  });
});
