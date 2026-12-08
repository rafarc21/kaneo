import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { assertProjectAccess } from "../project-access/assert-project-access";
import type { Visibility } from "../visibility/visibility";
import { userVisibilityAccess } from "../visibility/user-visibility-access";
import {
  resolveAssetBearerOrCookie,
  tryResolveAssetBearerOrCookie,
} from "./authenticate-api-request";
import { validateWorkspaceAccess } from "./validate-workspace-access";
import { workspacePermissionGrants } from "./workspace-permission-grants";

type AssetAccessTarget = {
  workspaceId: string;
  projectId: string;
  isPublic: boolean | null;
  /** Archived workspaces keep members out and stop sharing public assets. */
  workspaceArchived?: boolean;
  surface: string;
  createdBy?: string | null;
  activityId?: string | null;
  /** Visibility of the task the asset is attached to, if any (join result). */
  taskVisibility?: Visibility | null;
  /** Visibility of the comment the asset is linked to, if any (join result). */
  commentVisibility?: Visibility | null;
};

/** A description asset is only part of the public project representation
 * when the task it's attached to isn't internal -- a public project still
 * hides internal tasks, same hard rule as every other public read path.
 * An asset with no task at all (`taskVisibility` unset, e.g. a
 * project-description image) carries no such restriction. */
export function isPublicAsset(asset: AssetAccessTarget): boolean {
  return (
    asset.isPublic === true &&
    asset.surface === "description" &&
    asset.taskVisibility !== "internal"
  );
}

export async function authorizeAssetAccess(
  c: Context,
  asset: AssetAccessTarget,
): Promise<void> {
  const isPublicDescriptionAsset =
    asset.isPublic === true && asset.surface === "description";

  if (isPublicDescriptionAsset) {
    // Archived workspaces keep members out and stop sharing public assets,
    // for every caller, staff included.
    if (asset.workspaceArchived) {
      throw new HTTPException(404, { message: "Asset not found" });
    }
    if (isPublicAsset(asset)) {
      // Genuinely public -- the task it's attached to, if any, isn't
      // internal -- so it renders for anyone, the same as every other
      // public read path, authenticated or not.
      return;
    }
    // Only blocked because the task it's attached to is internal. An
    // anonymous/public-link visitor stops here: public access to a public
    // project is always hard shared-only. An authenticated caller instead
    // falls through to the normal visibility checks below, so their own
    // task:read_internal grant still works while viewing the task inside
    // the app, same as on a non-public project.
    const identity = await tryResolveAssetBearerOrCookie(c);
    if (!identity) {
      throw new HTTPException(404, { message: "Asset not found" });
    }
    return authorizeIdentifiedAssetAccess(c, asset, identity);
  }

  return authorizeIdentifiedAssetAccess(
    c,
    asset,
    await resolveAssetBearerOrCookie(c),
  );
}

async function authorizeIdentifiedAssetAccess(
  c: Context,
  asset: AssetAccessTarget,
  identity: {
    userId: string;
    apiKeyId?: string;
    apiKeyPermissions?: Record<string, string[]> | null;
  },
): Promise<void> {
  const { userId, apiKeyId, apiKeyPermissions } = identity;
  await validateWorkspaceAccess(userId, asset.workspaceId, apiKeyId, {
    notFoundMessage: "Asset not found",
  });
  if (asset.surface.startsWith("draft") && asset.createdBy !== userId)
    throw new HTTPException(403, {
      message: "Staged uploads are private to their owner",
    });
  await assertProjectAccess(userId, asset.projectId);

  const access = await userVisibilityAccess(userId, asset.workspaceId, {
    apiKeyPermissions,
  });
  if (asset.taskVisibility === "internal" && !access.tasks) {
    throw new HTTPException(404, { message: "Asset not found" });
  }
  if (asset.commentVisibility === "internal" && !access.comments) {
    throw new HTTPException(404, { message: "Asset not found" });
  }
  // A "comment" surface asset with no activityId yet is a draft upload
  // staged for a comment that hasn't been posted/linked. Fail closed: only
  // its uploader or someone who could already read internal comments may
  // see it before it's attached to a real comment.
  if (
    asset.surface === "comment" &&
    !asset.activityId &&
    asset.createdBy !== userId &&
    !access.comments
  ) {
    throw new HTTPException(404, { message: "Asset not found" });
  }

  const grants = await workspacePermissionGrants(userId, {
    apiKeyPermissions,
    workspaceIds: [asset.workspaceId],
  });
  // Drafts are the uploader's task-creation preview, before a task exists.
  const permissions = {
    task: [asset.surface.startsWith("draft") ? "create" : "read"],
  };
  if (!grants.allows(asset.workspaceId, permissions)) {
    throw new HTTPException(403, { message: "Insufficient asset permissions" });
  }
}
