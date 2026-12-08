import { and, eq, isNull, or } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import { activityTable, taskTable } from "../../database/schema";
import { publishEvent } from "../../events";
import { deleteOrphanedAssets } from "../../storage/cleanup-assets";
import { linkCommentAssets } from "../../storage/link-comment-assets";
import type { Visibility } from "../../visibility/visibility";

async function updateComment(
  userId: string,
  id: string,
  content: string,
  visibility?: Visibility,
  options: { allowAuthorlessVisibilityFlip?: boolean } = {},
) {
  // A webhook/import insert stores `userId: null` since the commenter isn't
  // a Kaneo user -- the plain author match below can never hit that row, so
  // it could never be flipped by anyone. The caller computes this flag only
  // when it holds task:read_internal and is attempting a visibility change,
  // so this only widens the match for that specific authorless case, never
  // for another real author's comment.
  const authorMatch = options.allowAuthorlessVisibilityFlip
    ? or(eq(activityTable.userId, userId), isNull(activityTable.userId))
    : eq(activityTable.userId, userId);

  const [existing] = await db
    .select({
      id: activityTable.id,
      content: activityTable.content,
      taskId: activityTable.taskId,
    })
    .from(activityTable)
    .where(
      and(
        eq(activityTable.id, id),
        authorMatch,
        eq(activityTable.type, "comment"),
      ),
    )
    .limit(1);

  if (!existing) {
    throw new HTTPException(404, {
      message: "Comment not found or you are not the author",
    });
  }

  const [updated] = await db
    .update(activityTable)
    .set({
      content,
      ...(visibility !== undefined ? { visibility } : {}),
    })
    .where(
      and(
        eq(activityTable.id, id),
        authorMatch,
        eq(activityTable.type, "comment"),
      ),
    )
    .returning();

  if (!updated) {
    throw new HTTPException(404, {
      message: "Comment not found or you are not the author",
    });
  }

  const [task] = await db
    .select({ projectId: taskTable.projectId })
    .from(taskTable)
    .where(eq(taskTable.id, updated.taskId))
    .limit(1);

  if (task) {
    await publishEvent("comment.updated", {
      ...updated,
      projectId: task.projectId,
      userId,
    });
  }

  await linkCommentAssets(content, {
    taskId: existing.taskId,
    userId,
    activityId: id,
  });

  deleteOrphanedAssets(existing.content, content, {
    taskId: existing.taskId,
  }).catch(() => {});

  return updated;
}

export default updateComment;
