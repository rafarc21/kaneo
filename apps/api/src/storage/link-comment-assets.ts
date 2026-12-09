import { and, eq, inArray, isNull } from "drizzle-orm";
import db from "../database";
import { assetTable } from "../database/schema";
import { extractAssetIds } from "./cleanup-assets";

export interface CommentAssetLinkScope {
  taskId: string;
  userId: string;
  activityId: string;
}

/**
 * Claims any unlinked "comment" surface assets referenced in a comment's
 * content for that comment, so the comment's visibility applies to the
 * assets transitively (see `authorizeAssetAccess`). Scoped to the same
 * task and uploader as the asset was staged under, same as how
 * `create-task` claims draft assets for a new task's description.
 */
export async function linkCommentAssets(
  content: string,
  scope: CommentAssetLinkScope,
): Promise<void> {
  const ids = [...extractAssetIds(content)];
  if (ids.length === 0) return;

  await db
    .update(assetTable)
    .set({ activityId: scope.activityId })
    .where(
      and(
        inArray(assetTable.id, ids),
        eq(assetTable.taskId, scope.taskId),
        eq(assetTable.createdBy, scope.userId),
        eq(assetTable.surface, "comment"),
        isNull(assetTable.activityId),
      ),
    );
}
