import { and, eq } from "drizzle-orm";
import db from "../../database";
import {
  customFieldDefinitionTable,
  customFieldValueTable,
  taskTable,
} from "../../database/schema";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleTaskCondition } from "../../visibility/visible-task-condition";

async function getCustomFieldValuesByProject(
  projectId: string,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees custom field values belonging to an internal task.
  access: VisibilityAccess = SHARED_ONLY,
) {
  return db
    .select({
      id: customFieldValueTable.id,
      taskId: customFieldValueTable.taskId,
      fieldId: customFieldValueTable.fieldId,
      value: customFieldValueTable.value,
      fieldName: customFieldDefinitionTable.name,
      fieldPosition: customFieldDefinitionTable.position,
      fieldType: customFieldDefinitionTable.type,
      fieldOptions: customFieldDefinitionTable.options,
    })
    .from(customFieldValueTable)
    .innerJoin(taskTable, eq(customFieldValueTable.taskId, taskTable.id))
    .innerJoin(
      customFieldDefinitionTable,
      eq(customFieldValueTable.fieldId, customFieldDefinitionTable.id),
    )
    .where(
      and(eq(taskTable.projectId, projectId), visibleTaskCondition(access)),
    );
}

export default getCustomFieldValuesByProject;
