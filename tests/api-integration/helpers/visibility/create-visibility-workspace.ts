import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import db, { schema } from "../../../../apps/api/src/database";
import { createApp } from "../../../../apps/api/src/index";
import { DEFAULT_PROJECT_COLUMNS } from "../../../../apps/api/src/project/controllers/insert-project";
import { mockAuthenticatedSession } from "../auth";
import { restrictToProjects } from "../project-access/restrict-to-projects";
import { CLIENT_ROLE_PERMISSIONS } from "./client-role";

export type Requester = (
  path: string,
  init?: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  },
) => Promise<Response>;

export type VisibilityWorkspace = {
  workspace: typeof schema.workspaceTable.$inferSelect;
  staff: typeof schema.userTable.$inferSelect;
  client: typeof schema.userTable.$inferSelect;
  project: typeof schema.projectTable.$inferSelect;
  sharedTask: typeof schema.taskTable.$inferSelect;
  internalTask: typeof schema.taskTable.$inferSelect;
  internalChild: typeof schema.taskTable.$inferSelect;
  sharedComment: typeof schema.activityTable.$inferSelect;
  internalComment: typeof schema.activityTable.$inferSelect;
  timeEntry: typeof schema.timeEntryTable.$inferSelect;
  markers: string[];
  asClient: Requester;
  asStaff: Requester;
  // Set by a read path's `setup` (see `insertFeed` in `read-paths.ts`) for
  // the ICS calendar feed entry; absent otherwise.
  feedToken?: string;
  // Set by `insertInternalAsset` in `read-paths.ts` for the asset read path;
  // absent otherwise.
  internalAssetId?: string;
};

function createRequester(user: typeof schema.userTable.$inferSelect) {
  const { app } = createApp();
  return (path: string, init: Parameters<Requester>[1] = {}) => {
    mockAuthenticatedSession(user);
    return app.request(`/api${path}`, {
      method: init.method ?? "GET",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
        ...init.headers,
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  };
}

async function insertUser(name: string) {
  const id = `user-${randomUUID()}`;
  const [user] = await db
    .insert(schema.userTable)
    .values({
      id,
      email: `${id}@example.com`,
      emailVerified: true,
      name,
    })
    .returning();
  return user;
}

async function addMember(workspaceId: string, userId: string, role: string) {
  await db.insert(schema.workspaceUserTable).values({
    workspaceId,
    userId,
    role,
    joinedAt: new Date(),
  });
}

// Fixture for the visibility leak matrix: an owner, a `staff` member who can
// see internal items, and a `client` role who cannot. `project` holds one
// shared task, one internal task, one internal subtask of the shared task,
// a shared + internal comment on the shared task, and a time entry — enough
// surface for Tasks 4-14 to assert each read path hides the internal ones
// from the client without hiding them from staff.
export async function createVisibilityWorkspace(): Promise<VisibilityWorkspace> {
  const owner = await insertUser("Visibility Owner");
  const staff = await insertUser("Visibility Staff");
  const client = await insertUser("Visibility Client");

  const workspaceId = `workspace-${randomUUID()}`;
  const [workspace] = await db
    .insert(schema.workspaceTable)
    .values({
      id: workspaceId,
      createdAt: new Date(),
      name: "Visibility Workspace",
      slug: `workspace-${randomUUID()}`,
    })
    .returning();

  await addMember(workspace.id, owner.id, "owner");
  await addMember(workspace.id, staff.id, "member");
  await addMember(workspace.id, client.id, "client");
  await db.insert(schema.workspaceRoleTable).values({
    workspaceId: workspace.id,
    role: "client",
    permission: JSON.stringify(CLIENT_ROLE_PERMISSIONS),
  });

  const [project] = await db
    .insert(schema.projectTable)
    .values({
      workspaceId: workspace.id,
      name: "Visibility Project",
      icon: "Folder",
      slug: "VIS",
      isPublic: true,
    })
    .returning();

  await restrictToProjects(workspace.id, client.id, [project.id]);

  const insertedColumns: (typeof schema.columnTable.$inferSelect)[] = [];
  for (const col of DEFAULT_PROJECT_COLUMNS) {
    const [inserted] = await db
      .insert(schema.columnTable)
      .values({
        projectId: project.id,
        name: col.name,
        slug: col.slug,
        position: col.position,
        isFinal: col.isFinal,
      })
      .returning();
    if (inserted) insertedColumns.push(inserted);
  }
  const todo = insertedColumns.find((column) => column.slug === "to-do");
  if (!todo) throw new Error("Failed to seed default project columns");

  const internalTaskMarker = `INTERNAL-TASK-${randomUUID()}`;
  const internalChildMarker = `INTERNAL-CHILD-${randomUUID()}`;
  const internalCommentMarker = `INTERNAL-COMMENT-${randomUUID()}`;
  const timeEntryMarker = `TIME-ENTRY-${randomUUID()}`;

  const [sharedTask] = await db
    .insert(schema.taskTable)
    .values({
      projectId: project.id,
      title: "Shared task",
      status: todo.slug,
      columnId: todo.id,
      number: 1,
      visibility: "shared",
    })
    .returning();

  const [internalTask] = await db
    .insert(schema.taskTable)
    .values({
      projectId: project.id,
      title: internalTaskMarker,
      status: todo.slug,
      columnId: todo.id,
      number: 2,
      visibility: "internal",
    })
    .returning();

  const [internalChild] = await db
    .insert(schema.taskTable)
    .values({
      projectId: project.id,
      title: internalChildMarker,
      status: todo.slug,
      columnId: todo.id,
      number: 3,
      visibility: "internal",
    })
    .returning();

  await db
    .update(schema.projectTable)
    .set({ lastTaskNumber: 3 })
    .where(eq(schema.projectTable.id, project.id));

  await db.insert(schema.taskRelationTable).values({
    sourceTaskId: sharedTask.id,
    targetTaskId: internalChild.id,
    relationType: "subtask",
  });

  const [sharedComment] = await db
    .insert(schema.activityTable)
    .values({
      taskId: sharedTask.id,
      type: "comment",
      userId: staff.id,
      content: "Shared comment",
      visibility: "shared",
    })
    .returning();

  const [internalComment] = await db
    .insert(schema.activityTable)
    .values({
      taskId: sharedTask.id,
      type: "comment",
      userId: staff.id,
      content: internalCommentMarker,
      visibility: "internal",
    })
    .returning();

  const [timeEntry] = await db
    .insert(schema.timeEntryTable)
    .values({
      taskId: sharedTask.id,
      userId: staff.id,
      description: timeEntryMarker,
      startTime: new Date(),
    })
    .returning();

  return {
    workspace,
    staff,
    client,
    project,
    sharedTask,
    internalTask,
    internalChild,
    sharedComment,
    internalComment,
    timeEntry,
    markers: [
      internalTaskMarker,
      internalChildMarker,
      internalCommentMarker,
      timeEntryMarker,
      internalTask.id,
      internalChild.id,
      internalComment.id,
    ],
    asClient: createRequester(client),
    asStaff: createRequester(staff),
  };
}
