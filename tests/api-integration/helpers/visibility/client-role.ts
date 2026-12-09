import type { PermissionMap } from "../../../../apps/api/src/utils/role-permissions";

// A representative "outside collaborator" role: can read the workspace/
// project/tasks/labels and create comments, but holds neither
// `task:read_internal` nor `comment:read_internal`.
export const CLIENT_ROLE_PERMISSIONS: PermissionMap = {
  workspace: ["read"],
  project: ["read"],
  task: ["read"],
  label: ["read"],
  comment: ["create"],
};
