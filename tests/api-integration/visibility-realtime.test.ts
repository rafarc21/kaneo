import { once } from "node:events";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { serve } from "../../apps/api/node_modules/@hono/node-server";
import type { NodeWebSocket } from "../../apps/api/node_modules/@hono/node-ws";
import { auth } from "../../apps/api/src/auth";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import {
  initializeWebSocketAdapter,
  shutdownWebSocketAdapter,
} from "../../apps/api/src/ws";
import { resetTestDatabase } from "./helpers/database";
import { createProjectFixture } from "./helpers/fixtures";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

// Real sockets, same harness as websocket-security.test.ts: a bundled
// Hono/node-ws server with the actual `ws` client the API's own dependency
// ships, so the handshake, auth and delivery path under test is the real one.
type Socket = NodeWebSocket["wss"]["clients"] extends Set<infer S> ? S : never;
const apiRequire = createRequire(
  new URL("../../apps/api/package.json", import.meta.url),
);
const nodeWsRequire = createRequire(apiRequire.resolve("@hono/node-ws"));
const WebSocket: new (
  url: string,
  options: { headers: Record<string, string> },
) => Socket = nodeWsRequire("ws").WebSocket;

let server: ReturnType<typeof serve>;
let baseUrl: string;
const sockets: Socket[] = [];

async function connect(path: string, headers: Record<string, string>) {
  const socket = new WebSocket(`${baseUrl}/api/ws/${path}`, { headers });
  sockets.push(socket);
  socket.on("error", () => {});
  const status = await new Promise<number>((resolve) => {
    socket.once("open", () => resolve(101));
    socket.once(
      "unexpected-response",
      (_request: unknown, response: IncomingMessage) => {
        response.resume();
        resolve(response.statusCode ?? 0);
        socket.terminate();
      },
    );
  });
  return { socket, status };
}

beforeEach(resetTestDatabase);

afterEach(async () => {
  await shutdownWebSocketAdapter();
  for (const socket of sockets.splice(0)) socket.terminate();
  if (server)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
});

async function setUpRealtimeWorkspace() {
  const ctx = await createVisibilityWorkspace();

  const staffMock = vi.spyOn(auth.api, "getSession");
  staffMock.mockResolvedValue({
    session: {
      id: `session-${ctx.staff.id}`,
      token: `token-${ctx.staff.id}`,
      userId: ctx.staff.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
    },
    user: ctx.staff,
  });
  const staffSession = await auth.api.getSession({ headers: new Headers() });
  staffMock.mockResolvedValue({
    session: {
      id: `session-${ctx.client.id}`,
      token: `token-${ctx.client.id}`,
      userId: ctx.client.id,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
    },
    user: ctx.client,
  });
  const clientSession = await auth.api.getSession({ headers: new Headers() });
  staffMock.mockImplementation(async ({ headers }) => {
    const h = new Headers(headers);
    if (h.get("cookie") === "test-session=staff") return staffSession;
    if (h.get("cookie") === "test-session=client") return clientSession;
    return null;
  });

  const created = createApp();
  server = serve({ fetch: created.app.fetch, hostname: "127.0.0.1", port: 0 });
  created.injectWebSocket(server);
  if (!server.listening) await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  baseUrl = `ws://127.0.0.1:${address.port}`;

  await initializeWebSocketAdapter();

  const staffHeaders = {
    cookie: "test-session=staff",
    origin: "http://localhost:5173",
  };
  const clientHeaders = {
    cookie: "test-session=client",
    origin: "http://localhost:5173",
  };

  return { ctx, staffHeaders, clientHeaders };
}

describe("visibility: realtime project broadcasts", () => {
  it("internal task events skip client sockets", async () => {
    const { ctx, staffHeaders, clientHeaders } = await setUpRealtimeWorkspace();

    // A distinct windowId keeps staff's own observing socket from being
    // excluded as "the initiating window" of its own PATCH below.
    const staff = await connect(
      `${ctx.project.id}?windowId=observer`,
      staffHeaders,
    );
    const client = await connect(ctx.project.id, clientHeaders);
    expect(staff.status).toBe(101);
    expect(client.status).toBe(101);

    const leaked = vi.fn();
    client.socket.on("message", leaked);

    const res = await ctx.asStaff(`/task/${ctx.internalTask.id}`, {
      method: "PATCH",
      body: { title: "Updated internal title" },
    });
    expect(res.status).toBe(200);

    const staffMessage = once(staff.socket, "message");
    const parsed = JSON.parse((await staffMessage)[0].toString());
    expect(parsed.taskId).toBe(ctx.internalTask.id);
    expect(parsed.taskVisibility).toBe("internal");
    expect(leaked).not.toHaveBeenCalled();
  });

  it("flip to internal sends TASK_DELETED to non-readers", async () => {
    const { ctx, clientHeaders } = await setUpRealtimeWorkspace();

    const client = await connect(ctx.project.id, clientHeaders);
    expect(client.status).toBe(101);

    const flip = await ctx.asStaff(`/task/visibility/${ctx.sharedTask.id}`, {
      method: "PUT",
      body: { visibility: "internal" },
    });
    expect(flip.status).toBe(200);

    const message = once(client.socket, "message");
    expect(JSON.parse((await message)[0].toString())).toEqual({
      type: "TASK_DELETED",
      projectId: ctx.project.id,
      taskId: ctx.sharedTask.id,
    });
    // The socket stays open; only the message content was filtered.
    expect(client.socket.readyState).toBe(1);
  });

  it("parent cascade to internal sends TASK_DELETED for subtask descendants too", async () => {
    const { ctx, clientHeaders } = await setUpRealtimeWorkspace();

    const [column] = await db
      .select({ id: schema.columnTable.id })
      .from(schema.columnTable)
      .where(
        and(
          eq(schema.columnTable.projectId, ctx.project.id),
          eq(schema.columnTable.slug, "to-do"),
        ),
      )
      .limit(1);
    const [child] = await db
      .insert(schema.taskTable)
      .values({
        projectId: ctx.project.id,
        title: "Cascade child",
        status: "to-do",
        columnId: column?.id,
        number: 4,
        visibility: "shared",
      })
      .returning();
    await db.insert(schema.taskRelationTable).values({
      sourceTaskId: ctx.sharedTask.id,
      targetTaskId: child.id,
      relationType: "subtask",
    });

    const client = await connect(ctx.project.id, clientHeaders);
    expect(client.status).toBe(101);

    // A single `once` per message would race two "message" listeners against
    // one emit and both resolve off the same first frame, so collect with a
    // persistent listener instead.
    const messages: { type: string; projectId: string; taskId: string }[] = [];
    const collected = new Promise<void>((resolve) => {
      client.socket.on("message", (data: Buffer) => {
        messages.push(JSON.parse(data.toString()));
        if (messages.length === 2) resolve();
      });
    });

    const flip = await ctx.asStaff(`/task/visibility/${ctx.sharedTask.id}`, {
      method: "PUT",
      body: { visibility: "internal" },
    });
    expect(flip.status).toBe(200);

    await collected;
    const taskIds = messages.map((m) => m.taskId).sort();
    expect(taskIds).toEqual([child.id, ctx.sharedTask.id].sort());
    for (const message of messages) {
      expect(message.type).toBe("TASK_DELETED");
      expect(message.projectId).toBe(ctx.project.id);
    }
  });

  it("internal comment updates skip client sockets", async () => {
    const { ctx, staffHeaders, clientHeaders } = await setUpRealtimeWorkspace();

    // A distinct windowId keeps staff's own observing socket from being
    // excluded as "the initiating window" of its own comment post below.
    const staff = await connect(
      `${ctx.project.id}?windowId=observer`,
      staffHeaders,
    );
    const client = await connect(ctx.project.id, clientHeaders);
    expect(staff.status).toBe(101);
    expect(client.status).toBe(101);

    const leaked = vi.fn();
    client.socket.on("message", leaked);

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: "Internal note", visibility: "internal" },
    });
    expect(res.status).toBe(200);

    const staffMessage = once(staff.socket, "message");
    const parsed = JSON.parse((await staffMessage)[0].toString());
    expect(parsed.type).toBe("COMMENT_UPDATED");
    expect(parsed.commentVisibility).toBe("internal");
    expect(leaked).not.toHaveBeenCalled();
  });

  it("TASK_MOVED carries the task's visibility so client sockets don't leak internal moves", async () => {
    const { ctx, staffHeaders, clientHeaders } = await setUpRealtimeWorkspace();
    // moveTask requires a different destination project in the same
    // workspace; the client's socket stays on `ctx.project`, so the
    // fromProjectId broadcast there is what must stay filtered.
    const { project: destinationProject } = await createProjectFixture({
      workspaceId: ctx.workspace.id,
    });

    // A distinct windowId keeps staff's own observing socket from being
    // excluded as "the initiating window" of its own move below.
    const staff = await connect(
      `${ctx.project.id}?windowId=observer`,
      staffHeaders,
    );
    const client = await connect(ctx.project.id, clientHeaders);
    expect(staff.status).toBe(101);
    expect(client.status).toBe(101);

    const leaked = vi.fn();
    client.socket.on("message", leaked);

    const res = await ctx.asStaff(`/task/move/${ctx.internalTask.id}`, {
      method: "PUT",
      body: {
        destinationProjectId: destinationProject.id,
      },
    });
    expect(res.status).toBe(200);

    const staffMessage = once(staff.socket, "message");
    const parsed = JSON.parse((await staffMessage)[0].toString());
    expect(parsed.type).toBe("TASK_MOVED");
    expect(parsed.taskId).toBe(ctx.internalTask.id);
    expect(parsed.taskVisibility).toBe("internal");
    expect(leaked).not.toHaveBeenCalled();
  });

  // Round-4 security review (issue #12), finding 3: the broadcast's
  // `taskVisibility` was resolved from the source task only, so a relation
  // whose *target* was internal (and source shared) carried the internal
  // target's id to every socket on the source's board unfiltered -- a
  // non-reader could learn an internal task exists and what it relates to.
  it("TASK_RELATION_UPDATED carries the target's visibility so client sockets don't leak an internal target", async () => {
    const { ctx, staffHeaders, clientHeaders } = await setUpRealtimeWorkspace();

    // A distinct windowId keeps staff's own observing socket from being
    // excluded as "the initiating window" of its own relation create below.
    const staff = await connect(
      `${ctx.project.id}?windowId=observer`,
      staffHeaders,
    );
    const client = await connect(ctx.project.id, clientHeaders);
    expect(staff.status).toBe(101);
    expect(client.status).toBe(101);

    const leaked = vi.fn();
    client.socket.on("message", leaked);

    const res = await ctx.asStaff("/task-relation", {
      method: "POST",
      body: {
        sourceTaskId: ctx.sharedTask.id,
        targetTaskId: ctx.internalTask.id,
        relationType: "related",
      },
    });
    expect(res.status).toBe(200);

    const staffMessage = once(staff.socket, "message");
    const parsed = JSON.parse((await staffMessage)[0].toString());
    expect(parsed.type).toBe("TASK_RELATION_UPDATED");
    expect(parsed.targetTaskId).toBe(ctx.internalTask.id);
    expect(parsed.taskVisibility).toBe("internal");
    expect(leaked).not.toHaveBeenCalled();
  });

  it("reorder payload strips internal ids for client", async () => {
    const { ctx, staffHeaders, clientHeaders } = await setUpRealtimeWorkspace();

    const staff = await connect(ctx.project.id, staffHeaders);
    const client = await connect(ctx.project.id, clientHeaders);
    expect(staff.status).toBe(101);
    expect(client.status).toBe(101);

    const res = await ctx.asStaff("/task/reorder", {
      method: "POST",
      body: {
        projectId: ctx.project.id,
        tasks: [
          { id: ctx.internalTask.id, position: 0 },
          { id: ctx.sharedTask.id, position: 1 },
        ],
      },
    });
    expect(res.status).toBe(200);

    const [staffMessage, clientMessage] = await Promise.all([
      once(staff.socket, "message"),
      once(client.socket, "message"),
    ]);
    const staffParsed = JSON.parse(staffMessage[0].toString());
    const clientParsed = JSON.parse(clientMessage[0].toString());
    expect(
      staffParsed.tasks.map((task: { id: string }) => task.id).sort(),
    ).toEqual([ctx.internalTask.id, ctx.sharedTask.id].sort());
    expect(clientParsed.tasks.map((task: { id: string }) => task.id)).toEqual([
      ctx.sharedTask.id,
    ]);
  });
});
