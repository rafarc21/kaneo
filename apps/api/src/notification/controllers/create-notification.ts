import { createId } from "@paralleldrive/cuid2";
import db from "../../database";
import { notificationTable } from "../../database/schema";
import { publishEvent } from "../../events";
import { deliverNotification } from "../../notification-preferences/delivery";

import type { PermissionMap } from "../../utils/role-permissions";
import { safeOutboundError } from "../../utils/outbound-request";
import { COMMENT_READ_INTERNAL } from "../../visibility/read-internal-permissions";
import { canReceiveResourceNotification } from "../resource-access";

export async function persistNotification(
  {
    userId,
    title,
    content,
    type,
    eventData,
    resourceId,
    resourceType,
    extraRequired,
  }: {
    userId: string;
    title?: string | null;
    content?: string | null;
    type?: string;
    eventData?: Record<string, unknown> | null;
    resourceId?: string;
    resourceType?: string;
    // Extra grant to require on top of the base read permission, e.g. for
    // time entries (never client-visible regardless of the task's own
    // visibility). Comment-kind notifications don't need this: their
    // required grant is derived below from `eventData.commentVisibility`.
    extraRequired?: PermissionMap;
  },
  database: Pick<typeof db, "query" | "insert" | "select"> = db,
) {
  if (
    !(await canReceiveResourceNotification(
      userId,
      resourceId,
      resourceType,
      database,
      eventData?.commentVisibility === "internal"
        ? { ...COMMENT_READ_INTERNAL, ...extraRequired }
        : extraRequired,
    ))
  ) {
    return null;
  }

  const preferenceKey =
    type === "task_assignee_changed" || type === "task_created"
      ? "taskAssignmentEnabled"
      : type === "task_comment" || type === "task_mention"
        ? "taskCommentEnabled"
        : type === "task_status_changed"
          ? "taskStatusChangeEnabled"
          : type === "due_date_reminder" || type === "task_overdue"
            ? "dueDateReminderEnabled"
            : null;

  if (preferenceKey) {
    const preference =
      await database.query.userNotificationPreferenceTable.findFirst({
        where: (table, { eq }) => eq(table.userId, userId),
      });

    if (preference?.[preferenceKey] === false) {
      return null;
    }
  }

  const [notification] = await database
    .insert(notificationTable)
    .values({
      id: createId(),
      userId,
      title: title ?? null,
      content: content ?? null,
      type: type || "info",
      eventData: eventData ?? null,
      resourceId: resourceId || null,
      resourceType: resourceType || null,
    })
    .returning();

  return notification;
}

export async function dispatchNotification(
  notification: typeof notificationTable.$inferSelect,
) {
  await publishEvent("notification.created", {
    notificationId: notification.id,
    userId: notification.userId,
  });
  void deliverNotification(notification.id).catch((error) => {
    console.error("Failed to deliver notification", {
      notificationId: notification.id,
      error: safeOutboundError(error),
    });
  });
}

async function createNotification(
  data: Parameters<typeof persistNotification>[0],
) {
  const notification = await persistNotification(data);
  if (notification) await dispatchNotification(notification);
  return notification;
}

export default createNotification;
