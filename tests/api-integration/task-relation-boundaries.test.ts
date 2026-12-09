import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";
import { readErrorBody } from "./helpers/error-body";

const m = vi.hoisted(() => ({ publish: vi.fn(async () => undefined) }));
vi.mock("../../apps/api/src/events", async (original) => ({
  ...(await original<object>()),
  publishEvent: m.publish,
}));
beforeEach(async () => {
  await resetTestDatabase();
  vi.clearAllMocks();
});
async function context() {
  const member = await createWorkspaceMember();
  const { project } = await createProjectFixture({
    workspaceId: member.workspace.id,
  });
  const [task] = await db
    .insert(schema.taskTable)
    .values({ projectId: project.id, title: "Private title", number: 1 })
    .returning();
  return { ...member, task };
}
function request(path: string, method: string, body?: unknown) {
  return createApp().app.request(`/api/task-relation${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}
async function seedRelation(sourceTaskId: string, targetTaskId: string) {
  const [relation] = await db
    .insert(schema.taskRelationTable)
    .values({ sourceTaskId, targetTaskId, relationType: "blocks" })
    .returning();
  return relation;
}

describe("task relation tenant boundaries", () => {
  it("rejects a foreign target and a nonexistent target identically", async () => {
    const own = await context();
    const foreign = await context();
    mockAuthenticatedSession(own.user);
    for (const targetTaskId of [foreign.task.id, "missing-task"]) {
      const response = await request("", "POST", {
        sourceTaskId: own.task.id,
        targetTaskId,
        relationType: "blocks",
      });
      expect(response.status).toBe(404);
      expect(await readErrorBody(response)).toMatchObject({
        message: "Source or target task not found",
        code: "NOT_FOUND",
      });
    }
    expect(await db.query.taskRelationTable.findMany()).toHaveLength(0);
    expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "hides legacy cross-workspace relations from reads in either direction (reverse=%s)",
    async (reverse) => {
      const own = await context();
      const foreign = await context();
      await seedRelation(
        reverse ? foreign.task.id : own.task.id,
        reverse ? own.task.id : foreign.task.id,
      );
      for (const member of [own, foreign]) {
        mockAuthenticatedSession(member.user);
        const response = await request(`/${member.task.id}`, "GET");
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual([]);
      }
    },
  );

  it("rejects deletion of a legacy foreign-target row without mutation or event", async () => {
    const own = await context();
    const foreign = await context();
    const relation = await seedRelation(own.task.id, foreign.task.id);
    mockAuthenticatedSession(own.user);
    const response = await request(`/${relation.id}`, "DELETE");
    expect(response.status).toBe(404);
    expect(await readErrorBody(response)).toMatchObject({
      message: "Task relation not found",
      code: "NOT_FOUND",
    });
    expect(
      await db.query.taskRelationTable.findFirst({
        where: eq(schema.taskRelationTable.id, relation.id),
      }),
    ).toBeDefined();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("requires source-workspace access for deletion even when the target is owned", async () => {
    const own = await context();
    const foreign = await context();
    const relation = await seedRelation(foreign.task.id, own.task.id);
    mockAuthenticatedSession(own.user);
    const response = await request(`/${relation.id}`, "DELETE");
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("Task relation not found");
    expect(await db.query.taskRelationTable.findMany()).toHaveLength(1);
    expect(m.publish).not.toHaveBeenCalled();
  });

  it("keeps same-workspace cross-project relations fully usable", async () => {
    const own = await context();
    const { project } = await createProjectFixture({
      workspaceId: own.workspace.id,
    });
    const [target] = await db
      .insert(schema.taskTable)
      .values({ projectId: project.id, title: "Related", number: 1 })
      .returning();
    mockAuthenticatedSession(own.user);
    const created = await request("", "POST", {
      sourceTaskId: own.task.id,
      targetTaskId: target.id,
      relationType: "related",
    });
    expect(created.status).toBe(200);
    const relation = (await created.json()) as { id: string };
    for (const task of [own.task, target]) {
      const response = await request(`/${task.id}`, "GET");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject([
        {
          id: relation.id,
          sourceTask: { id: own.task.id },
          targetTask: { id: target.id },
        },
      ]);
    }
    expect((await request(`/${relation.id}`, "DELETE")).status).toBe(200);
    expect(await db.query.taskRelationTable.findMany()).toHaveLength(0);
    expect(m.publish).toHaveBeenCalledWith(
      "task-relation.deleted",
      expect.objectContaining({
        sourceTaskId: own.task.id,
        targetTaskId: target.id,
      }),
    );
  });
});

// Round-4 security review (issue #12), plausible finding: relation creation
// reads the parent's visibility to decide subtask inheritance. A plain
// (unlocked) read of that column could race a concurrent
// `PUT /task/visibility/:id` on the same source task: that flip could
// commit in between this transaction's read and its own commit, leaving
// this transaction acting on the stale pre-flip value.
//
// Verified here with a real Postgres transaction (not a timing heuristic):
// a concurrent holder locks the source task row, flips its visibility, and
// only commits once released. The relation-create transaction is started
// while that lock is held and genuinely blocks until the holder releases --
// proving the two transactions actually serialize around that row, not just
// that the API call happens to be slow. Once unblocked, it must act on the
// now-committed "internal" value rather than the "shared" value it would
// have captured before the flip; without the row lock added for this fix,
// the read happens too early and captures the stale value instead, so the
// final visibility assertions below are the ones that discriminate the fix.
describe("task relation creation re-reads source visibility under a row lock", () => {
  it("blocks on a concurrently locked source task and then sees its committed, not stale, visibility", async () => {
    const own = await context();
    // `context()`'s task defaults to the column default ("internal"); start
    // it "shared" so the holder's flip to "internal" below is a genuine
    // transition the relation-create transaction could read stale.
    await db
      .update(schema.taskTable)
      .set({ visibility: "shared" })
      .where(eq(schema.taskTable.id, own.task.id));
    const [target] = await db
      .insert(schema.taskTable)
      .values({
        projectId: own.task.projectId,
        title: "Target",
        number: 2,
        visibility: "shared",
      })
      .returning();
    mockAuthenticatedSession(own.user);

    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releaseLock!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    // Simulates a concurrent `PUT /task/visibility/:id` request: it locks
    // the same source task row the relation-create transaction must read,
    // flips its visibility, and only commits once released below.
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.taskTable.id })
        .from(schema.taskTable)
        .where(eq(schema.taskTable.id, own.task.id))
        .for("update", { of: schema.taskTable });
      markLocked();
      await released;
      await tx
        .update(schema.taskTable)
        .set({ visibility: "internal" })
        .where(eq(schema.taskTable.id, own.task.id));
    });

    await locked;

    const creating = request("", "POST", {
      sourceTaskId: own.task.id,
      targetTaskId: target.id,
      relationType: "subtask",
    });

    // While the holder keeps the lock, the relation-create transaction must
    // still be pending -- a real row-lock wait blocks indefinitely rather
    // than timing out, so there is no window to mistune here.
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

    // The discriminating assertion: if the relation-create transaction had
    // cached "shared" (the value before the flip) instead of re-reading
    // under the lock, the target would stay shared instead of inheriting
    // internal.
    const refreshedTarget = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, target.id),
    });
    expect(refreshedTarget?.visibility).toBe("internal");
    const refreshedSource = await db.query.taskTable.findFirst({
      where: eq(schema.taskTable.id, own.task.id),
    });
    expect(refreshedSource?.visibility).toBe("internal");
  });
});
