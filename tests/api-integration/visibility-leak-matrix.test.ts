import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";
import { VISIBILITY_READ_PATHS } from "./helpers/visibility/read-paths";

beforeEach(resetTestDatabase);

describe("visibility leak matrix", () => {
  it("fixture control: staff sees internal task on board", async () => {
    const ctx = await createVisibilityWorkspace();
    const res = await ctx.asStaff(`/task/tasks/${ctx.project.id}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(ctx.internalTask.title);
  });

  // The fixture's `internalTask`/`internalChild` are seeded with a raw
  // insert, which never publishes a `task.created` event, so no activity row
  // referencing them ever exists and the generic "workspace activity" read
  // path below never exercises task-visibility filtering (only comment
  // visibility). Create an internal task through the real API instead, so a
  // real activity row exists, and assert it is still hidden from the client.
  it("workspace activity hides the creation event of an internal task from client", async () => {
    const ctx = await createVisibilityWorkspace();
    const marker = `INTERNAL-ACTIVITY-TASK-${randomUUID()}`;

    const createRes = await ctx.asStaff(`/task/${ctx.project.id}`, {
      method: "POST",
      body: {
        title: marker,
        description: "",
        priority: "no-priority",
        status: "to-do",
        visibility: "internal",
      },
    });
    expect(createRes.status).toBe(200);

    const res = await ctx.asClient(`/activity/workspace/${ctx.workspace.id}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body.includes(marker), `leaked internal marker: ${marker}`).toBe(
      false,
    );

    const staffRes = await ctx.asStaff(
      `/activity/workspace/${ctx.workspace.id}`,
    );
    const staffBody = await staffRes.text();
    expect(staffBody.includes(marker)).toBe(true);
  });

  // Starts with zero cases: VISIBILITY_READ_PATHS is an empty scaffold that
  // Tasks 4-14 append entries to as each read surface gets visibility
  // enforcement. This `it.each` intentionally runs no assertions yet.
  it.each(VISIBILITY_READ_PATHS)(
    "$name hides internal items from client",
    async (readPath) => {
      const ctx = await createVisibilityWorkspace();
      await readPath.setup?.(ctx);
      const res = await ctx.asClient(readPath.path(ctx));
      expect(res.status).toBe(readPath.clientStatus ?? 200);
      const body = await res.text();
      expectNoInternal(body, ctx);
      if (readPath.staffControl) {
        const staffRes = await ctx.asStaff(readPath.path(ctx));
        const staffBody = await staffRes.text();
        expect(ctx.markers.some((marker) => staffBody.includes(marker))).toBe(
          true,
        );
      }
    },
  );
});
