import { and, eq, exists, isNull, or } from "drizzle-orm";
import db from "../../database";
import { labelTable, taskTable } from "../../database/schema";
import { projectAccessCondition } from "../../project-access/project-access-condition";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleTaskCondition } from "../../visibility/visible-task-condition";

function getLabelsByWorkspaceId(
  workspaceId: string,
  userId: string,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees a label's `taskId` tying it to an internal task.
  access: VisibilityAccess = SHARED_ONLY,
) {
  return db
    .select()
    .from(labelTable)
    .where(
      and(
        eq(labelTable.workspaceId, workspaceId),
        or(
          isNull(labelTable.taskId),
          exists(
            db
              .select({ id: taskTable.id })
              .from(taskTable)
              .where(
                and(
                  eq(taskTable.id, labelTable.taskId),
                  projectAccessCondition(userId, taskTable.projectId),
                  visibleTaskCondition(access),
                ),
              ),
          ),
        ),
      ),
    );
}

export default getLabelsByWorkspaceId;
