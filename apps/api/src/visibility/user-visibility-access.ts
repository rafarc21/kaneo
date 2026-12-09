import { and, eq, inArray } from "drizzle-orm";
import db, { schema } from "../database";
import { hasInstanceAdminRole } from "../utils/instance-admin-role";
import {
  type PermissionMap,
  rolesAllow,
  satisfies,
  type StoredRolePermission,
} from "../utils/role-permissions";
import { splitRoles } from "../utils/split-roles";
import {
  COMMENT_READ_INTERNAL,
  TASK_READ_INTERNAL,
} from "./read-internal-permissions";
import type { VisibilityAccess } from "./visibility-access";

// Same resolution rules as `resolveVisibilityAccess`, but for callers that
// don't have a request `Context` (background jobs, notification delivery,
// etc.): instance-admin override, then role grants, with a scoped API key
// restricting the result regardless of the underlying user's role (fail
// closed on scope — a key missing read_internal never sees internal items,
// even when the key belongs to an owner).
export async function userVisibilityAccess(
  userId: string,
  workspaceId: string,
  options: {
    apiKeyPermissions?: PermissionMap | null;
    database?: Pick<typeof db, "select">;
  } = {},
): Promise<VisibilityAccess> {
  const database = options.database ?? db;
  const apiKeyPermissions = options.apiKeyPermissions ?? null;

  const [user] = await database
    .select({ role: schema.userTable.role })
    .from(schema.userTable)
    .where(eq(schema.userTable.id, userId))
    .limit(1);
  const isAdmin = hasInstanceAdminRole(user?.role);

  let roles: string[] = [];
  let stored: StoredRolePermission[] = [];
  if (!isAdmin) {
    const [member] = await database
      .select({ role: schema.workspaceUserTable.role })
      .from(schema.workspaceUserTable)
      .where(
        and(
          eq(schema.workspaceUserTable.workspaceId, workspaceId),
          eq(schema.workspaceUserTable.userId, userId),
        ),
      )
      .limit(1);
    roles = splitRoles(member?.role);
    stored = roles.length
      ? await database
          .select({
            role: schema.workspaceRoleTable.role,
            permission: schema.workspaceRoleTable.permission,
          })
          .from(schema.workspaceRoleTable)
          .where(
            and(
              eq(schema.workspaceRoleTable.workspaceId, workspaceId),
              inArray(schema.workspaceRoleTable.role, roles),
            ),
          )
      : [];
  }

  const allows = (permissions: PermissionMap) => {
    if (apiKeyPermissions && !satisfies(apiKeyPermissions, permissions)) {
      return false;
    }
    return isAdmin || rolesAllow(roles, stored, permissions);
  };

  return {
    tasks: allows(TASK_READ_INTERNAL),
    comments: allows(COMMENT_READ_INTERNAL),
  };
}
