import { and, eq, max } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import { projectTable, taskTable } from "../../database/schema";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleTaskCondition } from "../../visibility/visible-task-condition";

async function getProject(
  id: string,
  workspaceId: string,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees the true task-number count, same as the list endpoint.
  access: VisibilityAccess = SHARED_ONLY,
) {
  const project = await db.query.projectTable.findFirst({
    where: and(
      eq(projectTable.id, id),
      eq(projectTable.workspaceId, workspaceId),
    ),
  });

  if (!project) {
    throw new HTTPException(404, {
      message: "Project not found",
    });
  }

  if (access.tasks) return project;

  // Task numbers are sequential across every visibility, so the raw
  // `lastTaskNumber` reveals internal tasks exist (e.g. the board shows 12
  // tasks but the number is 47) to a caller without task:read_internal.
  // Report the highest number among tasks they can actually see instead.
  const [row] = await db
    .select({ maxNumber: max(taskTable.number) })
    .from(taskTable)
    .where(and(eq(taskTable.projectId, id), visibleTaskCondition(access)))
    .limit(1);

  return { ...project, lastTaskNumber: row?.maxNumber ?? 0 };
}

export default getProject;
