import { beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../apps/api/src/index";
import { mockAnonymousSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

beforeEach(resetTestDatabase);

async function fetchPublicRevision(projectId: string): Promise<string> {
  mockAnonymousSession();
  const { app } = createApp();
  const response = await app.request(`/api/public-project/${projectId}`);
  expect(response.status).toBe(200);
  const body = await response.json();
  return body.pagination.revision as string;
}

// The public board's `pagination.revision` must bump only when something a
// public viewer can actually see changes. Creating a task claims the next
// task number by incrementing the project row's own `lastTaskNumber`
// column -- for every visibility, including internal -- so a revision
// derived from the project row's `xmin` bumps even for a task the public
// board never shows, letting an anonymous poller detect hidden activity.
describe("visibility: public board revision", () => {
  it("does not change when an internal task is created or updated", async () => {
    const ctx = await createVisibilityWorkspace();
    const before = await fetchPublicRevision(ctx.project.id);

    const createRes = await ctx.asStaff(`/task/${ctx.project.id}`, {
      method: "POST",
      body: {
        title: "New internal task",
        description: "",
        priority: "medium",
        status: "to-do",
        visibility: "internal",
      },
    });
    expect(createRes.status).toBe(200);
    const afterCreate = await fetchPublicRevision(ctx.project.id);
    expect(afterCreate).toBe(before);

    const updateRes = await ctx.asStaff(`/task/${ctx.internalTask.id}`, {
      method: "PATCH",
      body: { title: "Renamed internal task" },
    });
    expect(updateRes.status).toBe(200);
    const afterUpdate = await fetchPublicRevision(ctx.project.id);
    expect(afterUpdate).toBe(before);
  });

  it("changes when a shared task is created or updated (control)", async () => {
    const ctx = await createVisibilityWorkspace();
    const before = await fetchPublicRevision(ctx.project.id);

    const createRes = await ctx.asStaff(`/task/${ctx.project.id}`, {
      method: "POST",
      body: {
        title: "New shared task",
        description: "",
        priority: "medium",
        status: "to-do",
        visibility: "shared",
      },
    });
    expect(createRes.status).toBe(200);
    const afterCreate = await fetchPublicRevision(ctx.project.id);
    expect(afterCreate).not.toBe(before);

    const updateRes = await ctx.asStaff(`/task/${ctx.sharedTask.id}`, {
      method: "PATCH",
      body: { title: "Renamed shared task" },
    });
    expect(updateRes.status).toBe(200);
    const afterUpdate = await fetchPublicRevision(ctx.project.id);
    expect(afterUpdate).not.toBe(afterCreate);
  });
});
