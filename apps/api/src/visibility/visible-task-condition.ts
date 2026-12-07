import { eq, inArray, or, type SQL, type SQLWrapper } from "drizzle-orm";
import { taskTable } from "../database/schema";
import type { VisibilityAccess } from "./visibility-access";

// `undefined` means "no filter" so callers can drop it straight into an
// existing `and(...)` without a branch.
export function visibleTaskCondition(
  access: VisibilityAccess,
  visibility: SQLWrapper = taskTable.visibility,
): SQL | undefined {
  if (access.tasks) return undefined;
  return eq(visibility, "shared");
}

// Multi-workspace variant (search, etc.): a row from a workspace the caller
// can read internal tasks in passes regardless of its own visibility; every
// other row still needs `visibility = 'shared'`.
export function visibleTaskInWorkspacesCondition(
  readInternalWorkspaceIds: readonly string[],
  workspaceId: SQLWrapper,
  visibility: SQLWrapper = taskTable.visibility,
): SQL {
  if (readInternalWorkspaceIds.length === 0) {
    return eq(visibility, "shared");
  }
  // `or(...)` always returns `SQL` here since it is always called with two
  // conditions; the `| undefined` in its type only covers the zero-arg case.
  return or(
    inArray(workspaceId, [...readInternalWorkspaceIds]),
    eq(visibility, "shared"),
  ) as SQL;
}
