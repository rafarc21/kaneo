import { and, desc, eq } from "drizzle-orm";
import db from "../../database";
import { activityTable } from "../../database/schema";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleActivityCondition } from "../../visibility/visible-activity-condition";
import { redactInaccessibleMoves } from "../redact-inaccessible-moves";

// Fail closed: a caller that forgets to resolve the request's visibility
// access never sees an internal comment in the feed.
async function getActivitiesFromTaskId(
  taskId: string,
  viewerId: string,
  limit?: number,
  access: VisibilityAccess = SHARED_ONLY,
) {
  const activities = await db.query.activityTable.findMany({
    where: and(
      eq(activityTable.taskId, taskId),
      visibleActivityCondition(access),
    ),
    orderBy: [desc(activityTable.createdAt), desc(activityTable.id)],
    limit,
  });

  activities.forEach((x) => {
    if (x.content && x.type !== "comment") {
      x.content = x.content.replace(/\n+/g, "\n");
    }
  });

  return redactInaccessibleMoves(viewerId, activities);
}

export default getActivitiesFromTaskId;
