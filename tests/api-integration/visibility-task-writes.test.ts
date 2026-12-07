import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { readErrorBody } from "./helpers/error-body";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

beforeEach(resetTestDatabase);

function request(
  path: string,
  method: string,
  body?: unknown,
): Promise<Response> {
  const { app } = createApp();
  return app.request(`/api${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}

async function insertTask(
  projectId: string,
  overrides: Partial<typeof schema.taskTable.$inferInsert> & {
    number: number;
  },
) {
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId, title: "Task", status: "to-do", ...overrides })
    .returning();
  if (!task) throw new Error("Failed to seed task");
  return task;
}

async function readTaskVisibility(taskId: string) {
  const row = await db.query.taskTable.findFirst({
    where: eq(schema.taskTable.id, taskId),
  });
  return row?.visibility;
}

describe("visibility: task writes", () => {
  it("create uses project default when body omits visibility", async () => {
    // "admin" holds project:update (needed to change the project default
    // below) as well as task:create and task:read_internal.
    const member = await createWorkspaceMember({ role: "admin" });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    // createProjectFixture doesn't set it explicitly; the column default
    // ("internal") is what a fresh project starts with.
    expect(project.defaultTaskVisibility).toBe("internal");
    mockAuthenticatedSession(member.user);

    const first = await request(`/task/${project.id}`, "POST", {
      title: "First",
      description: "",
      priority: "low",
      status: "to-do",
    });
    expect(first.status).toBe(200);
    expect((await first.json()).visibility).toBe("internal");

    const putResponse = await request(`/project/${project.id}`, "PUT", {
      name: project.name,
      icon: project.icon ?? "Layout",
      slug: project.slug,
      description: project.description ?? "",
      isPublic: project.isPublic ?? false,
      defaultTaskVisibility: "shared",
    });
    expect(putResponse.status).toBe(200);

    const second = await request(`/task/${project.id}`, "POST", {
      title: "Second",
      description: "",
      priority: "low",
      status: "to-do",
    });
    expect(second.status).toBe(200);
    expect((await second.json()).visibility).toBe("shared");
  });

  it("create honors explicit visibility for staff", async () => {
    const member = await createWorkspaceMember();
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    expect(project.defaultTaskVisibility).toBe("internal");
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/${project.id}`, "POST", {
      title: "Explicit shared",
      description: "",
      priority: "low",
      status: "to-do",
      visibility: "shared",
    });

    expect(response.status).toBe(200);
    expect((await response.json()).visibility).toBe("shared");
  });

  it("create forces shared for caller without read_internal", async () => {
    const role = "contributor";
    const member = await createWorkspaceMember({ role });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: member.workspace.id,
      role,
      permission: JSON.stringify({
        task: ["read", "create"],
        project: ["read"],
        workspace: ["read"],
      }),
    });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/${project.id}`, "POST", {
      title: "Attempted internal",
      description: "",
      priority: "low",
      status: "to-do",
      visibility: "internal",
    });

    expect(response.status).toBe(200);
    expect((await response.json()).visibility).toBe("shared");
  });

  it("sets visibility via dedicated route", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const sharedTask = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "shared",
    });
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/visibility/${sharedTask.id}`, "PUT", {
      visibility: "internal",
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      id: string;
      visibility: string;
      cascadedTaskIds: string[];
    };
    expect(payload.visibility).toBe("internal");
    expect(payload.id).toBe(sharedTask.id);
    expect(payload.cascadedTaskIds).toEqual([]);
    expect(await readTaskVisibility(sharedTask.id)).toBe("internal");
  });

  it("member without read_internal cannot set visibility", async () => {
    const role = "updater";
    const member = await createWorkspaceMember({ role });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: member.workspace.id,
      role,
      permission: JSON.stringify({
        task: ["read", "update"],
        project: ["read"],
        workspace: ["read"],
      }),
    });
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const sharedTask = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "shared",
    });
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/visibility/${sharedTask.id}`, "PUT", {
      visibility: "internal",
    });

    expect(response.status).toBe(403);
    expect(await readTaskVisibility(sharedTask.id)).toBe("shared");
  });

  it("internal cascades to subtask descendants", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const parent = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "shared",
    });
    const child = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 2,
      visibility: "shared",
    });
    const grandchild = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 3,
      visibility: "shared",
    });
    await db.insert(schema.taskRelationTable).values([
      {
        sourceTaskId: parent.id,
        targetTaskId: child.id,
        relationType: "subtask",
      },
      {
        sourceTaskId: child.id,
        targetTaskId: grandchild.id,
        relationType: "subtask",
      },
    ]);
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/visibility/${parent.id}`, "PUT", {
      visibility: "internal",
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { cascadedTaskIds: string[] };
    expect(new Set(payload.cascadedTaskIds)).toEqual(
      new Set([child.id, grandchild.id]),
    );

    expect(await readTaskVisibility(parent.id)).toBe("internal");
    expect(await readTaskVisibility(child.id)).toBe("internal");
    expect(await readTaskVisibility(grandchild.id)).toBe("internal");
  });

  it("shared rejected under internal parent", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const parent = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "internal",
    });
    const child = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 2,
      visibility: "internal",
    });
    await db.insert(schema.taskRelationTable).values({
      sourceTaskId: parent.id,
      targetTaskId: child.id,
      relationType: "subtask",
    });
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/visibility/${child.id}`, "PUT", {
      visibility: "shared",
    });

    expect(response.status).toBe(409);
    expect(await readErrorBody(response)).toMatchObject({
      message: "Parent task is internal",
    });
    expect(await readTaskVisibility(child.id)).toBe("internal");
  });

  it("linking subtask under internal parent makes child initially internal", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const internalParent = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "internal",
    });
    const previouslySharedChild = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 2,
      visibility: "shared",
    });
    mockAuthenticatedSession(member.user);

    const response = await request("/task-relation", "POST", {
      sourceTaskId: internalParent.id,
      targetTaskId: previouslySharedChild.id,
      relationType: "subtask",
    });

    expect(response.status).toBe(200);
    expect(await readTaskVisibility(previouslySharedChild.id)).toBe("internal");
  });

  it("linking subtask under internal parent cascades to the child's existing descendants", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const internalParent = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "internal",
    });
    const child = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 2,
      visibility: "shared",
    });
    const grandchild = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 3,
      visibility: "shared",
    });
    await db.insert(schema.taskRelationTable).values({
      sourceTaskId: child.id,
      targetTaskId: grandchild.id,
      relationType: "subtask",
    });
    mockAuthenticatedSession(member.user);

    const response = await request("/task-relation", "POST", {
      sourceTaskId: internalParent.id,
      targetTaskId: child.id,
      relationType: "subtask",
    });

    expect(response.status).toBe(200);
    expect(await readTaskVisibility(child.id)).toBe("internal");
    expect(await readTaskVisibility(grandchild.id)).toBe("internal");
  });

  it("duplicate copies visibility", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const internalTask = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "internal",
    });
    await db
      .update(schema.projectTable)
      .set({ lastTaskNumber: 1 })
      .where(eq(schema.projectTable.id, project.id));
    mockAuthenticatedSession(member.user);

    const response = await request(
      `/task/duplicate/${internalTask.id}`,
      "POST",
      {},
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { visibility: string };
    expect(payload.visibility).toBe("internal");
  });

  it("full PUT keeps internal visibility", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    const internalTask = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      position: 1,
      priority: "low",
      visibility: "internal",
    });
    mockAuthenticatedSession(member.user);

    const response = await request(`/task/${internalTask.id}`, "PUT", {
      title: internalTask.title,
      status: internalTask.status,
      priority: internalTask.priority,
      projectId: project.id,
      position: internalTask.position,
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { visibility: string };
    expect(payload.visibility).toBe("internal");
    expect(await readTaskVisibility(internalTask.id)).toBe("internal");
  });
});
