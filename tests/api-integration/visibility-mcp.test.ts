import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  registerTools,
  type ToolClient,
} from "../../packages/mcp/src/tools/register";
import { resetTestDatabase } from "./helpers/database";
import {
  createVisibilityWorkspace,
  type Requester,
} from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";

beforeEach(resetTestDatabase);

// MCP tools call the real HTTP API with a token; there is no separate
// filtering layer to maintain. This adapts the visibility fixture's session
// requester into the shape an MCP `ToolClient` expects (paths prefixed with
// `/api`), so the tools exercise the exact same controllers the leak matrix
// already covers for a plain HTTP caller.
function mcpClientFor(requester: Requester): ToolClient {
  return {
    async json<T>(path: string, init?: RequestInit): Promise<T> {
      const apiPath = path.startsWith("/api") ? path.slice(4) : path;
      const res = await requester(apiPath, {
        method: (init?.method as string) ?? "GET",
        body:
          init?.body === undefined
            ? undefined
            : JSON.parse(init.body as string),
      });
      const text = await res.text();
      const body = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const message =
          typeof body === "object" && body !== null && "message" in body
            ? String((body as { message: unknown }).message)
            : `HTTP ${res.status}`;
        throw new Error(message);
      }
      return body as T;
    },
  };
}

function registerToolsFor(requester: Requester) {
  const tools = new Map<
    string,
    (args: unknown) => Promise<{
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    }>
  >();
  registerTools(
    {
      registerTool: (name, _config, callback) => {
        tools.set(name, callback);
      },
    },
    { client: mcpClientFor(requester) },
  );
  return tools;
}

describe("visibility: MCP tools", () => {
  it("list_tasks as client hides internal tasks", async () => {
    const ctx = await createVisibilityWorkspace();
    const tools = registerToolsFor(ctx.asClient);

    const result = await tools.get("list_tasks")?.({
      projectId: ctx.project.id,
    });

    expect(result?.isError).toBe(false);
    const text = result?.content[0]?.text ?? "";
    expect(text).toContain(ctx.sharedTask.title);
    expectNoInternal(text, ctx);

    const staffTools = registerToolsFor(ctx.asStaff);
    const staffResult = await staffTools.get("list_tasks")?.({
      projectId: ctx.project.id,
    });
    const staffText = staffResult?.content[0]?.text ?? "";
    expect(ctx.markers.some((marker) => staffText.includes(marker))).toBe(true);
  });

  it("list_task_comments as client hides internal comments", async () => {
    const ctx = await createVisibilityWorkspace();
    const tools = registerToolsFor(ctx.asClient);

    const result = await tools.get("list_task_comments")?.({
      taskId: ctx.sharedTask.id,
    });

    expect(result?.isError).toBe(false);
    const text = result?.content[0]?.text ?? "";
    expect(text).toContain(ctx.sharedComment.content);
    expectNoInternal(text, ctx);

    const staffTools = registerToolsFor(ctx.asStaff);
    const staffResult = await staffTools.get("list_task_comments")?.({
      taskId: ctx.sharedTask.id,
    });
    const staffText = staffResult?.content[0]?.text ?? "";
    expect(staffText.includes(ctx.internalComment.content as string)).toBe(
      true,
    );
  });

  it("create_task forwards visibility end-to-end", async () => {
    const ctx = await createVisibilityWorkspace();
    const staffTools = registerToolsFor(ctx.asStaff);
    const marker = `MCP-CREATED-${randomUUID()}`;

    const result = await staffTools.get("create_task")?.({
      projectId: ctx.project.id,
      title: marker,
      description: "",
      priority: "medium",
      status: ctx.sharedTask.status,
      visibility: "internal",
    });

    expect(result?.isError).toBe(false);
    const body = JSON.parse(result?.content[0]?.text ?? "{}");
    expect(body.visibility).toBe("internal");

    const clientTools = registerToolsFor(ctx.asClient);
    const listResult = await clientTools.get("list_tasks")?.({
      projectId: ctx.project.id,
    });
    const listText = listResult?.content[0]?.text ?? "";
    expect(listText).not.toContain(marker);

    const staffListResult = await staffTools.get("list_tasks")?.({
      projectId: ctx.project.id,
    });
    const staffListText = staffListResult?.content[0]?.text ?? "";
    expect(staffListText).toContain(marker);
  });

  it("set_task_visibility as staff flips a task to internal, client then gets 404", async () => {
    const ctx = await createVisibilityWorkspace();
    const staffTools = registerToolsFor(ctx.asStaff);

    const result = await staffTools.get("set_task_visibility")?.({
      taskId: ctx.sharedTask.id,
      visibility: "internal",
    });
    expect(result?.isError).toBe(false);

    const clientTools = registerToolsFor(ctx.asClient);
    const getResult = await clientTools.get("get_task")?.({
      taskId: ctx.sharedTask.id,
    });
    expect(getResult?.isError).toBe(true);
  });
});
