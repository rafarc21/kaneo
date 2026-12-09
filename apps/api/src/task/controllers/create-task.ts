import { extractAssetIds } from "../../storage/cleanup-assets";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  assetTable,
  columnTable,
  customFieldDefinitionTable,
  customFieldValueTable,
  projectTable,
  taskRelationTable,
  taskTable,
  userTable,
} from "../../database/schema";
import {
  findNewHiddenPicks,
  isChoiceType,
  readHiddenOptions,
  readOptions,
} from "../../custom-field/choice-options";
import { publishEvent } from "../../events";
import { findInaccessibleProjectIds } from "../../project-access/find-inaccessible-project-ids";
import {
  assertAssignableUser,
  getProjectWorkspaceId,
} from "../../utils/assert-assignable-user";
import type { Visibility } from "../../visibility/visibility";
import type { TaskRecurrence } from "../recurrence/schema";
import {
  assertRequiredCustomFields,
  assertValidTaskStatus,
  isCustomFieldValueEmpty,
} from "../validate-task-fields";
import { claimTaskNumber } from "./claim-task-numbers";
import { nextTaskPosition } from "./next-task-position";
import { lockTaskRow } from "./with-locked-task";

type CustomFieldInput = {
  fieldId: string;
  value: string;
};

function deduplicateCustomFields(
  customFields?: CustomFieldInput[],
): CustomFieldInput[] | undefined {
  if (!customFields) {
    return undefined;
  }

  const fieldsById = new Map<string, CustomFieldInput>();

  for (const customField of customFields) {
    fieldsById.set(customField.fieldId, customField);
  }

  return Array.from(fieldsById.values());
}

async function createTask({
  projectId,
  currentUserId,
  userId,
  title,
  status,
  startDate,
  dueDate,
  description,
  priority,
  recurrence,
  customFields,
  draftAssetIds,
  visibility,
  canReadInternal,
  parentTaskId,
}: {
  projectId: string;
  currentUserId: string;
  userId?: string;
  title: string;
  status: string;
  startDate?: Date;
  dueDate?: Date;
  description?: string;
  priority?: string;
  recurrence?: TaskRecurrence;
  customFields?: CustomFieldInput[];
  draftAssetIds?: string[];
  visibility?: Visibility;
  canReadInternal: boolean;
  // Create the task as a subtask of this task in the same transaction as
  // the insert, so an internal parent forces the child internal before
  // task.created is published -- no window where the child is briefly
  // shared and visible to webhooks/plugins (round-4 finding #1).
  parentTaskId?: string;
}) {
  const resolvedStatus = status || "to-do";
  const resolvedPriority = priority || "no-priority";
  const normalizedCustomFields = deduplicateCustomFields(customFields);

  const normalizedUserId = userId?.trim() || undefined;

  await assertValidTaskStatus(resolvedStatus, projectId);

  // A caller lacking read_internal can never create an internal task, even
  // if it asks for one explicitly: the body value is silently coerced to
  // shared rather than rejected, matching the create-ignores-the-attempt
  // behavior other optional fields get in this controller.
  const [projectRow] = await db
    .select({ defaultTaskVisibility: projectTable.defaultTaskVisibility })
    .from(projectTable)
    .where(eq(projectTable.id, projectId))
    .limit(1);
  const resolvedVisibility: Visibility = canReadInternal
    ? (visibility ?? projectRow?.defaultTaskVisibility ?? "shared")
    : "shared";

  const allFields = await db
    .select()
    .from(customFieldDefinitionTable)
    .where(eq(customFieldDefinitionTable.projectId, projectId));

  for (const input of normalizedCustomFields ?? []) {
    const field = allFields.find((candidate) => candidate.id === input.fieldId);
    if (!field || !isChoiceType(field.type)) continue;
    const hidden = readHiddenOptions(
      field.hiddenOptions,
      readOptions(field.options),
    );
    if (findNewHiddenPicks(input.value, null, field.type, hidden).length > 0) {
      throw new HTTPException(400, {
        message: `Custom field "${field.name}" has a hidden option selected.`,
      });
    }
  }

  const mergedCustomFields: CustomFieldInput[] = normalizedCustomFields ?? [];
  const providedFieldIds = new Set(mergedCustomFields.map((f) => f.fieldId));

  for (const field of allFields) {
    if (
      !providedFieldIds.has(field.id) &&
      field.required &&
      field.defaultValue != null &&
      !isCustomFieldValueEmpty(
        field.defaultValue,
        field.type as
          | "number"
          | "boolean"
          | "date"
          | "dropdown"
          | "multiselect",
      )
    ) {
      mergedCustomFields.push({
        fieldId: field.id,
        value: field.defaultValue,
      });
    }
  }

  await assertRequiredCustomFields(projectId, mergedCustomFields);

  let assignee: { name: string } | undefined;

  if (normalizedUserId) {
    await assertAssignableUser(
      normalizedUserId,
      await getProjectWorkspaceId(projectId),
      projectId,
    );

    [assignee] = await db
      .select({ name: userTable.name })
      .from(userTable)
      .where(eq(userTable.id, normalizedUserId));
  }

  const column = await db.query.columnTable.findFirst({
    where: and(
      eq(columnTable.projectId, projectId),
      eq(columnTable.slug, resolvedStatus),
    ),
  });
  // A rule would never fire on a task that starts out completed.
  if (recurrence && column?.isFinal)
    throw new HTTPException(400, {
      message: "Create the task in an open column to make it repeat",
    });

  const { createdTask, workspaceId, parentTask } = await db.transaction(
    async (tx) => {
      const taskNumber = await claimTaskNumber(projectId, tx);
      const workspaceId = await getProjectWorkspaceId(projectId, tx);
      const nextPosition = await nextTaskPosition(
        tx,
        projectId,
        resolvedStatus,
        column?.id ?? null,
      );

      let parentTask:
        | { id: string; projectId: string; visibility: Visibility }
        | undefined;
      let finalVisibility = resolvedVisibility;

      if (parentTaskId) {
        // Locked (not a plain read), through the same `lockTaskRow` helper
        // `withLockedTask` and create-task-relation use, because
        // `finalVisibility` below acts on the parent's visibility. Without
        // the lock, a concurrent `PUT /task/visibility/:id` on the parent
        // could commit a flip in between this read and this transaction's
        // commit, leaving the new subtask (and its published `task.created`
        // event) on the stale pre-flip value.
        //
        // Scoped to the same workspace as the project the new task is being
        // created in -- the same boundary create-task-relation enforces for
        // its source task, so this path can't be used to reference a task
        // in another workspace.
        const lockedParent = await lockTaskRow(tx, parentTaskId);

        if (!lockedParent || lockedParent.workspaceId !== workspaceId) {
          throw new HTTPException(404, {
            message: "Parent task not found",
          });
        }
        parentTask = {
          id: lockedParent.before.id,
          projectId: lockedParent.before.projectId,
          visibility: lockedParent.before.visibility,
        };

        // Round-5 security review (issue #14): a hidden parent must 404
        // exactly like a missing one -- the same convention the normal
        // relation-creation route (create-task-relation.ts) already
        // follows for its source/target tasks. Without this, a caller with
        // task:create but not task:read_internal could tell a missing
        // parent (404) apart from a shared one (200) apart from an
        // internal one (200, but internal) just by watching this
        // response, an existence+visibility oracle this shortcut must not
        // open up. The same route also requires the caller to have access
        // to the PARENT's project specifically (not just permission to
        // create tasks in general), matching the `assertProjectAccess`
        // check create-task-relation makes on its target task.
        if (parentTask.visibility === "internal" && !canReadInternal) {
          throw new HTTPException(404, {
            message: "Parent task not found",
          });
        }
        const inaccessibleParentProjectIds = await findInaccessibleProjectIds(
          currentUserId,
          [parentTask.projectId],
        );
        if (inaccessibleParentProjectIds.length > 0) {
          throw new HTTPException(404, {
            message: "Parent task not found",
          });
        }

        // An internal parent forces the new subtask internal regardless of
        // the project default or any explicit `visibility` in the body --
        // the same parent-wins rule create-task-relation applies when a
        // subtask is linked after the fact, but applied before the first
        // insert so task.created never observes the pre-inheritance value.
        if (parentTask.visibility === "internal") {
          finalVisibility = "internal";
        }
      }

      const [task] = await tx
        .insert(taskTable)
        .values({
          projectId,
          userId: normalizedUserId ?? null,
          title: title || "",
          status: resolvedStatus,
          columnId: column?.id ?? null,
          startDate: startDate || null,
          dueDate: dueDate || null,
          description: description || "",
          priority: resolvedPriority,
          recurrence: recurrence ?? null,
          number: taskNumber,
          position: nextPosition,
          visibility: finalVisibility,
        })
        .returning();

      if (task && parentTask) {
        await tx.insert(taskRelationTable).values({
          sourceTaskId: parentTask.id,
          targetTaskId: task.id,
          relationType: "subtask",
        });
      }

      if (task && draftAssetIds?.length) {
        const referenced = extractAssetIds(description);
        const ids = [...new Set(draftAssetIds)].filter((id) =>
          referenced.has(id),
        );
        if (ids.length) {
          const claimed = await tx
            .update(assetTable)
            .set({
              taskId: task.id,
              surface: "description",
              workspaceId,
            })
            .where(
              and(
                inArray(assetTable.id, ids),
                eq(assetTable.projectId, projectId),
                eq(assetTable.createdBy, currentUserId),
                eq(assetTable.surface, "draft"),
                isNull(assetTable.taskId),
              ),
            )
            .returning({ id: assetTable.id });
          if (claimed.length !== ids.length)
            throw new HTTPException(400, {
              message:
                "Some staged uploads are unavailable or belong to another owner/project",
            });
        }
      }

      if (task && mergedCustomFields.length) {
        await tx.insert(customFieldValueTable).values(
          mergedCustomFields.map(({ fieldId, value }) => ({
            taskId: task.id,
            fieldId,
            value: value.trim(),
          })),
        );
      }

      return { createdTask: task, workspaceId, parentTask };
    },
  );

  if (!createdTask) {
    throw new HTTPException(500, {
      message: "Failed to create task",
    });
  }

  await publishEvent("task.created", {
    ...createdTask,
    workspaceId,
    taskId: createdTask.id,
    userId: createdTask.userId ?? "",
    currentUserId: currentUserId,
    type: "created",
    content: null,
  });

  if (parentTask) {
    // Mirrors create-task-relation's own post-commit publish so the parent's
    // subtask list still updates over the websocket as if the two API calls
    // had been made separately.
    await publishEvent("task-relation.created", {
      sourceTaskId: parentTask.id,
      targetTaskId: createdTask.id,
      relationType: "subtask",
      taskId: parentTask.id,
      projectId: parentTask.projectId,
      userId: currentUserId,
    });
  }

  return {
    ...createdTask,
    assigneeName: assignee?.name,
  };
}

export default createTask;
