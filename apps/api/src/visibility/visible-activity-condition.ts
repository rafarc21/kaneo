import { inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { activityTable } from "../database/schema";
import type { VisibilityAccess } from "./visibility-access";

// Non-comment activity rows carry no visibility (NULL) and must always
// pass, so this is `IS DISTINCT FROM 'internal'` rather than `= 'shared'`.
function sharedOrNonComment(visibility: SQLWrapper): SQL {
  return sql`${visibility} IS DISTINCT FROM 'internal'`;
}

export function visibleActivityCondition(
  access: VisibilityAccess,
  visibility: SQLWrapper = activityTable.visibility,
): SQL | undefined {
  if (access.comments) return undefined;
  return sharedOrNonComment(visibility);
}

export function visibleActivityInWorkspacesCondition(
  readInternalWorkspaceIds: readonly string[],
  workspaceId: SQLWrapper,
  visibility: SQLWrapper = activityTable.visibility,
): SQL {
  if (readInternalWorkspaceIds.length === 0) {
    return sharedOrNonComment(visibility);
  }
  return or(
    inArray(workspaceId, [...readInternalWorkspaceIds]),
    sharedOrNonComment(visibility),
  ) as SQL;
}
