import * as v from "valibot";

const projectMessageFields = {
  projectId: v.string(),
  taskId: v.optional(v.string()),
  sourceTaskId: v.optional(v.string()),
  targetTaskId: v.optional(v.string()),
  linksChanged: v.optional(v.boolean()),
  taskTitleChanged: v.optional(v.boolean()),
  // Current visibility of the task/comment this message describes, resolved
  // at publish time. Absent means "not internal" (shared, or a message type
  // that carries no task/comment of its own). The delivery loop uses these
  // to suppress or rewrite the message per recipient -- see
  // `messageForRecipient`.
  taskVisibility: v.optional(v.picklist(["shared", "internal"])),
  commentVisibility: v.optional(v.picklist(["shared", "internal"])),
  // Set only when a task's visibility just flipped shared -> internal. Tells
  // the per-recipient filter to rewrite this message into a TASK_DELETED for
  // recipients who can no longer see the task, instead of only suppressing it.
  becameInternal: v.optional(v.boolean()),
};

export const projectMessageSchema = v.union([
  v.object({
    ...projectMessageFields,
    type: v.picklist([
      "COMMENT_UPDATED",
      "PROJECT_MEMBERS_UPDATED",
      "PROJECT_MOVED",
      "PROJECT_UPDATED",
      "TASK_CREATED",
      "TASK_DELETED",
      "TASK_LABEL_UPDATED",
      "TASK_MOVED",
      "TASK_RELATION_UPDATED",
      "TASK_UPDATED",
    ]),
  }),
  v.object({
    ...projectMessageFields,
    type: v.literal("TASKS_REORDERED"),
    tasks: v.array(
      v.object({
        id: v.string(),
        position: v.nullable(v.number()),
        status: v.optional(v.string()),
      }),
    ),
    // Ids within `tasks` that are currently internal, resolved at publish
    // time. The per-recipient filter strips these out for recipients
    // lacking task:read_internal instead of hiding the whole reorder.
    internalTaskIds: v.optional(v.array(v.string())),
  }),
]);

export type ProjectBroadcastMessage = v.InferOutput<
  typeof projectMessageSchema
>;
