import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { publishEvent } from "../../apps/api/src/events";
import { bridgeInternalEvent } from "../../apps/api/src/plugin-host/events/event-bridge";
import * as mapInternalEventModule from "../../apps/api/src/plugin-host/events/map-internal-event";
import { genericWebhookPlugin } from "../../apps/api/src/plugins/generic-webhook";
import { postToGenericWebhook } from "../../apps/api/src/plugins/generic-webhook/client";
import {
  initializeEventSubscriptions,
  registerPlugin,
} from "../../apps/api/src/plugins/registry";
import { canSyncTask } from "../../apps/api/src/plugins/sync/eligibility";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

// `postToGenericWebhook` is the only place a task/comment leaves the process
// for this integration; stubbing it (same convention as
// tests/api/plugins/generic-webhook/events.test.ts) lets us count outbound
// sends without a real network call.
vi.mock("../../apps/api/src/plugins/generic-webhook/client", () => ({
  postToGenericWebhook: vi.fn(),
}));

beforeAll(() => {
  registerPlugin(genericWebhookPlugin);
  initializeEventSubscriptions();
});

beforeEach(async () => {
  await resetTestDatabase();
  vi.mocked(postToGenericWebhook).mockClear();
});

async function addGenericWebhook(projectId: string) {
  await db.insert(schema.integrationTable).values({
    projectId,
    type: "generic-webhook",
    isActive: true,
    config: JSON.stringify({ webhookUrl: "https://example.com/hooks/kaneo" }),
  });
}

describe("visibility: outbound integrations", () => {
  it("generic webhook skips internal task events", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id);

    await publishEvent(
      "task.created",
      {
        taskId: ctx.internalTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        title: ctx.internalTask.title,
        description: null,
        priority: null,
        status: ctx.internalTask.status,
        number: ctx.internalTask.number,
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).not.toHaveBeenCalled();

    await publishEvent(
      "task.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        title: ctx.sharedTask.title,
        description: null,
        priority: null,
        status: ctx.sharedTask.status,
        number: ctx.sharedTask.number,
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
  });

  it("generic webhook skips internal comments", async () => {
    const ctx = await createVisibilityWorkspace();
    await addGenericWebhook(ctx.project.id);

    await publishEvent(
      "comment.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        comment: "Internal note",
        visibility: "internal",
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).not.toHaveBeenCalled();

    await publishEvent(
      "comment.created",
      {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        comment: "Shared note",
        visibility: "shared",
      },
      { waitForHandlers: true },
    );
    expect(postToGenericWebhook).toHaveBeenCalledTimes(1);
  });

  it("repo sync treats internal task as not syncable", async () => {
    const ctx = await createVisibilityWorkspace();
    const [integration] = await db
      .insert(schema.integrationTable)
      .values({
        projectId: ctx.project.id,
        type: "gitea",
        isActive: true,
        config: JSON.stringify({
          baseUrl: "https://git.example",
          accessToken: "test-only",
          repositoryOwner: "team",
          repositoryName: "repo",
        }),
      })
      .returning();

    expect(await canSyncTask(ctx.internalTask.id, integration!.id)).toBe(false);
    expect(await canSyncTask(ctx.sharedTask.id, integration!.id)).toBe(true);
  });

  it("plugin-host bridge drops internal events before mapping", async () => {
    const ctx = await createVisibilityWorkspace();
    const mapSpy = vi.spyOn(mapInternalEventModule, "mapInternalEvent");

    try {
      await bridgeInternalEvent("task.created", {
        taskId: ctx.internalTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        workspaceId: ctx.workspace.id,
        title: ctx.internalTask.title,
        status: ctx.internalTask.status,
        number: ctx.internalTask.number,
      });
      expect(mapSpy).not.toHaveBeenCalled();

      await bridgeInternalEvent("task.created", {
        taskId: ctx.sharedTask.id,
        projectId: ctx.project.id,
        userId: ctx.staff.id,
        workspaceId: ctx.workspace.id,
        title: ctx.sharedTask.title,
        status: ctx.sharedTask.status,
        number: ctx.sharedTask.number,
      });
      expect(mapSpy).toHaveBeenCalled();
    } finally {
      mapSpy.mockRestore();
    }
  });
});
