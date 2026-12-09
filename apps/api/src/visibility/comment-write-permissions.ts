import type { PermissionMap } from "../utils/role-permissions";

// Gate for posting/editing/deleting a comment: either grant is enough. A
// role with `task:update` can already change anything on the task, and a
// role with only `comment:create` (e.g. an outside collaborator) can still
// comment without being able to edit the task itself.
export const COMMENT_WRITE_PERMISSIONS: readonly PermissionMap[] = [
  { task: ["update"] },
  { comment: ["create"] },
];
