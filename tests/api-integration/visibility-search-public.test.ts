import { randomBytes, randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";
import { expectNoInternal } from "./helpers/visibility/expect-no-internal";

beforeEach(resetTestDatabase);

describe("visibility: search, public links, ICS feed", () => {
  it("search hides internal tasks and comments from a client, finds them for staff", async () => {
    const ctx = await createVisibilityWorkspace();
    const query = `/search?q=INTERNAL&workspaceId=${ctx.workspace.id}`;

    const clientRes = await ctx.asClient(query);
    expect(clientRes.status).toBe(200);
    expectNoInternal(await clientRes.text(), ctx);

    const staffRes = await ctx.asStaff(query);
    expect(staffRes.status).toBe(200);
    const staffBody = await staffRes.text();
    expect(staffBody).toContain(ctx.internalTask.title);
    expect(staffBody).toContain(ctx.internalComment.content);
  });

  // The fixture's `internalTask` is seeded with a raw insert, which never
  // publishes a `task.created` event, so no activity row referencing it
  // ever exists and the activities branch below never exercises
  // task-visibility filtering on a non-comment event (only comment
  // visibility, via `activityTable.visibility`, which is NULL for every
  // non-comment row and always passes). Create an internal task through
  // the real API instead, so a real `created` activity row exists, and
  // assert it is still hidden from the client's activity search.
  it("search activities branch hides the creation event of an internal task from client", async () => {
    const ctx = await createVisibilityWorkspace();
    const marker = `INTERNAL-ACTIVITY-SEARCH-${randomUUID()}`;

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

    const query = `/search?q=${encodeURIComponent(marker)}&type=activities&workspaceId=${ctx.workspace.id}`;

    // Check the `results` array specifically, not the raw response body:
    // `searchQuery` echoes the caller's own query string back verbatim, so a
    // raw-body substring check on a marker used as the search term itself
    // would always "pass" even on a vacuous, empty result set.
    const clientRes = await ctx.asClient(query);
    expect(clientRes.status).toBe(200);
    const clientResults = (await clientRes.json()).results;
    expect(
      clientResults.some((result: { title: string }) =>
        result.title.includes(marker),
      ),
      `leaked internal marker: ${marker}`,
    ).toBe(false);

    const staffRes = await ctx.asStaff(query);
    expect(staffRes.status).toBe(200);
    const staffResults = (await staffRes.json()).results;
    expect(
      staffResults.some((result: { title: string }) =>
        result.title.includes(marker),
      ),
    ).toBe(true);
  });

  it("public board and task description skip internal", async () => {
    const ctx = await createVisibilityWorkspace();

    const boardRes = await ctx.asClient(`/public-project/${ctx.project.id}`);
    expect(boardRes.status).toBe(200);
    expectNoInternal(await boardRes.text(), ctx);

    const descriptionRes = await ctx.asClient(
      `/public-project/${ctx.project.id}/task/${ctx.internalTask.id}/description`,
    );
    expect(descriptionRes.status).toBe(404);
  });

  it("ICS feed omits internal tasks", async () => {
    const ctx = await createVisibilityWorkspace();
    await db
      .update(schema.taskTable)
      .set({ dueDate: new Date() })
      .where(
        inArray(schema.taskTable.id, [ctx.sharedTask.id, ctx.internalTask.id]),
      );
    const token = randomBytes(32).toString("hex");
    await db.insert(schema.calendarFeedTable).values({
      projectId: ctx.project.id,
      labelIds: [],
      token,
    });

    const res = await ctx.asClient(`/calendar-feed/${token}/calendar.ics`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(ctx.sharedTask.title);
    expectNoInternal(body, ctx);
  });
});
