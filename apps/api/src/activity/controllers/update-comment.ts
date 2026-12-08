import { and, eq } from "drizzle-orm";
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
  const [existing] = await db
    .select({
      id: activityTable.id,
      content: activityTable.content,
      taskId: activityTable.taskId,
      userId: activityTable.userId,
    })
    .from(activityTable)
    .where(and(eq(activityTable.id, id), eq(activityTable.type, "comment")))
    .limit(1);

  const isAuthor = existing?.userId === userId;
  // A webhook/import insert stores `userId: null` since the commenter isn't
  // a Kaneo user, so `isAuthor` can never match that row. The caller
  // computes `allowAuthorlessVisibilityFlip` only when it holds
  // task:read_internal and is attempting a visibility change, so this only
  // grants access to flip VISIBILITY on that specific authorless case --
  // never to change its content, and never for another real author's
  // comment, which `existing.userId === null` rules out.
  const canAccessAsAuthorless =
    !isAuthor &&
    existing?.userId === null &&
    options.allowAuthorlessVisibilityFlip === true;

  if (!existing || (!isAuthor && !canAccessAsAuthorless)) {
    throw new HTTPException(404, {
      message: "Comment not found or you are not the author",
    });
  }

  // Content may only ever be changed by the real, matching author. The
  // authorless-flip path above grants visibility-only access, so a non-
  // author's `content` field is ignored here even if it differs from the
  // stored value -- an imported comment's content came from the external
  // system verbatim and can never be edited by anyone else.
  const [updated] = await db
    .update(activityTable)
    .set({
      ...(isAuthor ? { content } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
    })
    .where(and(eq(activityTable.id, id), eq(activityTable.type, "comment")))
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

  // Asset bookkeeping must track the content that was actually stored, not
  // whatever a non-author's ignored `content` field happened to say. A
  // comment row always carries content; the fallback is purely to satisfy
  // the column's nullable type.
  const effectiveContent = isAuthor ? content : (existing.content ?? "");

  await linkCommentAssets(effectiveContent, {
    taskId: existing.taskId,
    userId,
    activityId: id,
  });

  deleteOrphanedAssets(existing.content, effectiveContent, {
    taskId: existing.taskId,
  }).catch(() => {});

  return updated;
}

export default updateComment;
