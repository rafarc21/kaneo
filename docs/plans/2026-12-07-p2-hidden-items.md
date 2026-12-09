# P2: hidden tasks + internal comments — execution plan

Source: https://github.com/rafarc21/kaneo/issues/4 ("P2: hidden tasks + internal
comments"). Runtime note: Kaneo runs on Node on Railway (no Cloudflare
Workers/Durable Objects); realtime stays on the existing node-ws setup. Nothing
in this plan assumes edge/DO primitives.

Big idea: tasks and comments get a `visibility` field (`shared` | `internal`).
Internal items are hidden from roles that lack a new `read_internal`
permission. Viewer role never sees internal stuff; member/admin/owner do.

Tasks below are checkboxes, one per unit of work, roughly in dependency order.

## Tasks

- [ ] **1. Permission vocabulary + capabilities** — `packages/permissions/src/index.ts`,
  `packages/permissions/src/capabilities.ts` (+ their `*.test.ts`). Add
  `read_internal` to `statement.task`, add new `statement.comment = ["create",
  "read_internal"]`. Give member/admin/owner both grants; viewer stays as-is.
  Add three capability bundles: `readInternalTasks`, `readInternalComments`,
  `createComments`.

- [ ] **2. DB schema: task.visibility** — `apps/api/src/database/schema.ts` (or
  wherever task table lives) + drizzle migration via
  `pnpm --filter @kaneo/api db:generate`. Add `visibility` text/enum column,
  default `shared`, not null. Check migration SQL handles existing rows
  (backfill to `shared`).

- [ ] **3. DB schema: comment table + visibility** — add/extend comment table
  with `visibility` column same shape as task. If comments table doesn't
  exist yet in this form, create it; otherwise just add the column +
  migration.

- [ ] **4. Task controller: enforce read_internal on list/get** — API task
  controllers filter out `visibility=internal` tasks for callers without
  `task:read_internal` on the workspace. Use `requireWorkspacePermission` /
  existing permission check helper, same pattern as other actions.

- [ ] **5. Task controller: create/update visibility field** — allow setting
  `visibility` on create/update, validated by Zod schema in the route. Only
  members with proper grant can mark something internal (decide: creating
  internal needs `task:read_internal` too, since viewer-level users shouldn't
  be able to hide things from themselves/others — confirm against issue
  intent during implementation).

- [ ] **6. Task OpenAPI schema** — update Zod request/response schemas for
  task routes to include `visibility`; run `pnpm openapi:check:fix` and check
  in `apps/docs/openapi.json` diff.

- [ ] **7. Comment controller: create with visibility + createComments gate**
  — new/updated comment create route gated behind `comment:create`
  capability, accepts `visibility`.

- [ ] **8. Comment controller: list enforces read_internal** — comment list
  endpoint filters internal comments for callers without
  `comment:read_internal`.

- [ ] **9. Comment OpenAPI schema** — same treatment as task: Zod schemas +
  `pnpm openapi:check:fix`.

- [ ] **10. Realtime events: respect visibility** — `publishEvent()` calls
  for task/comment changes must not leak internal content to WebSocket
  subscribers lacking the permission. Likely needs per-connection filtering
  or a secondary "internal" event channel. Keep Redis fan-out optional (no
  hard Redis dependency introduced).

- [ ] **11. Web fetchers + typed client usage** — `apps/web/src/fetchers/`
  task/comment fetchers pick up new `visibility` field via `@kaneo/libs`
  typed client regeneration.

- [ ] **12. Web: TanStack Query hooks + cache** — hooks for tasks/comments
  handle the new field; cache updates on create/update respect visibility
  (don't show internal items to users who shouldn't see them, don't blow away
  other cached state).

- [ ] **13. Web UI: task visibility toggle** — board/task-detail UI gets a
  control to mark a task internal/shared (only rendered for users who hold
  the capability — but remember hidden controls aren't security, API already
  enforces it per task 4/5).

- [ ] **14. Web UI: comment visibility toggle + internal badge** — comment
  composer gets shared/internal choice (gated on `createComments` /
  `readInternalComments` capabilities); internal comments get a visual badge
  for users who can see them.

- [ ] **15. i18n copy** — add new UI strings to `apps/web/src/i18n/en-US.json`
  (visibility labels, internal badge, toggle tooltips, etc.) as the source
  locale.

- [ ] **16. Mobile app parity** — check `apps/mobile` task/comment screens;
  decide if visibility needs surfacing there too (at minimum must not crash
  or leak internal items via its own HTTP client).

- [ ] **17. MCP + API keys surface** — check `packages/mcp` and API-key-driven
  endpoints don't bypass the new permission checks when listing tasks/
  comments.

- [ ] **18. Integration tests + docs** — `tests/api-integration` coverage for
  visibility filtering across roles (viewer excluded, member/admin/owner
  included), plus a short product-doc note in `apps/docs` describing the
  feature for self-hosters.
