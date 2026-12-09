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

// Round-4 security review (issue #12), finding 2: `createTask`'s
// `parentTaskId` branch read the parent's visibility via a plain,
// unlocked `SELECT ... .limit(1)` inside its transaction. A concurrent
// `PUT /task/visibility/:id` flipping the parent between that read and this
// transaction's commit would leave the new subtask (and its published
// `task.created` event) on the stale pre-flip visibility.
//
// Verified here with a real Postgres transaction (not a timing heuristic),
// the same technique `task-relation-boundaries.test.ts` uses for the
// equivalent create-task-relation fix: a concurrent holder locks the parent
// task row, flips its visibility, and only commits once released. The
// task-create transaction is started while that lock is held and genuinely
// blocks until the holder releases -- proving the two transactions actually
// serialize around that row.
describe("task creation re-reads parent visibility under a row lock", () => {
  it("blocks on a concurrently locked parent task and then sees its committed, not stale, visibility", async () => {
    const member = await createWorkspaceMember();
    const { project, columns } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    // The project default is "shared"; the lock-holder flips the parent to
    // "internal". Only a correctly-locked re-read of the parent's visibility
    // can make the new subtask come out internal instead of the default.
    await db
      .update(schema.projectTable)
      .set({ defaultTaskVisibility: "shared" })
      .where(eq(schema.projectTable.id, project.id));
    const parent = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 1,
      visibility: "shared",
    });
    // `insertTask` seeds a row directly, bypassing the number-claiming
    // route path, so the project's counter must be caught up by hand --
    // otherwise the create-task call below claims the same number 1.
    await db
      .update(schema.projectTable)
      .set({ lastTaskNumber: parent.number ?? 1 })
      .where(eq(schema.projectTable.id, project.id));
    mockAuthenticatedSession(member.user);

    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releaseLock!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    // Simulates a concurrent `PUT /task/visibility/:id` request: it locks
    // the same parent task row the create transaction must read, flips its
    // visibility, and only commits once released below.
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.taskTable.id })
        .from(schema.taskTable)
        .where(eq(schema.taskTable.id, parent.id))
        .for("update", { of: schema.taskTable });
      markLocked();
      await released;
      await tx
        .update(schema.taskTable)
        .set({ visibility: "internal" })
        .where(eq(schema.taskTable.id, parent.id));
    });

    await locked;

    const creating = request(`/task/${project.id}`, "POST", {
      title: "New subtask",
      description: "",
      priority: "no-priority",
      status: "to-do",
      parentTaskId: parent.id,
    });

    // While the holder keeps the lock, the create transaction must still be
    // pending -- a real row-lock wait blocks indefinitely rather than timing
    // out, so there is no window to mistune here.
    const stillPending = Symbol("pending");
    const raced = await Promise.race([
      creating.then(() => "settled" as const),
      new Promise((resolve) => setTimeout(() => resolve(stillPending), 300)),
    ]);
    expect(raced).toBe(stillPending);

    releaseLock();
    await holder;

    const response = await creating;
    expect(response.status).toBe(200);
    const created = (await response.json()) as {
      id: string;
      visibility: string;
    };

    // The discriminating assertion: if the create transaction had cached
    // "shared" (the value before the flip) instead of re-reading under the
    // lock, the new subtask would come out shared instead of internal.
    expect(created.visibility).toBe("internal");
    expect(await readTaskVisibility(created.id)).toBe("internal");
    expect(await readTaskVisibility(parent.id)).toBe("internal");
  });
});

// Round-5 security review (issue #14): `updateTaskVisibility`'s cascade
// computes the descendant set (`listSubtaskDescendantIds`) with a plain,
// unlocked read, then only locks each descendant row as a side effect of
// the final `UPDATE ... WHERE id IN (that stale list)`. A concurrent
// `POST /task-relation` linking a brand-new subtask under one of those
// descendants -- while it still reads as the pre-flip visibility, because
// this transaction hasn't committed yet -- can commit a relation the
// descendant list never saw, leaving that new task permanently shared
// under a chain that is now entirely internal above it.
//
// Verified here with a real Postgres transaction, not a timing heuristic:
// a concurrent holder locks the shared descendant task row first (mirroring
// create-task-relation's own `lockTaskRow` call), captures its pre-flip
// visibility, and only inserts the new subtask relation once released. The
// visibility-flip request is started while that lock is held and must
// genuinely block on it -- proving the two transactions serialize around
// that row -- before the holder's insert and commit run.
describe("visibility cascade locks descendants against a concurrent subtask link", () => {
  it("brings a subtask linked mid-cascade under the flipped chain to internal too", async () => {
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
    const lateSibling = await insertTask(project.id, {
      status: columns.todo.slug,
      columnId: columns.todo.id,
      number: 3,
      visibility: "shared",
    });
    await db.insert(schema.taskRelationTable).values({
      sourceTaskId: parent.id,
      targetTaskId: child.id,
      relationType: "subtask",
    });
    mockAuthenticatedSession(member.user);

    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releaseLock!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    // Simulates a concurrent `POST /task-relation` linking `lateSibling` as
    // a new subtask of `child`: it locks `child`'s row (as
    // create-task-relation's own `lockTaskRow` call does), captures the
    // visibility that read sees, and only inserts the relation (inheriting
    // from that captured value, exactly like create-task-relation's own
    // inheritance check) once released below.
    const holder = db.transaction(async (tx) => {
      const [lockedChild] = await tx
        .select({ visibility: schema.taskTable.visibility })
        .from(schema.taskTable)
        .where(eq(schema.taskTable.id, child.id))
        .for("update", { of: schema.taskTable });
      const capturedVisibility = lockedChild?.visibility;
      markLocked();
      await released;
      await tx.insert(schema.taskRelationTable).values({
        sourceTaskId: child.id,
        targetTaskId: lateSibling.id,
        relationType: "subtask",
      });
      if (capturedVisibility === "internal") {
        await tx
          .update(schema.taskTable)
          .set({ visibility: "internal" })
          .where(eq(schema.taskTable.id, lateSibling.id));
      }
    });

    await locked;

    const flipping = request(`/task/visibility/${parent.id}`, "PUT", {
      visibility: "internal",
    });

    // While the holder keeps `child` locked, the visibility-flip's cascade
    // UPDATE needs that same row and must still be pending -- a real
    // row-lock wait blocks indefinitely rather than timing out, so there is
    // no window to mistune here.
    const stillPending = Symbol("pending");
    const raced = await Promise.race([
      flipping.then(() => "settled" as const),
      new Promise((resolve) => setTimeout(() => resolve(stillPending), 300)),
    ]);
    expect(raced).toBe(stillPending);

    releaseLock();
    await holder;

    const response = await flipping;
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { cascadedTaskIds: string[] };

    // The discriminating assertion: a cascade that only re-uses the
    // descendant list computed before the holder's insert committed would
    // cascade `child` but never discover `lateSibling`.
    expect(new Set(payload.cascadedTaskIds)).toEqual(
      new Set([child.id, lateSibling.id]),
    );
    expect(await readTaskVisibility(parent.id)).toBe("internal");
    expect(await readTaskVisibility(child.id)).toBe("internal");
    expect(await readTaskVisibility(lateSibling.id)).toBe("internal");
  });
});
