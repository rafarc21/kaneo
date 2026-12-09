import { HTTPException } from "hono/http-exception";
import { activitySchema } from "../activity/response";
import {
  apiRouter,
  type BaseVariables,
  createRoute,
  errorResponse,
  jsonResponse,
} from "../openapi";
import {
  hasWorkspacePermission,
  requireWorkspacePermission,
} from "../utils/require-workspace-permission";
import { requireAnyWorkspacePermission } from "../utils/require-any-workspace-permission";
import { workspaceAccess } from "../utils/workspace-access-middleware";
import { COMMENT_WRITE_PERMISSIONS } from "../visibility/comment-write-permissions";
import {
  COMMENT_READ_INTERNAL,
  TASK_READ_INTERNAL,
} from "../visibility/read-internal-permissions";
import { resolveVisibilityAccess } from "../visibility/resolve-visibility-access";
import createComment from "./controllers/create-comment";
import deleteComment from "./controllers/delete-comment";
import getComments from "./controllers/get-comments";
import updateComment from "./controllers/update-comment";
import { commentListSchema } from "./response";
import {
  commentParam,
  createCommentBody,
  taskIdParam,
  updateCommentBody,
} from "./schema";

const getTaskCommentsRoute = createRoute({
  method: "get",
  operationId: "getTaskComments",
  path: "/{taskId}",
  tags: ["Comments"],
  summary: "Get task comments",
  description:
    "Get every comment on a task, oldest first, each with its author's name and avatar. Internal comments are omitted for callers without comment:read_internal.",
  middleware: [
    workspaceAccess.fromTaskId(),
    requireWorkspacePermission({ task: ["read"] }),
  ] as const,
  request: { params: taskIdParam },
  responses: {
    200: jsonResponse("List of comments for the task", commentListSchema),
    403: errorResponse("No access to the project, or missing read permission"),
    404: errorResponse("Task not found"),
  },
});

const createTaskCommentRoute = createRoute({
  method: "post",
  operationId: "createTaskComment",
  path: "/{taskId}",
  tags: ["Comments"],
  summary: "Create task comment",
  description:
    "Add a comment to a task. Mentions in the content notify the mentioned users, and the assignee is notified too. Returns the stored activity row, which carries no author object -- read the list route for that. Defaults to internal visibility for callers with comment:read_internal; everyone else's comment is always stored as shared.",
  middleware: [
    workspaceAccess.fromTaskId(),
    requireAnyWorkspacePermission(COMMENT_WRITE_PERMISSIONS),
  ] as const,
  request: {
    params: taskIdParam,
    body: {
      required: true,
      content: { "application/json": { schema: createCommentBody } },
    },
  },
  responses: {
    200: jsonResponse("The created comment", activitySchema),
    400: errorResponse("Invalid body"),
    403: errorResponse(
      "No access to the project, missing task:update/comment:create permission, or external attribution without workspace:manage_settings",
    ),
    404: errorResponse("Task not found"),
  },
});

const updateTaskCommentRoute = createRoute({
  method: "put",
  operationId: "updateTaskComment",
  path: "/{id}",
  tags: ["Comments"],
  summary: "Update task comment",
  description:
    "Edit a comment. Only the comment's author may do this. Changing visibility additionally requires comment:read_internal.",
  middleware: [
    workspaceAccess.fromComment(),
    requireAnyWorkspacePermission(COMMENT_WRITE_PERMISSIONS),
  ] as const,
  request: {
    params: commentParam,
    body: {
      required: true,
      content: { "application/json": { schema: updateCommentBody } },
    },
  },
  responses: {
    200: jsonResponse("The updated comment", activitySchema),
    400: errorResponse("Invalid body"),
    403: errorResponse(
      "Not the author, missing task:update/comment:create permission, or missing comment:read_internal to change visibility",
    ),
    404: errorResponse("Comment not found"),
  },
});

const deleteTaskCommentRoute = createRoute({
  method: "delete",
  operationId: "deleteTaskComment",
  path: "/{id}",
  tags: ["Comments"],
  summary: "Delete task comment",
  description: "Delete a comment. Only the comment's author may do this.",
  middleware: [
    workspaceAccess.fromComment(),
    requireAnyWorkspacePermission(COMMENT_WRITE_PERMISSIONS),
  ] as const,
  request: { params: commentParam },
  responses: {
    200: jsonResponse("The deleted comment", activitySchema),
    403: errorResponse(
      "Not the author, or missing task:update/comment:create permission",
    ),
    404: errorResponse("Comment not found"),
  },
});

const comment = apiRouter<BaseVariables & { workspaceId: string }>()
  .openapi(getTaskCommentsRoute, async (c) =>
    c.json(
      await getComments(
        c.req.valid("param").taskId,
        await resolveVisibilityAccess(c),
      ),
      200,
    ),
  )
  .openapi(createTaskCommentRoute, async (c) => {
    const { taskId } = c.req.valid("param");
    const { content, externalUserName, externalSource, visibility } =
      c.req.valid("json");
    if (
      externalUserName &&
      externalSource &&
      !(await hasWorkspacePermission(c, { workspace: ["manage_settings"] }))
    ) {
      throw new HTTPException(403, {
        message:
          "Importing external authors requires workspace:manage_settings permission",
      });
    }
    // Both or neither: a name without a source would render as an
    // unattributed impersonation of a real account.
    const external =
      externalUserName && externalSource
        ? { userName: externalUserName, source: externalSource }
        : undefined;
    const access = await resolveVisibilityAccess(c);
    // Fail closed: a caller without comment:read_internal always gets
    // "shared" no matter what it asked for, since that role can't even
    // read internal comments back.
    const resolvedVisibility = access.comments
      ? (visibility ?? "internal")
      : "shared";
    return c.json(
      await createComment(taskId, c.get("userId"), content, {
        external,
        workspaceId: c.get("workspaceId"),
        visibility: resolvedVisibility,
      }),
      200,
    );
  })
  .openapi(updateTaskCommentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const changingVisibility = "visibility" in body;
    if (
      changingVisibility &&
      !(await hasWorkspacePermission(c, COMMENT_READ_INTERNAL))
    ) {
      throw new HTTPException(403, {
        message:
          "Changing comment visibility requires comment:read_internal permission",
      });
    }
    // A webhook/import comment is stored with no Kaneo user as author, so
    // the author-only rule below can never match it. Staff who can read
    // internal tasks and either edit the task or read internal comments may
    // still flip its visibility -- scoped to the authorless case only, by
    // `updateComment`'s matching the row's `userId` against null.
    const allowAuthorlessVisibilityFlip =
      changingVisibility &&
      (await hasWorkspacePermission(c, TASK_READ_INTERNAL)) &&
      ((await hasWorkspacePermission(c, { task: ["update"] })) ||
        (await hasWorkspacePermission(c, COMMENT_READ_INTERNAL)));
    return c.json(
      await updateComment(c.get("userId"), id, body.content, body.visibility, {
        allowAuthorlessVisibilityFlip,
      }),
      200,
    );
  })
  .openapi(deleteTaskCommentRoute, async (c) =>
    c.json(await deleteComment(c.get("userId"), c.req.valid("param").id), 200),
  );

export default comment;
