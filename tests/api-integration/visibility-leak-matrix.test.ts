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
