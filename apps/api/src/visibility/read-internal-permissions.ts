import type { PermissionMap } from "../utils/role-permissions";

// Shared permission shapes for the two "see internal items" gates. Internal
// tasks and internal comments are independent grants (a role can see one
// without the other), so controllers/resolvers check them separately.
export const TASK_READ_INTERNAL: PermissionMap = { task: ["read_internal"] };
export const COMMENT_READ_INTERNAL: PermissionMap = {
  comment: ["read_internal"],
};
