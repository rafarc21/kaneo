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
// notification, not just internal ones.
export async function outboundAllowed(
  event: { taskId: string; commentVisibility?: Visibility | null },
  database: Pick<typeof db, "query"> = db,
): Promise<boolean> {
  if (event.commentVisibility === "internal") return false;

  const task = await database.query.taskTable.findFirst({
    where: eq(taskTable.id, event.taskId),
    columns: { visibility: true },
  });
  return task?.visibility !== "internal";
}
