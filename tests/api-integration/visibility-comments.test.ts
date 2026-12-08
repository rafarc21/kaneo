import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import { createVisibilityWorkspace } from "./helpers/visibility/create-visibility-workspace";

beforeEach(resetTestDatabase);

async function readComment(id: string) {
  return db.query.activityTable.findFirst({
    where: eq(schema.activityTable.id, id),
  });
}

describe("visibility: comments", () => {
  it("staff comment defaults internal", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: "Staff default comment" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; visibility: string };
    expect(body.visibility).toBe("internal");
    expect((await readComment(body.id))?.visibility).toBe("internal");
  });

  it("staff posts shared comment", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: "Staff shared comment", visibility: "shared" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; visibility: string };
    expect(body.visibility).toBe("shared");
    expect((await readComment(body.id))?.visibility).toBe("shared");
  });

  it("client comment always shared", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asClient(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: "Client comment", visibility: "internal" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; visibility: string };
    expect(body.visibility).toBe("shared");
    expect((await readComment(body.id))?.visibility).toBe("shared");
  });

  it("client cannot set comment visibility", async () => {
    const ctx = await createVisibilityWorkspace();
    const created = await ctx.asClient(`/comment/${ctx.sharedTask.id}`, {
      method: "POST",
      body: { content: "Client's own comment" },
    });
    const { id } = (await created.json()) as { id: string };

    const res = await ctx.asClient(`/comment/${id}`, {
      method: "PUT",
      body: { content: "Edited by client", visibility: "internal" },
    });

    expect(res.status).toBe(403);
    expect((await readComment(id))?.content).toBe("Client's own comment");
    expect((await readComment(id))?.visibility).toBe("shared");
  });

  it("author flips own comment visibility", async () => {
    const ctx = await createVisibilityWorkspace();

    const res = await ctx.asStaff(`/comment/${ctx.internalComment.id}`, {
      method: "PUT",
      body: { content: "Now shared", visibility: "shared" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { visibility: string };
    expect(body.visibility).toBe("shared");
    expect((await readComment(ctx.internalComment.id))?.visibility).toBe(
      "shared",
    );
  });

  it("staff flips visibility on an authorless imported comment", async () => {
    const ctx = await createVisibilityWorkspace();
    const [imported] = await db
      .insert(schema.activityTable)
      .values({
        taskId: ctx.sharedTask.id,
        type: "comment",
        userId: null,
        content: "Imported from GitHub",
        visibility: "internal",
      })
      .returning();
    if (!imported) throw new Error("Failed to seed imported comment fixture");

    const res = await ctx.asStaff(`/comment/${imported.id}`, {
      method: "PUT",
      body: { content: "Imported from GitHub", visibility: "shared" },
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { visibility: string };
    expect(body.visibility).toBe("shared");
    expect((await readComment(imported.id))?.visibility).toBe("shared");
  });

  // Round-4 security review (issue #12), finding 1: the authorless-flip
  // override widened the WHERE clause used for both the authorization check
  // AND the UPDATE's SET, so a non-author who merely included `visibility`
  // in the body could also overwrite the stored CONTENT of someone else's
  // authorless comment. Content may only ever be changed by the real,
  // matching author -- an authorless comment's content came from an
  // external system verbatim and can never be edited by anyone else, flip
  // or no flip.
  it("staff flipping an authorless comment's visibility cannot also rewrite its content", async () => {
    const ctx = await createVisibilityWorkspace();
    const [imported] = await db
      .insert(schema.activityTable)
      .values({
        taskId: ctx.sharedTask.id,
        type: "comment",
        userId: null,
        content: "Imported from GitHub",
        visibility: "internal",
      })
      .returning();
    if (!imported) throw new Error("Failed to seed imported comment fixture");

    const res = await ctx.asStaff(`/comment/${imported.id}`, {
      method: "PUT",
      body: {
        content: "Rewritten by a non-author",
        visibility: "shared",
      },
    });

    expect(res.status).toBe(200);
    const stored = await readComment(imported.id);
    expect(stored?.visibility).toBe("shared");
    expect(stored?.content).toBe("Imported from GitHub");
  });

  it("staff without task:read_internal cannot flip an authorless comment", async () => {
    const ctx = await createVisibilityWorkspace();
    const [imported] = await db
      .insert(schema.activityTable)
      .values({
        taskId: ctx.sharedTask.id,
        type: "comment",
        userId: null,
        content: "Imported from GitHub",
        visibility: "internal",
      })
      .returning();
    if (!imported) throw new Error("Failed to seed imported comment fixture");

    // Role grants task:update and comment:read_internal (enough to pass the
    // visibility-change gate itself) but withholds task:read_internal, the
    // permission the authorless override specifically requires.
    const limitedStaff = await db
      .insert(schema.userTable)
      .values({
        id: `user-${randomUUID()}`,
        email: `limited-${randomUUID()}@example.com`,
        emailVerified: true,
        name: "Limited Staff",
      })
      .returning()
      .then(([row]) => row);
    if (!limitedStaff) throw new Error("Failed to seed limited staff fixture");

    await db.insert(schema.workspaceUserTable).values({
      workspaceId: ctx.workspace.id,
      userId: limitedStaff.id,
      role: "limited-staff",
      joinedAt: new Date(),
    });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: ctx.workspace.id,
      role: "limited-staff",
      permission: JSON.stringify({
        task: ["read", "update"],
        comment: ["create", "read_internal"],
      }),
    });

    const { app } = createApp();
    mockAuthenticatedSession(limitedStaff);
    const res = await app.request(`/api/comment/${imported.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "Imported from GitHub",
        visibility: "shared",
      }),
    });

    expect(res.status).not.toBe(200);
    expect((await readComment(imported.id))?.visibility).toBe("internal");
  });

  it("staff cannot flip visibility on another staff member's own comment", async () => {
    const ctx = await createVisibilityWorkspace();

    // A second full-permission staff member (same "member" role as
    // ctx.staff), distinct from the comment's actual author.
    const otherStaff = await db
      .insert(schema.userTable)
      .values({
        id: `user-${randomUUID()}`,
        email: `other-staff-${randomUUID()}@example.com`,
        emailVerified: true,
        name: "Other Staff",
      })
      .returning()
      .then(([row]) => row);
    if (!otherStaff) throw new Error("Failed to seed other-staff fixture");
    await db.insert(schema.workspaceUserTable).values({
      workspaceId: ctx.workspace.id,
      userId: otherStaff.id,
      role: "member",
      joinedAt: new Date(),
    });

    const { app } = createApp();
    mockAuthenticatedSession(otherStaff);
    const res = await app.request(`/api/comment/${ctx.internalComment.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: ctx.internalComment.content ?? "",
        visibility: "shared",
      }),
    });

    expect(res.status).not.toBe(200);
    expect((await readComment(ctx.internalComment.id))?.visibility).toBe(
      "internal",
    );
  });

  it("comment list and activity feed hide internal comments", async () => {
    const ctx = await createVisibilityWorkspace();

    for (const path of [
      `/comment/${ctx.sharedTask.id}`,
      `/activity/${ctx.sharedTask.id}`,
    ]) {
      const clientRes = await ctx.asClient(path);
      expect(clientRes.status).toBe(200);
      const clientBody = await clientRes.text();
      expect(clientBody).toContain(ctx.sharedComment.content);
      expect(clientBody).not.toContain(ctx.internalComment.content as string);

      const staffRes = await ctx.asStaff(path);
      expect(staffRes.status).toBe(200);
      const staffBody = await staffRes.text();
      expect(staffBody).toContain(ctx.sharedComment.content);
      expect(staffBody).toContain(ctx.internalComment.content as string);
    }
  });

  it("workspace activity feed returns full page of visible rows", async () => {
    const ctx = await createVisibilityWorkspace();

    const sharedMarkers: string[] = [];
    const internalMarkers: string[] = [];
    const recent = new Date();
    const older = new Date(Date.now() - 60 * 60 * 1000);

    // Internal rows are the most recent, shared rows are older. A filter
    // applied after an unfiltered top-N fetch would return an empty (or
    // short) page for the client here, since the newest rows are all
    // internal; a filter applied in the SQL WHERE clause before LIMIT
    // returns every shared row regardless of recency.
    for (let i = 0; i < 25; i++) {
      const marker = `WORKSPACE-INTERNAL-${randomUUID()}`;
      internalMarkers.push(marker);
      await db.insert(schema.activityTable).values({
        taskId: ctx.sharedTask.id,
        type: "comment",
        userId: ctx.staff.id,
        content: marker,
        visibility: "internal",
        createdAt: recent,
      });
    }
    for (let i = 0; i < 5; i++) {
      const marker = `WORKSPACE-SHARED-${randomUUID()}`;
      sharedMarkers.push(marker);
      await db.insert(schema.activityTable).values({
        taskId: ctx.sharedTask.id,
        type: "comment",
        userId: ctx.staff.id,
        content: marker,
        visibility: "shared",
        createdAt: older,
      });
    }

    const res = await ctx.asClient(`/activity/workspace/${ctx.workspace.id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ excerpt: string | null }>;

    // ctx's fixture already seeds one shared + one internal comment on the
    // same task, so the client's visible total is the fixture's shared
    // comment plus the five seeded here.
    expect(body.length).toBe(6);
    for (const marker of internalMarkers) {
      expect(body.some((row) => row.excerpt?.includes(marker))).toBe(false);
    }
    for (const marker of sharedMarkers) {
      expect(body.some((row) => row.excerpt?.includes(marker))).toBe(true);
    }
  });
});
