import type { Context, Next } from "hono";
import { HTTPException } from "hono/http-exception";
import { ApiError } from "../errors/api-error";
import { isInstanceAdmin } from "./is-instance-admin";
import { missingPermissions } from "./missing-permissions";
import { apiKeyPermissions, memberRoles } from "./require-workspace-permission";
import {
  type PermissionMap,
  rolesAllow,
  rolesMissingPermissions,
  satisfies,
  type StoredRolePermission,
} from "./role-permissions";

// Picks the option with the fewest missing permissions, so a 403 points at
// the option the caller came closest to satisfying instead of just the
// first one in the list.
function closestMissing(
  statements: Record<string, string[]> | null,
  options: readonly PermissionMap[],
): string[] {
  let closest = missingPermissions(statements, options[0] ?? {});
  for (const permissions of options.slice(1)) {
    const missing = missingPermissions(statements, permissions);
    if (missing.length < closest.length) closest = missing;
  }
  return closest;
}

function closestRoleMissing(
  roles: readonly string[],
  stored: readonly StoredRolePermission[],
  options: readonly PermissionMap[],
): string[] {
  let closest = rolesMissingPermissions(roles, stored, options[0] ?? {});
  for (const permissions of options.slice(1)) {
    const missing = rolesMissingPermissions(roles, stored, permissions);
    if (missing.length < closest.length) closest = missing;
  }
  return closest;
}

// Same scope/admin/role resolution order as `requireWorkspacePermission`,
// but passes if ANY of the given permission maps is satisfied instead of
// requiring a single one. Lets a route accept two different grants for the
// same action (e.g. `task:update` or `comment:create` for posting a
// comment) without widening either grant's own meaning.
export function requireAnyWorkspacePermission(
  options: readonly PermissionMap[],
) {
  return async (c: Context, next: Next) => {
    const workspaceId = c.get("workspaceId");
    if (!workspaceId) {
      throw new HTTPException(500, {
        message: "workspaceId not set in context",
      });
    }

    const scope = apiKeyPermissions(c);
    if (
      scope &&
      !options.some((permissions) => satisfies(scope, permissions))
    ) {
      throw new ApiError(403, {
        message: "Insufficient API key scope",
        code: "API_KEY_SCOPE",
        missingPermissions: closestMissing(scope, options),
      });
    }

    if (await isInstanceAdmin(c)) {
      return next();
    }

    if (!c.get("userId")) {
      throw new HTTPException(401, { message: "Unauthorized" });
    }

    const { roles, stored } = await memberRoles(c, workspaceId);
    if (
      !options.some((permissions) => rolesAllow(roles, stored, permissions))
    ) {
      throw new ApiError(403, {
        message: "Insufficient permissions",
        code: "MISSING_PERMISSION",
        missingPermissions: closestRoleMissing(roles, stored, options),
      });
    }

    return next();
  };
}
