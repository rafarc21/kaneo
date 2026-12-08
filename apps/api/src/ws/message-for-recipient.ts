import type { ProjectBroadcastMessage } from "./project-message-schema";

// Pure per-recipient rewrite of an already-queued broadcast message. Called
// once per connected socket right before sending, never closes a socket --
// it only decides what (if anything) that socket is allowed to see.
export function messageForRecipient(
  message: ProjectBroadcastMessage,
  canRead: { tasks: boolean; comments: boolean },
): ProjectBroadcastMessage | null {
  if (message.type === "TASKS_REORDERED") {
    if (canRead.tasks || !message.internalTaskIds?.length) return message;
    const hidden = new Set(message.internalTaskIds);
    const tasks = message.tasks.filter((task) => !hidden.has(task.id));
    return tasks.length === 0 ? null : { ...message, tasks };
  }

  if (!canRead.tasks && message.taskVisibility === "internal") {
    // A task that just became internal must disappear from boards that can
    // no longer see it, rather than silently going stale.
    return message.becameInternal && message.taskId
      ? {
          type: "TASK_DELETED",
          projectId: message.projectId,
          taskId: message.taskId,
        }
      : null;
  }

  if (!canRead.comments && message.commentVisibility === "internal") {
    return null;
  }

  return message;
}
