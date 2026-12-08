import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { publishEvent } from "../../apps/api/src/events";
import { bridgeInternalEvent } from "../../apps/api/src/plugin-host/events/event-bridge";
import * as mapInternalEventModule from "../../apps/api/src/plugin-host/events/map-internal-event";
import { genericWebhookPlugin } from "../../apps/api/src/plugins/generic-webhook";
import { postToGenericWebhook } from "../../apps/api/src/plugins/generic-webhook/client";
import {
  initializeEventSubscriptions,
  registerPlugin,
} from "../../apps/api/src/plugins/registry";
import { canSyncTask } from "../../apps/api/src/plugins/sync/eligibility";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

// `postToGenericWebhook` is the only place a task/comment leaves the process
// for this integration; stubbing it (same convention as
// tests/api/plugins/generic-webhook/events.test.ts) lets us count outbound
// sends without a real network call.
vi.mock("../../apps/api/src/plugins/generic-webhook/client", () => ({
  postToGenericWebhook: vi.fn(),
}));

beforeAll(() => {
  registerPlugin(genericWebhookPlugin);
  initializeEventSubscriptions();
});

beforeEach(async () => {
  await resetTestDatabase();
  vi.mocked(postToGenericWebhook).mockClear();
});

async function addGenericWebhook(
  projectId: string,
  events?: Record<string, boolean>,
) {
  await db.insert(schema.integrationTable).values({
    projectId,
    type: "generic-webhook",
    isActive: true,
    config: JSON.stringify({
      webhookUrl: "https://example.com/hooks/kaneo",
      ...(events ? { events } : {}),
    }),
  });
}

async function createTaskViaApi(
  ctx: Awaited<ReturnType<typeof createVisibilityWorkspace>>,
  title: string,
  visibility: "shared" | "internal",
) {
  const res = await ctx.asStaff(`/task/${ctx.project.id}`, {
    method: "POST",
    body: {
      title,
      description: "",
      priority: "no-priority",
      status: "to-do",
      visibility,
    },
  });
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string };
}

// `task.deleted` is published fire-and-forget (no `waitForHandlers`), so the
// subscriber chain (outboundAllowed's DB lookup -> getActiveIntegrations ->
// the plugin's webhook send) finishes a tick or two after the HTTP response.
// Give it a moment to settle before asserting on the stub.
async function flushOutboundEvents() {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

// `task:delete` is above the fixture's default "member" role; promote the
// staff member to "admin" (the fixture never seeds a `workspaceRoleTable`
// row for it, so `roleStatements` falls back to the built-in `admin`
// statements, same as it already does for "member").
async function promoteStaffToAdmin(
  ctx: Awaited<ReturnType<typeof createVisibilityWorkspace>>,
) {
  await db
    .update(schema.workspaceUserTable)
    .set({ role: "admin" })
    .where(
      and(
        eq(schema.workspaceUserTable.workspaceId, ctx.workspace.id),
        eq(schema.workspaceUserTable.userId, ctx.staff.id),
      ),
    );
}

describe("visibility: outbound integrations", () => {
  it("generic webhook skips internal task events", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id);

    await publishEvent(
      "task.created",
      {
        taskId: ctx.internalTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        title: ctx.internalTask.title,
        description: null,
        priority: null,
        status: ctx.internalTask.status,
        number: ctx.internalTask.number,
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).not.toHaveBeenCalled();

    await publishEvent(
      "task.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        title: ctx.sharedTask.title,
        description: null,
        priority: null,
        status: ctx.sharedTask.status,
        number: ctx.sharedTask.number,
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
  });

  it("creating a subtask directly under an internal parent never leaks outbound before inheritance applies", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id);
    // The project default is "shared"; the parent is "internal". Round-4
    // finding #1: a plain create-then-link leaves the task briefly shared
    // (and its `task.created` reaches webhooks) before the link flips it
    // internal. `parentTaskId` must force internal atomically instead.
    await db
      .update(schema.projectTable)
      .set({ defaultTaskVisibility: "shared" })
      .where(eq(schema.projectTable.id, ctx.project.id));

    const title = `ATOMIC-SUBTASK-${randomUUID()}`;
    const res = await ctx.asStaff(`/task/${ctx.project.id}`, {
      method: "POST",
      body: {
        title,
        description: "",
        priority: "no-priority",
        status: "to-do",
        parentTaskId: ctx.internalTask.id,
      },
    });
    expect(res.status).toBe(200);
    const created = (await res.json()) as { id: string; visibility: string };

    // The subtask must come out internal, not the project's shared default.
    expect(created.visibility).toBe("internal");

    const relation = await db.query.taskRelationTable.findFirst({
      where: and(
        eq(schema.taskRelationTable.sourceTaskId, ctx.internalTask.id),
        eq(schema.taskRelationTable.targetTaskId, created.id),
        eq(schema.taskRelationTable.relationType, "subtask"),
      ),
    });
    expect(relation).toBeTruthy();

    await flushOutboundEvents();
    // Real RED check: with create-then-link, `task.created` fires while the
    // task is still shared, so this call fires anyway.
    expect(postToGenericWebhook).not.toHaveBeenCalled();
  });

  it("generic webhook does not leak an internal task's title on delete", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id, {
      taskDeleted: true,
      taskCreated: false,
    });
    await promoteStaffToAdmin(ctx);

    const internalTask = await createTaskViaApi(
      ctx,
      `INTERNAL-DELETE-${randomUUID()}`,
      "internal",
    );

    const deleteInternalRes = await ctx.asStaff(`/task/${internalTask.id}`, {
      method: "DELETE",
    });
    expect(deleteInternalRes.status).toBe(200);
    await flushOutboundEvents();
    // Real RED check: the task row is gone by the time `task.deleted` fires,
    // so without the pre-delete-captured visibility this call fires anyway.
    expect(postToGenericWebhook).not.toHaveBeenCalled();

    const sharedTitle = `SHARED-DELETE-${randomUUID()}`;
    const sharedTask = await createTaskViaApi(ctx, sharedTitle, "shared");

    const deleteSharedRes = await ctx.asStaff(`/task/${sharedTask.id}`, {
      method: "DELETE",
    });
    expect(deleteSharedRes.status).toBe(200);
    await flushOutboundEvents();
    // Control: a real, non-vacuous outbound send fires for an ordinary
    // (shared) task's deletion, proving the stub and fixture actually work.
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
    const [, payload] = vi.mocked(postToGenericWebhook).mock.calls[0]!;
    expect(JSON.stringify(payload)).toContain(sharedTitle);
  });

  it("generic webhook does not leak an internal task's title on bulk delete", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id, {
      taskDeleted: true,
      taskCreated: false,
    });
    await promoteStaffToAdmin(ctx);

    const internalTask = await createTaskViaApi(
      ctx,
      `INTERNAL-BULK-DELETE-${randomUUID()}`,
      "internal",
    );
    const sharedTitle = `SHARED-BULK-DELETE-${randomUUID()}`;
    const sharedTask = await createTaskViaApi(ctx, sharedTitle, "shared");

    const bulkRes = await ctx.asStaff("/task/bulk", {
      method: "PATCH",
      body: {
        taskIds: [internalTask.id, sharedTask.id],
        operation: "delete",
      },
    });
    expect(bulkRes.status).toBe(200);
    await flushOutboundEvents();
    // Exactly one outbound send: the shared task's deletion, never the
    // internal task's.
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
    const [, payload] = vi.mocked(postToGenericWebhook).mock.calls[0]!;
    expect(JSON.stringify(payload)).toContain(sharedTitle);
  });

  it("generic webhook skips internal comments", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id);

    await publishEvent(
      "comment.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        comment: "Internal note",
        visibility: "internal",
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).not.toHaveBeenCalled();

    await publishEvent(
      "comment.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        comment: "Shared note",
        visibility: "shared",
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
  });

  it("repo sync treats internal task as not syncable", async () => {
    const ctx = await createVisibilityWorkspace();
    const [integration] = await db
      .insert(schema.integrationTable)
      .values({
        projectId: ctx.project.id,
        type: "gitea",
        isActive: true,
        config: JSON.stringify({
          baseUrl: "https://git.example",
          accessToken: "test-only",
          repositoryOwner: "team",
          repositoryName: "repo",
        }),
      })
      .returning();

    expect(await canSyncTask(ctx.internalTask.id, integration!.id)).toBe(false);
    expect(await canSyncTask(ctx.sharedTask.id, integration!.id)).toBe(true);
  });

  it("plugin-host bridge drops internal events before mapping", async () => {
    const ctx = await createVisibilityWorkspace();
    const mapSpy = vi.spyOn(mapInternalEventModule, "mapInternalEvent");

    try {
      await bridgeInternalEvent("task.created", {
        taskId: ctx.internalTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        workspaceId: ctx.workspace.id,
        title: ctx.internalTask.title,
        status: ctx.internalTask.status,
        number: ctx.internalTask.number,
      });
      expect(mapSpy).not.toHaveBeenCalled();

      await bridgeInternalEvent("task.created", {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        workspaceId: ctx.workspace.id,
        title: ctx.sharedTask.title,
        status: ctx.sharedTask.status,
        number: ctx.sharedTask.number,
      });
      expect(mapSpy).toHaveBeenCalled();
    } finally {
      mapSpy.mockRestore();
    }
  });
});
