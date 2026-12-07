import type { Context } from "hono";
import { workspacePermissionChecker } from "../utils/require-workspace-permission";
import {
  COMMENT_READ_INTERNAL,
  TASK_READ_INTERNAL,
} from "./read-internal-permissions";
import type { VisibilityAccess } from "./visibility-access";

// Resolves what the current request may see for internal tasks/comments.
// Delegates every rule (API-key scope restriction, instance-admin override,
// role grants) to `workspacePermissionChecker`, which already implements
// them for the rest of the permission system — this just asks it about the
// two read_internal gates instead of reinventing the resolution order.
export async function resolveVisibilityAccess(
  c: Context,
): Promise<VisibilityAccess> {
  const allows = await workspacePermissionChecker(c);
  return {
    tasks: allows(TASK_READ_INTERNAL),
    comments: allows(COMMENT_READ_INTERNAL),
  };
}
