import { z } from "../openapi";
import { visibilitySchema } from "../visibility/visibility";

export const taskIdParam = z.object({ taskId: z.string() });

export const commentParam = z.object({ id: z.string() });

export const createCommentBody = z.object({
  content: z.string().min(1).max(10_000),
  // Both or neither: a name without a source would render as an unattributed
  // impersonation of a real account.
  externalUserName: z.string().max(120).optional().openapi({
    description:
      "Attribution for an imported comment. Requires workspace:manage_settings and externalSource; otherwise ignored.",
  }),
  externalSource: z
    .enum(["planka", "trello", "jira", "plane", "linear", "kaneo"])
    .optional()
    .openapi({
      description:
        "The tool the comment was imported from. Supplying external attribution requires workspace:manage_settings.",
    }),
  visibility: visibilitySchema.optional().openapi({
    description:
      "Defaults to 'internal' for callers with comment:read_internal, otherwise ignored and stored as 'shared'.",
  }),
});

export const updateCommentBody = z.object({
  content: z.string().min(1).max(10_000),
  visibility: visibilitySchema.optional().openapi({
    description:
      "Changes the comment's visibility. Only the author with comment:read_internal may set this; everyone else gets a 403 for including it.",
  }),
});
