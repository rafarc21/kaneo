import { and, count, eq, isNull, max, min, sql } from "drizzle-orm";
import db from "../../database";
import { projectTable, taskTable } from "../../database/schema";
import { projectAccessCondition } from "../../project-access/project-access-condition";
import {
  SHARED_ONLY,
  type VisibilityAccess,
} from "../../visibility/visibility-access";
import { visibleTaskCondition } from "../../visibility/visible-task-condition";

type ProjectStatistics = {
  completionPercentage: number;
  totalTasks: number;
  dueDate: Date | null;
};

const EMPTY_STATISTICS: ProjectStatistics = {
  completionPercentage: 0,
  totalTasks: 0,
  dueDate: null,
};

async function getProjectStatistics(
  workspaceId: string,
  userId: string,
  includeArchived: boolean,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees internal tasks counted into the totals.
  access: VisibilityAccess = SHARED_ONLY,
) {
  const statisticsByProject = new Map<string, ProjectStatistics>();
  // Task numbers are sequential per project across every visibility, so the
  // true `lastTaskNumber` on the project row reveals internal tasks exist
  // (e.g. the board shows 12 tasks but the number is 47). A caller without
  // task:read_internal gets the highest number among tasks they can
  // actually see instead -- computed in the same visibility-filtered,
  // workspace-scoped query as the statistics above, not a new query shape.
  const visibleLastTaskNumberByProject = new Map<string, number>();

  // Aggregate in the database instead of loading every task row into memory.
  // This endpoint needs three numbers per project; the previous
  // `with: { tasks: true }` made both the query and the response grow linearly
  // with the number of tasks in the workspace. Scoping by workspaceId through
  // a join (rather than an `IN (...projectIds)` list) keeps the statement size
  // constant regardless of how many projects the workspace has.
  const rows = await db
    .select({
      projectId: taskTable.projectId,
      totalTasks: count(),
      completedTasks: count(
        sql`case when ${taskTable.status} in ('done', 'archived') then 1 end`,
      ),
      dueDate: min(taskTable.dueDate),
      maxNumber: max(taskTable.number),
    })
    .from(taskTable)
    .innerJoin(projectTable, eq(taskTable.projectId, projectTable.id))
    .where(
      and(
        eq(projectTable.workspaceId, workspaceId),
        includeArchived ? undefined : isNull(projectTable.archivedAt),
        visibleTaskCondition(access),
      ),
    )
    .groupBy(taskTable.projectId)
    .having(projectAccessCondition(userId, taskTable.projectId));

  for (const row of rows) {
    const totalTasks = Number(row.totalTasks);
    const completedTasks = Number(row.completedTasks);

    statisticsByProject.set(row.projectId, {
      totalTasks,
      completionPercentage:
        totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
      dueDate: row.dueDate ?? null,
    });
    visibleLastTaskNumberByProject.set(row.projectId, row.maxNumber ?? 0);
  }

  return { statisticsByProject, visibleLastTaskNumberByProject };
}

async function getProjects(
  workspaceId: string,
  userId: string,
  includeArchived = false,
  // Fail closed: a caller that forgets to resolve the request's visibility
  // access never sees internal tasks counted into the statistics.
  access: VisibilityAccess = SHARED_ONLY,
) {
  const projects = await db.query.projectTable.findMany({
    where: and(
      eq(projectTable.workspaceId, workspaceId),
      includeArchived ? undefined : isNull(projectTable.archivedAt),
      projectAccessCondition(userId, projectTable.id),
    ),
    // `id` is the deterministic tie-breaker: without it, rows sharing both a
    // position and a createdAt come back in an unspecified order.
    orderBy: (project, { asc }) => [
      asc(project.position),
      asc(project.createdAt),
      asc(project.id),
    ],
  });

  const { statisticsByProject, visibleLastTaskNumberByProject } =
    await getProjectStatistics(workspaceId, userId, includeArchived, access);

  return projects.map((project) => ({
    ...project,
    lastTaskNumber: access.tasks
      ? project.lastTaskNumber
      : (visibleLastTaskNumberByProject.get(project.id) ?? 0),
    statistics: statisticsByProject.get(project.id) ?? EMPTY_STATISTICS,
    archivedTasks: [],
    plannedTasks: [],
    columns: [],
  }));
}

export default getProjects;
