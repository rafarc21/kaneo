import { and, eq, inArray } from "drizzle-orm";
import db, { schema } from "../database";
import { hasInstanceAdminRole } from "../utils/instance-admin-role";
import {
  type PermissionMap,
  rolesAllow,
  type StoredRolePermission,
} from "../utils/role-permissions";
import { splitRoles } from "../utils/split-roles";

// Batch version of the read_internal check for cases that need to know
// "which of these N users can see this" at once (notification fan-out,
// WebSocket delivery) instead of N round trips. Instance admins are always
// included, regardless of their stored workspace role.
export async function filterInternalReaders(
  workspaceId: string,
  userIds: Iterable<string>,
  permissions: PermissionMap,
  database: Pick<typeof db, "select"> = db,
): Promise<Set<string>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Set();

  const [users, members] = await Promise.all([
    database
      .select({ id: schema.userTable.id, role: schema.userTable.role })
      .from(schema.userTable)
      .where(inArray(schema.userTable.id, ids)),
    database
      .select({
        userId: schema.workspaceUserTable.userId,
        role: schema.workspaceUserTable.role,
      })
      .from(schema.workspaceUserTable)
      .where(
        and(
          eq(schema.workspaceUserTable.workspaceId, workspaceId),
          inArray(schema.workspaceUserTable.userId, ids),
        ),
      ),
  ]);

  const adminIds = new Set(
    users.filter((user) => hasInstanceAdminRole(user.role)).map((u) => u.id),
  );

  const memberRoles = new Map(
    members.map((member) => [member.userId, splitRoles(member.role)]),
  );
  const roleNames = [...new Set([...memberRoles.values()].flat())];
  const stored: StoredRolePermission[] = roleNames.length
    ? await database
        .select({
          role: schema.workspaceRoleTable.role,
          permission: schema.workspaceRoleTable.permission,
        })
        .from(schema.workspaceRoleTable)
        .where(
          and(
            eq(schema.workspaceRoleTable.workspaceId, workspaceId),
            inArray(schema.workspaceRoleTable.role, roleNames),
          ),
        )
    : [];

  const readers = new Set<string>();
  for (const id of ids) {
    if (
      adminIds.has(id) ||
      rolesAllow(memberRoles.get(id) ?? [], stored, permissions)
    ) {
      readers.add(id);
    }
  }
  return readers;
}
