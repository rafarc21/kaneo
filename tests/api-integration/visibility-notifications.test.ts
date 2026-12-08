import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { resolveEmailTask } from "../../apps/api/src/notification-preferences/resolve-email-task";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

// Delivery and some notification creation paths go through `publishEvent`
// listeners (time entries) rather than a direct in-process call. Forward to
// the real bus but wait for every subscriber so assertions right after the
// request see the notification row the subscriber would have written.
vi.mock("../../apps/api/src/events", async (original) => {
  const events = await original<typeof import("../../apps/api/src/events")>();
  return {
    ...events,
    publishEvent: (...args: Parameters<typeof events.publishEvent>) =>
      events.publishEvent(args[0], args[1], { waitForHandlers: true }),
  };
});

beforeEach(resetTestDatabase);

async function notificationsFor(userId: string) {
  return db
    .select()
    .from(schema.notificationTable)
    .where(eq(schema.notificationTable.userId, userId));
}

function requesterFor(user: typeof schema.userTable.$inferSelect) {
  const { app } = createApp();
  return (path: string, init: { method?: string; body?: unknown } = {}) => {
    mockAuthenticatedSession(user);
    return app.request(`/api${path}`, {
      method: init.method ?? "GET",
      headers: { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  };
}

describe("visibility: notifications", () => {
  it("internal comment mention does not notify client", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: {
        content: `<kaneo-mention id="${ctx.client.id}">Client</kaneo-mention> check this`,
        visibility: "internal",
      },
    });

    expect(res.status).toBe(200);
    expect(await notificationsFor(ctx.client.id)).toEqual([]);
  });

  it("shared comment mention notifies client", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: {
        content: `<kaneo-mention id="${ctx.client.id}">Client</kaneo-mention> check this`,
        visibility: "shared",
      },
    });

    expect(res.status).toBe(200);
    const notifications = await notificationsFor(ctx.client.id);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].type).toBe("task_mention");
  });

  it("time entry on assigned task does not notify client", async () => {
    const ctx = await createVisibilityWorkspace();
    await db
      .update(schema.taskTable)
      .set({ userId: ctx.client.id })
      .where(eq(schema.taskTable.id, ctx.sharedTask.id));

    const res = await ctx.asStaff("/time-entry", {
      method: "POST",
      body: {
        taskId: ctx.sharedTask.id,
        startTime: new Date().toISOString(),
        description: "Staff logged time",
      },
    });

    expect(res.status).toBe(200);
    const notifications = await db
      .select()
      .from(schema.notificationTable)
      .where(
        and(
          eq(schema.notificationTable.userId, ctx.client.id),
          eq(schema.notificationTable.type, "time_entry_created"),
        ),
      );
    expect(notifications).toEqual([]);
  });

  it("notification list drops task later made internal", async () => {
    const ctx = await createVisibilityWorkspace();
    const mention = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: {
        content: `<kaneo-mention id="${ctx.client.id}">Client</kaneo-mention> look`,
        visibility: "shared",
      },
    });
    expect(mention.status).toBe(200);

    const before = await ctx.asClient("/notification");
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as Array<{
      resourceId: string | null;
    }>;
    expect(beforeBody.some((n) => n.resourceId === ctx.sharedTask.id)).toBe(
      true,
    );

    const flip = await ctx.asStaff(`/task/visibility/${ctx.sharedTask.id}`, {
      method: "PUT",
      body: { visibility: "internal" },
    });
    expect(flip.status).toBe(200);

    const after = await ctx.asClient("/notification");
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as Array<{
      resourceId: string | null;
    }>;
    expect(afterBody.some((n) => n.resourceId === ctx.sharedTask.id)).toBe(
      false,
    );
  });

  it("time entry notification drops once the recipient loses read_internal", async () => {
    const ctx = await createVisibilityWorkspace();

    // A third member, distinct from staff/client, so the time entry's
    // creator (staff) and its recipient (this member, as the task's
    // assignee) differ -- the notification is only created in that case.
    const recipientId = `user-${randomUUID()}`;
    const [recipient] = await db
      .insert(schema.userTable)
      .values({
        id: recipientId,
        email: `${recipientId}@example.com`,
        emailVerified: true,
        name: "Visibility Recipient",
      })
      .returning();
    await db.insert(schema.workspaceUserTable).values({
      workspaceId: ctx.workspace.id,
      userId: recipient.id,
      role: "member",
      joinedAt: new Date(),
    });
    await db
      .update(schema.taskTable)
      .set({ userId: recipient.id })
      .where(eq(schema.taskTable.id, ctx.sharedTask.id));
    const asRecipient = requesterFor(recipient);

    const logged = await ctx.asStaff("/time-entry", {
      method: "POST",
      body: {
        taskId: ctx.sharedTask.id,
        startTime: new Date().toISOString(),
        description: "Staff logged time",
      },
    });
    expect(logged.status).toBe(200);

    const before = await asRecipient("/notification");
    expect(before.status).toBe(200);
    const beforeBody = (await before.json()) as Array<{ type: string }>;
    expect(beforeBody.some((n) => n.type === "time_entry_created")).toBe(true);

    // Member -> client drops task:read_internal, same grant the
    // notification required to be created in the first place.
    await db
      .update(schema.workspaceUserTable)
      .set({ role: "client" })
      .where(
        and(
          eq(schema.workspaceUserTable.workspaceId, ctx.workspace.id),
          eq(schema.workspaceUserTable.userId, recipient.id),
        ),
      );

    const after = await asRecipient("/notification");
    expect(after.status).toBe(200);
    const afterBody = (await after.json()) as Array<{ type: string }>;
    expect(afterBody.some((n) => n.type === "time_entry_created")).toBe(false);
  });

  it("email task summary counts shared tasks only", async () => {
    const ctx = await createVisibilityWorkspace();

    const clientTask = await resolveEmailTask(
      ctx.sharedTask.id,
      ctx.client.id,
      ctx.workspace.id,
    );
    expect(clientTask?.column?.count).toBe(1);

    const staffTask = await resolveEmailTask(
      ctx.sharedTask.id,
      ctx.staff.id,
      ctx.workspace.id,
    );
    expect(staffTask?.column?.count).toBe(3);
  });
});
