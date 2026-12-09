import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAnonymousSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

// The asset route streams from object storage after authorizing, and no
// real object store is available in the integration test DB -- an
// unmocked download would 404 for every asset regardless of visibility,
// masking whether the visibility gate itself fired. Mocking a successful
// read makes a 404 here mean the visibility check, not a missing object.
vi.mock("../../apps/api/src/storage/s3", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPrivateObject: vi.fn(async () => ({
    body: new Uint8Array([1, 2, 3]),
    contentType: "image/png",
    contentLength: 3,
  })),
}));

beforeEach(resetTestDatabase);

describe("visibility: assets", () => {
  it("client gets 404 for asset of internal task", async () => {
    const ctx = await createVisibilityWorkspace();
    const [asset] = await db
      .insert(schema.assetTable)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: ctx.project.id,
        taskId: ctx.internalTask.id,
        objectKey: randomUUID(),
        filename: "internal.png",
        mimeType: "image/png",
        size: 3,
        surface: "description",
        createdBy: ctx.staff.id,
      })
      .returning();

    const res = await ctx.asClient(`/asset/${asset?.id}`);
    expect(res.status).toBe(404);
  });

  it("client gets 404 for asset in internal comment", async () => {
    const ctx = await createVisibilityWorkspace();
    const [asset] = await db
      .insert(schema.assetTable)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: ctx.project.id,
        taskId: ctx.sharedTask.id,
        activityId: ctx.internalComment.id,
        objectKey: randomUUID(),
        filename: "comment.png",
        mimeType: "image/png",
        size: 3,
        surface: "comment",
        createdBy: ctx.staff.id,
      })
      .returning();

    const res = await ctx.asClient(`/asset/${asset?.id}`);
    expect(res.status).toBe(404);
  });

  it("staff gets 200 for internal task asset on public project", async () => {
    const ctx = await createVisibilityWorkspace();
    const [asset] = await db
      .insert(schema.assetTable)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: ctx.project.id,
        taskId: ctx.internalTask.id,
        objectKey: randomUUID(),
        filename: "internal.png",
        mimeType: "image/png",
        size: 3,
        surface: "description",
        createdBy: ctx.staff.id,
      })
      .returning();

    const res = await ctx.asStaff(`/asset/${asset?.id}`);
    expect(res.status).toBe(200);
  });

  it("anonymous gets 404 for internal task asset on public project", async () => {
    const ctx = await createVisibilityWorkspace();
    const [asset] = await db
      .insert(schema.assetTable)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: ctx.project.id,
        taskId: ctx.internalTask.id,
        objectKey: randomUUID(),
        filename: "internal.png",
        mimeType: "image/png",
        size: 3,
        surface: "description",
        createdBy: ctx.staff.id,
      })
      .returning();

    const { app } = createApp();
    mockAnonymousSession();
    const res = await app.request(`/api/asset/${asset?.id}`);
    expect(res.status).toBe(404);
  });

  it("comment create links referenced assets to the comment", async () => {
    const ctx = await createVisibilityWorkspace();
    const [asset] = await db
      .insert(schema.assetTable)
      .values({
        workspaceId: ctx.workspace.id,
        projectId: ctx.project.id,
        taskId: ctx.sharedTask.id,
        objectKey: randomUUID(),
        filename: "draft-comment.png",
        mimeType: "image/png",
        size: 3,
        surface: "comment",
        createdBy: ctx.staff.id,
      })
      .returning();
    if (!asset) throw new Error("Failed to seed asset fixture");

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: `See /api/asset/${asset.id} for context` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string };

    const [updated] = await db
      .select({ activityId: schema.assetTable.activityId })
      .from(schema.assetTable)
      .where(eq(schema.assetTable.id, asset.id));
    expect(updated?.activityId).toBe(body.id);
  });
});
