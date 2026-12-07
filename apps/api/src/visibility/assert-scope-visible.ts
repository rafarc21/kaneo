import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { resolveVisibilityAccess } from "./resolve-visibility-access";
import type { Visibility } from "./visibility";

// Single choke point for "is this looked-up row hidden from the caller".
// `workspaceAccessMiddleware` calls this after it resolves a task/comment/
// label/time-entry/activity scope (and after the existing
// `validateWorkspaceAccess` + `assertProjectAccess` checks, so a real
// no-project-access 403 never gets masked as a 404), so individual route
// handlers never need their own internal-visibility check -- a hidden task
// or comment just 404s as if it didn't exist, same as any other not-found
// resource.
export type VisibilityScope = {
  taskVisibility?: Visibility | null;
  commentVisibility?: Visibility | null;
};

export async function assertScopeVisible(
  c: Context,
  scopes: readonly VisibilityScope[],
  notFoundMessage: string,
): Promise<void> {
  const needsTaskCheck = scopes.some(
    (scope) => scope.taskVisibility === "internal",
  );
  const needsCommentCheck = scopes.some(
    (scope) => scope.commentVisibility === "internal",
  );
  if (!needsTaskCheck && !needsCommentCheck) return;

  const access = await resolveVisibilityAccess(c);
  if (needsTaskCheck && !access.tasks) {
    throw new HTTPException(404, { message: notFoundMessage });
  }
  if (needsCommentCheck && !access.comments) {
    throw new HTTPException(404, { message: notFoundMessage });
  }
}
