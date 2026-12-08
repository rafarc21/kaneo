import { randomBytes, randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import db, { schema } from "../../../../apps/api/src/database";
import type { VisibilityWorkspace } from "./create-visibility-workspace";

// One row per read surface the leak matrix exercises. `setup` lets a path
// seed extra state (e.g. an internal custom field value) before the request
// fires. `clientStatus` overrides the expected status for the client
// request when it isn't a plain 200 (e.g. a route the client role can't
// reach at all). `staffControl` opts the path into also asserting staff
// *can* see the internal marker, as a sanity check that the fixture itself
// is wired correctly.
export type ReadPath = {
  name: string;
  path: (ctx: VisibilityWorkspace) => string;
  clientStatus?: number;
  staffControl?: boolean;
  setup?: (ctx: VisibilityWorkspace) => Promise<void>;
};

// The ICS feed needs a date to render a task at all. Gives the shared and
// internal fixture tasks a due date, then inserts a calendar_feed row for
// the project and stores its token on `ctx.feedToken` for the path builder.
export async function insertFeed(ctx: VisibilityWorkspace): Promise<void> {
  await db
    .update(schema.taskTable)
    .set({ dueDate: new Date() })
    .where(
      inArray(schema.taskTable.id, [ctx.sharedTask.id, ctx.internalTask.id]),
    );
  const [feed] = await db
    .insert(schema.calendarFeedTable)
    .values({
      projectId: ctx.project.id,
      labelIds: [],
      token: randomBytes(32).toString("hex"),
    })
    .returning();
  ctx.feedToken = feed?.token;
}

// Posts an internal comment mentioning the client on `sharedTask`, as staff,
// through the real API. Without this, the client would have zero
// notifications regardless of filtering, so the leak matrix's generic "no
// internal marker" check would pass vacuously; this gives it a notification
// row to actually filter.
export async function staffMentionsClientInternally(
  ctx: VisibilityWorkspace,
): Promise<void> {
  const res = await ctx.asStaff(`/comment/${ctx.sharedTask.id}`, {
    method: "POST",
    body: {
      content: `<kaneo-mention id="${ctx.client.id}">Client</kaneo-mention> internal note`,
      visibility: "internal",
    },
  });
  if (res.status !== 200) {
    throw new Error(`Failed to seed internal mention: ${res.status}`);
  }
}

// Inserts an asset attached directly to `internalTask` and stores its id on
// `ctx.internalAssetId` for the "assets" read path. Object storage isn't
// available in the integration test DB, so this only exercises the 404
// gate ahead of the storage read, never a successful download.
export async function insertInternalAsset(
  ctx: VisibilityWorkspace,
): Promise<void> {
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
  ctx.internalAssetId = asset?.id;
}

// Configures a gitea sync integration with the default (unrestricted) rules
// on the fixture project, so every task in it -- including the internal
// one -- is "eligible" for the "integration-sync preview rules" read path
// below without needing labels or an existing external link.
export async function addGenericSyncIntegration(
  ctx: VisibilityWorkspace,
): Promise<void> {
  await db.insert(schema.integrationTable).values({
    projectId: ctx.project.id,
    type: "gitea",
    isActive: true,
    config: JSON.stringify({
      baseUrl: "https://git.example",
      accessToken: "test-only",
      repositoryOwner: "team",
      repositoryName: "repo",
    }),
  });
}

// Starts empty on purpose: this task only builds the scaffold. Tasks 4-14
// push entries onto this array as each read surface gets visibility
// enforcement.
export const VISIBILITY_READ_PATHS: ReadPath[] = [
  {
    name: "task detail by id",
    path: (c) => `/task/${c.internalTask.id}`,
    clientStatus: 404,
    staffControl: true,
  },
  {
    name: "time entries",
    path: (c) => `/time-entry/task/${c.sharedTask.id}`,
    clientStatus: 403,
  },
  {
    name: "board/list/calendar",
    path: (c) => `/task/tasks/${c.project.id}`,
    staffControl: true,
  },
  {
    name: "relations + subtask counts (detail)",
    path: (c) => `/task/${c.sharedTask.id}?view=board`,
  },
  {
    name: "task detail by number",
    path: (c) => `/task/by-ticket-id/VIS-${c.internalTask.number}`,
    clientStatus: 404,
    staffControl: true,
  },
  {
    name: "exports",
    path: (c) => `/task/export/${c.project.id}`,
    staffControl: true,
  },
  {
    name: "relations",
    path: (c) => `/task-relation/project/${c.project.id}`,
  },
  {
    name: "project list counts",
    path: (c) => `/project?workspaceId=${c.workspace.id}`,
  },
  {
    name: "custom field values",
    path: (c) => `/custom-field/project/${c.project.id}/values`,
  },
  {
    name: "search",
    path: (c) => `/search?q=INTERNAL&workspaceId=${c.workspace.id}`,
    staffControl: true,
  },
  {
    // No auth middleware runs on this route at all (`security: []`), so the
    // client session carried by `asClient` is as good as anonymous here --
    // the response never varies by caller identity.
    name: "public project links",
    path: (c) => `/public-project/${c.project.id}`,
  },
  {
    // Same anonymous-by-construction route as above; the feed token is the
    // only credential this endpoint recognizes.
    name: "ICS feed",
    path: (c) => `/calendar-feed/${c.feedToken}/calendar.ics`,
    setup: insertFeed,
  },
  {
    name: "comments",
    path: (c) => `/comment/${c.sharedTask.id}`,
    staffControl: true,
  },
  {
    name: "activity",
    path: (c) => `/activity/${c.sharedTask.id}`,
    staffControl: true,
  },
  {
    name: "workspace activity",
    path: (c) => `/activity/workspace/${c.workspace.id}`,
    staffControl: true,
  },
  {
    name: "notifications (in-app)",
    path: () => "/notification",
    setup: staffMentionsClientInternally,
  },
  {
    name: "assets",
    path: (c) => `/asset/${c.internalAssetId}`,
    clientStatus: 404,
    setup: insertInternalAsset,
  },
  {
    // Only the GET route is covered here: the POST /preview route (same
    // controller, same scope query) requires `workspace:manage_settings`,
    // which the client role never holds, so it 403s before reaching the
    // query and can't carry this assertion.
    name: "integration-sync preview rules",
    path: (c) => `/integration-sync/project/${c.project.id}/gitea`,
    staffControl: true,
    setup: addGenericSyncIntegration,
  },
];
