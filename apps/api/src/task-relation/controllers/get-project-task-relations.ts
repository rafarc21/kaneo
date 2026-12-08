import { and, eq, inArray } from "drizzle-orm";
import db from "../../database";
import { taskRelationTable, taskTable } from "../../database/schema";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleTaskCondition } from "../../visibility/visible-task-condition";

/**
 * Every relation joining two tasks in the project.
 *
 * The per-task endpoint cannot serve a list view, which would otherwise need
 * one request per row. Relations reaching outside the project are excluded
 * rather than returned with a dangling end: the view can only render a task it
 * is already showing, and the id alone would expose a task the caller may not
 * be able to open. The same exclusion applies to internal tasks the caller
 * lacks task:read_internal for.
 */
async function getProjectTaskRelations(
  projectId: string,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees a relation to an internal task through this list.
  access: VisibilityAccess = SHARED_ONLY,
) {
  const projectTaskIds = db
    .select({ id: taskTable.id })
    .from(taskTable)
    .where(
      and(eq(taskTable.projectId, projectId), visibleTaskCondition(access)),
    );

  return db
    .select({
      id: taskRelationTable.id,
      sourceTaskId: taskRelationTable.sourceTaskId,
      targetTaskId: taskRelationTable.targetTaskId,
      relationType: taskRelationTable.relationType,
      createdAt: taskRelationTable.createdAt,
    })
    .from(taskRelationTable)
    .where(
      and(
        inArray(taskRelationTable.sourceTaskId, projectTaskIds),
        inArray(taskRelationTable.targetTaskId, projectTaskIds),
      ),
    );
}

export default getProjectTaskRelations;
