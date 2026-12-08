import { eq } from "drizzle-orm";
import db from "../database";
import { taskTable } from "../database/schema";
import type { Visibility } from "./visibility";

// External integrations (generic webhook, GitHub/Gitea/GitLab sync, the
// plugin-host bridge) have no concept of "internal" — once an event or
// comment leaves the process there is no way to claw it back. Call this at
// the top of every outbound send/bridge path and skip when it returns false.
//
// A missing task row (already deleted, e.g. by the time `task.deleted`
// fires) is treated as shared: there is no visibility left to protect, and
// failing closed here would silently swallow every ordinary task-deleted
// notification, not just internal ones. That fallback is only safe for the
// genuinely-ambiguous case where the caller never knew the task's
// visibility. A `task.deleted`-style event can — and must — capture the
// task's visibility before the row is deleted and pass it as `visibility`;
// when present, it is trusted directly instead of looking up a row that is
// already gone (which would otherwise always resolve to "shared").
export async function outboundAllowed(
  event: {
    taskId: string;
    visibility?: Visibility | null;
    commentVisibility?: Visibility | null;
  },
  database: Pick<typeof db, "query"> = db,
): Promise<boolean> {
  if (event.commentVisibility === "internal") return false;
  if (event.visibility !== undefined) return event.visibility !== "internal";

  const task = await database.query.taskTable.findFirst({
    where: eq(taskTable.id, event.taskId),
    columns: { visibility: true },
  });
  return task?.visibility !== "internal";
}
