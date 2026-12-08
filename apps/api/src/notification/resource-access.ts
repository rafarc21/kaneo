import { and, eq, inArray, type SQLWrapper, sql } from "drizzle-orm";
import db from "../database";
import {
  userTable,
  workspaceRoleTable,
  workspaceUserTable,
} from "../database/schema";
import { projectAccessCondition } from "../project-access/project-access-condition";
import { hasInstanceAdminRole } from "../utils/instance-admin-role";
import { type PermissionMap, rolesAllow } from "../utils/role-permissions";
import { splitRoles } from "../utils/split-roles";
import { notBannedCondition } from "../utils/user-ban";
import { workspacePermissionGrants } from "../utils/workspace-permission-grants";
import {
  COMMENT_READ_INTERNAL,
  TASK_READ_INTERNAL,
} from "../visibility/read-internal-permissions";

function mergeRequired(
  ...maps: Array<PermissionMap | undefined>
): PermissionMap {
  const merged: PermissionMap = {};
  for (const map of maps) {
    if (!map) continue;
    for (const [resource, actions] of Object.entries(map)) {
      merged[resource] = [
        ...new Set([...(merged[resource] ?? []), ...actions]),
      ];
    }
  }
  return merged;
}

// Membership, rather than public visibility or global admin privileges, defines
// who may be subscribed to private task activity. Archived workspaces hide
// their notifications until restored. Use the same predicate when
// creating, reading and delivering notifications, including historical rows.
//
// `readGrants` additionally gates two independent visibility dimensions once
// set: a task notification whose underlying task is internal needs its
// workspace in `internalTaskWorkspaceIds`, and one whose
// `eventData.commentId` names an internal comment needs its workspace in
// `internalCommentWorkspaceIds`. Both are re-evaluated on every call, so a
// task or comment that flips internal after the notification was created
// drops out of the list without the row itself being touched.
//
// `notificationType` adds a third: `time_entry_created` notifications need
// `internalTaskWorkspaceIds` unconditionally, regardless of the task's own
// visibility (time entries are never client-visible, matching the
// `extraRequired: TASK_READ_INTERNAL` gate `persistNotification` applies at
// creation). Without re-checking it here, a recipient who loses
// `read_internal` after creation would keep seeing it as long as the task
// itself stayed shared.
export function notificationResourceAccess(
  userId: string,
  resourceId: string | null | SQLWrapper,
  resourceType: string | null | SQLWrapper,
  readGrants?: {
    taskWorkspaceIds: string[];
    workspaceIds: string[];
    internalTaskWorkspaceIds?: string[];
    internalCommentWorkspaceIds?: string[];
  },
  eventData?: SQLWrapper,
  notificationType?: SQLWrapper,
) {
  const taskRead = readGrants
    ? inArray(
        sql`notification_project.workspace_id`,
        readGrants.taskWorkspaceIds,
      )
    : sql`true`;
  const workspaceRead = readGrants
    ? inArray(sql`notification_member.workspace_id`, readGrants.workspaceIds)
    : sql`true`;
  const internalTaskRead = readGrants
    ? inArray(
        sql`notification_project.workspace_id`,
        readGrants.internalTaskWorkspaceIds ?? [],
      )
    : sql`true`;
  const internalCommentRead = readGrants
    ? inArray(
        sql`notification_project.workspace_id`,
        readGrants.internalCommentWorkspaceIds ?? [],
      )
    : sql`true`;
  const commentId = eventData
    ? sql`(${eventData}->>'commentId')`
    : sql`NULL::text`;
  const type = notificationType ?? sql`NULL::text`;
  return sql<boolean>`(
    (${resourceId}::text IS NULL AND ${resourceType}::text IS NULL)
    OR (${resourceType}::text = 'task' AND EXISTS (
      SELECT 1 FROM task AS notification_task
      JOIN project AS notification_project ON notification_project.id = notification_task.project_id
      JOIN workspace_member AS notification_member ON notification_member.workspace_id = notification_project.workspace_id
      JOIN workspace AS notification_workspace ON notification_workspace.id = notification_project.workspace_id
      WHERE notification_task.id = ${resourceId} AND notification_member.user_id = ${userId}
        AND notification_workspace.archived_at IS NULL
        AND ${projectAccessCondition(userId, sql`notification_project.id`)}
        AND ${taskRead}
        AND (
          (
            notification_task.visibility <> 'internal'
            AND COALESCE(${type}::text, '') <> 'time_entry_created'
          )
          OR ${internalTaskRead}
        )
        AND (
          ${commentId}::text IS NULL
          OR ${internalCommentRead}
          OR NOT EXISTS (
            SELECT 1 FROM activity AS notification_activity
            WHERE notification_activity.id = ${commentId}::text
              AND notification_activity.visibility = 'internal'
          )
        )
    ))
    OR (${resourceType}::text = 'workspace' AND EXISTS (
      SELECT 1 FROM workspace_member AS notification_member
      JOIN workspace AS notification_workspace ON notification_workspace.id = notification_member.workspace_id
      WHERE notification_member.workspace_id = ${resourceId} AND notification_member.user_id = ${userId}
        AND notification_workspace.archived_at IS NULL
        AND ${workspaceRead}
    ))
  )`;
}

// Apply current role and key grants in SQL before list limits or UPDATE RETURNING.
// One batch covers every involved workspace, regardless of notification count.
// `eventData` (pass the notification table's own jsonb column) lets the
// comment-visibility dimension above resolve `commentId` per row; omit it
// where there is no notification row to read it from (there is none for the
// single-resource `canReceiveResourceNotification` check below).
export async function notificationReadAccess(
  userId: string,
  resourceId: string | null | SQLWrapper,
  resourceType: string | null | SQLWrapper,
  apiKeyPermissions?: PermissionMap | null,
  workspaceId?: string,
  eventData?: SQLWrapper,
  notificationType?: SQLWrapper,
) {
  const grants = await workspacePermissionGrants(userId, {
    apiKeyPermissions,
    workspaceIds: workspaceId ? [workspaceId] : undefined,
  });
  return notificationResourceAccess(
    userId,
    resourceId,
    resourceType,
    {
      taskWorkspaceIds: grants.workspaceIds.filter((id) =>
        grants.allows(id, { task: ["read"] }),
      ),
      workspaceIds: grants.workspaceIds.filter((id) =>
        grants.allows(id, { workspace: ["read"] }),
      ),
      internalTaskWorkspaceIds: grants.workspaceIds.filter((id) =>
        grants.allows(id, TASK_READ_INTERNAL),
      ),
      internalCommentWorkspaceIds: grants.workspaceIds.filter((id) =>
        grants.allows(id, COMMENT_READ_INTERNAL),
      ),
    },
    eventData,
    notificationType,
  );
}

export async function canReceiveResourceNotification(
  userId: string,
  resourceId?: string | null,
  resourceType?: string | null,
  database: Pick<typeof db, "select"> = db,
  // Extra grant a specific notification needs on top of the base task/read
  // permission, e.g. comment:read_internal when the underlying comment is
  // internal, or task:read_internal unconditionally for time entries (never
  // client-visible). Callers derive this from their own event data; task
  // internal-ness is resolved here instead, since every task-kind
  // notification needs the same rule.
  extraRequired?: PermissionMap,
) {
  // Keep creation/delivery authorization to one SELECT, including when the
  // caller injects a transaction. Joining the current resource's role rows
  // avoids adding grant lookups for every recipient or scheduled reminder.
  const workspaceId = sql<string>`CASE
    WHEN ${resourceType ?? null}::text = 'workspace' THEN ${resourceId ?? null}::text
    WHEN ${resourceType ?? null}::text = 'task' THEN (
      SELECT recipient_project.workspace_id FROM task AS recipient_task
      JOIN project AS recipient_project ON recipient_project.id = recipient_task.project_id
      WHERE recipient_task.id = ${resourceId ?? null}
    )
  END`;
  const taskVisibility = sql<string | null>`CASE
    WHEN ${resourceType ?? null}::text = 'task' THEN (
      SELECT recipient_task.visibility FROM task AS recipient_task
      WHERE recipient_task.id = ${resourceId ?? null}
    )
    ELSE NULL
  END`;
  const rows = await database
    .select({
      id: userTable.id,
      instanceRole: userTable.role,
      memberRole: workspaceUserTable.role,
      storedRole: workspaceRoleTable.role,
      permission: workspaceRoleTable.permission,
      taskVisibility,
    })
    .from(userTable)
    .leftJoin(
      workspaceUserTable,
      and(
        eq(workspaceUserTable.userId, userTable.id),
        eq(workspaceUserTable.workspaceId, workspaceId),
      ),
    )
    .leftJoin(
      workspaceRoleTable,
      eq(workspaceRoleTable.workspaceId, workspaceUserTable.workspaceId),
    )
    .where(
      and(
        eq(userTable.id, userId),
        notBannedCondition(),
        notificationResourceAccess(
          userId,
          resourceId ?? null,
          resourceType ?? null,
        ),
      ),
    );
  if (!rows.length) return false;
  if (!resourceId && !resourceType) return true;
  if (hasInstanceAdminRole(rows[0]?.instanceRole)) return true;
  const required = mergeRequired(
    resourceType === "task" ? { task: ["read"] } : { workspace: ["read"] },
    resourceType === "task" && rows[0]?.taskVisibility === "internal"
      ? TASK_READ_INTERNAL
      : undefined,
    extraRequired,
  );
  return rolesAllow(
    splitRoles(rows[0]?.memberRole),
    rows.flatMap((row) =>
      row.storedRole
        ? [{ role: row.storedRole, permission: row.permission }]
        : [],
    ),
    required,
  );
}
