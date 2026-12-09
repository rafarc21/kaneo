# Plan: column totals on board columns

Issue #5. Branch feat/column-totals. Base origin/main. Parallel branch feat/hidden-items touches task read paths + permissions — avoid those files (apps/api/src/task/**, perm checks).

## Decided behavior (verbatim from issue, not re-derived)

1. Project setting "Totals field": one NUMBER custom field of that project, or none (default none → no totals shown).
2. Optional project setting "Group by": one DROPDOWN custom field (e.g. currency). Set → one total per option value, e.g. "USD 12,400 · BRL 10,140".
3. Column header shows card count always; sum(s) when Totals field set. Missing/empty value → excluded from sum, still counted. Thousand separators, max 2 decimals.
4. Totals computed in web from cards the board endpoint already returns to that viewer. Never compute server-side over cards viewer cannot see.
5. Settings persisted per project (Drizzle migration), editable in existing project settings UI, exposed in project API get/update.
6. Board view only. No list-view totals.

## Code map (verified in repo, not guessed)

- Custom field defs: `apps/api/src/database/schema.ts` `customFieldDefinitionTable` (id, projectId, name, `type` text — lowercase `"number"`/`"dropdown"`/etc, `options` jsonb string[], position). Values: `customFieldValueTable` (taskId, fieldId, `value: text`, always string even for numbers).
- No `project_settings` table — settings are columns directly on `projectTable` (`apps/api/src/database/schema.ts:501`). `includeSubtasks` is the existing precedent for a project-level boolean setting; totals fields follow the same shape.
- Update project API: `apps/api/src/project/schema.ts` `updateProjectBody`, `apps/api/src/project/controllers/update-project.ts` `updateProject(...)`, route in `apps/api/src/project/index.ts` (`PUT /project/{id}`), response shape `apps/api/src/project/response.ts` `projectSchema`.
- Board endpoint: `apps/api/src/task/index.ts` `listTasksRoute` (`GET /tasks/{projectId}`) → controller `apps/api/src/task/controllers/get-tasks.ts` `getTasks`. `boardTaskSchema`/`boardColumnSchema` in `apps/api/src/task/response.ts` — board tasks do NOT carry custom field values. Do not add a join here (stays out of feat/hidden-items' territory and matches requirement #4 — compute client-side instead).
- Custom field values are fetched separately via existing hook `apps/web/src/hooks/queries/custom-field/use-get-all-custom-field-values-by-project.ts` (`CustomFieldValue { id, taskId, fieldId, value, fieldName, fieldPosition, fieldType, fieldOptions }`). Joining this against `column.tasks` ids client-side is sufficient for requirement #4: only task ids present in the viewer's board response ever get summed, so no permission leak regardless of what the values endpoint returns for tasks outside that set.
- Field defs list (for dropdown option order): existing hook used by custom-field manager, `apps/web/src/components/project/custom-fields/` area — reuse its query, do not refetch ad hoc.
- Column render: `apps/web/src/components/kanban-board/column/column-header.tsx` — card count is `column.tasks.length` at line ~66. Insertion point for the totals chip.
- Project settings page: `apps/web/src/components/settings/project-general/project-general-page.tsx` composes `ProjectDetailsSection` + `ProjectTasksSection` via `useProjectAutosave` (`apps/web/src/components/settings/project-general/use-project-autosave.ts`), backed by `project-form-values.ts` (`ProjectFormValues`, `normalizeProjectValues`, `getProjectFieldChanges`) and `create-project-form-schema.ts`. `includeSubtasks` is the existing precedent to mirror for two new nullable fields.
- Migrations: `apps/api/drizzle/NNNN_*.sql`, generated via `pnpm --filter @kaneo/api db:generate` from `apps/api/src/database/schema.ts`. Latest at plan time: `0078_tangled_integration.sql`.
- i18n: `i18n/en-US.json`, namespace.feature.key convention (e.g. `settings:projectGeneral.*`, `tasks:kanban.*`). New keys propagate to other locale files (English fallback OK) + `pnpm i18n:check:fix`.
- Test precedent: pure-fn test `tests/api/custom-field/resolve-field-update.test.ts`; api integration test `tests/api-integration/custom-field.test.ts` (real Hono app + reset test DB); web pure-fn test `apps/web/src/components/custom-fields/format-custom-field-value.test.ts`; component test `apps/web/src/components/kanban-board/column/column-header.test.tsx`.

## Design decisions (not in the issue, decided here)

- **Group-value missing when grouping is on**: that task's amount is excluded from every group's sum (not bucketed into a catch-all). Rationale: issue only specifies missing *totals* value behavior; silently inventing an "ungrouped" bucket would add UI surface nobody asked for. Document this in the calc fn's doc comment.
- **Empty groups**: a dropdown option with zero contributing tasks in that column is not rendered (no "USD 0" clutter). Only groups with ≥1 contributing task show.
- **Group order**: by the dropdown field's configured `options` order, not first-seen-in-column order — keeps the chip stable as cards move.
- **Stale field reference**: if `totalsFieldId`/`groupByFieldId` points at a deleted or retyped field, render as if unset (no crash, no totals). FK `onDelete: "set null"` on both project columns already clears this automatically when the field itself is deleted; retyping (e.g. number → text) is handled defensively in the calc fn by checking `fieldType` on the looked-up value rows.
- **Settings placement**: new `SettingsSection` "Column totals" in `project-general-page.tsx`, after `ProjectTasksSection`. Two selects: Totals field (project's `number` custom fields + "None"), Group by (project's `dropdown` custom fields + "None", disabled while Totals field is "None").

## Data model change

`apps/api/src/database/schema.ts`, `projectTable`: add two nullable columns after `backgroundVersion`:
- `totalsFieldId: text("totals_field_id").references(() => customFieldDefinitionTable.id, { onDelete: "set null" })`
- `groupByFieldId: text("group_by_field_id").references(() => customFieldDefinitionTable.id, { onDelete: "set null" })`

Generate migration with `pnpm --filter @kaneo/api db:generate`; inspect the emitted SQL (expect two `ALTER TABLE "project" ADD COLUMN` + two FK constraints, `ON DELETE SET NULL`).

## API changes

- `apps/api/src/project/schema.ts` `updateProjectBody`: add `totalsFieldId: z.string().nullable().optional()`, `groupByFieldId: z.string().nullable().optional()`.
- `apps/api/src/project/controllers/update-project.ts`: accept both params; before writing, if non-null, look up the referenced `customFieldDefinitionTable` row and assert `projectId` matches and `type === "number"` (totals) / `"dropdown"` (group by) — else `HTTPException(400, ...)`. Setting to `null` always allowed (clears it). Write via the same `...(x === undefined ? {} : { x })` pattern already used for `includeSubtasks`.
- `apps/api/src/project/response.ts` `projectSchema`: add `totalsFieldId: z.string().nullable()`, `groupByFieldId: z.string().nullable()`.
- Run `pnpm openapi:check:fix` after schema edits; commit the resulting `apps/docs/openapi.json` diff.

## Web: totals calc (pure function, TDD first)

New file `apps/web/src/components/kanban-board/column/compute-column-totals.ts`.

Signature (illustrative): `computeColumnTotals({ taskIds, values, totalsFieldId, groupByFieldId, groupOptions }) → null | { kind: "single", total: number } | { kind: "grouped", groups: { label: string, total: number }[] }`.

Rules to test (`compute-column-totals.test.ts`, colocated):
- `totalsFieldId` null → returns `null`.
- Basic sum across tasks, ignoring tasks with missing/empty value for that field.
- Max 2 decimals, thousands separators via `Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })` applied at format time (not inside the calc — keep the calc returning raw numbers, format separately so tests can assert on numbers).
- Grouped: one entry per dropdown option with ≥1 contributing task, ordered by `groupOptions`, task missing group value excluded from all groups.
- Stale/retyped field (`fieldType` on the value row isn't `number`/`dropdown` as expected) → treated as if unset.

## Web: settings UI

- Extend `ProjectFormValues`/`normalizeProjectValues`/`getProjectFieldChanges` (`project-form-values.ts`) and `create-project-form-schema.ts` with `totalsFieldId: string | null`, `groupByFieldId: string | null`.
- Extend `use-project-autosave.ts` defaultValues/reset/save payload the same way `includeSubtasks` is threaded through (dirty-check, partial payload).
- Extend `apps/web/src/types/project/index.ts` `ProjectWithTasks` (or wherever `projectSchema`'s fields are mirrored) with the two new nullable fields.
- New component `apps/web/src/components/settings/project-general/project-totals-section.tsx`: two `<select>`-style fields sourced from the project's custom field defs (filter by `type === "number"` / `"dropdown"`), wired into the autosave form. Add to `project-general-page.tsx` after `ProjectTasksSection`.
- i18n: `settings:projectGeneral.columnTotals.{title,totalsFieldLabel,groupByLabel,noneOption}` in `i18n/en-US.json`, propagated to other locale files; `pnpm i18n:check:fix`.

## Web: column header totals

- `apps/web/src/components/kanban-board/column/column-header.tsx`: next to `{column.tasks.length}`, when `project.totalsFieldId` is set, render the formatted totals chip using `compute-column-totals` fed by `column.tasks` ids + the project's existing `useGetAllCustomFieldValuesByProject` data + the group field's `options` for ordering.
- Extend `column-header.test.tsx`: renders nothing extra when unset; renders single sum; renders grouped sums joined by " · "; missing values excluded but count unaffected.

## Boundaries

- Board view only — no list-view change.
- Never touch `apps/api/src/task/**` read/permission paths (feat/hidden-items owns that). Reuse the existing custom-field-values endpoint unmodified.
- Totals always computed client-side from cards already in the viewer's board response — no new server-side aggregation endpoint.
- Targeted tests only: calc unit tests, settings API validation test, column-header/settings component tests. Not the full suite.

## Amendment: merged P2 visibility (issue #20)

Merged origin/main (P2 hidden-tasks, commit e8b1dcd3) into feat/column-totals.
Both branches added a column/field/param right after `includeSubtasks` in the
same handful of files (schema.ts, project/schema.ts, project/response.ts,
task/response.ts's `boardSchema`, update-project.ts, project/index.ts,
get-tasks.ts, the web fetcher/form-values/autosave files, and every locale's
i18n file) — every one was a trivial keep-both, no semantic clash between the
two features. Migration: both branches generated an 0079; kept P2's
(0079_steep_darkstar), dropped ours, regenerated via `db:generate` to get a
clean 0080_material_madrox with exactly our two `totalsFieldId`/
`groupByFieldId` ADD COLUMN + FK statements (byte-identical to the original
0079_huge_toxin body, just renumbered) — nothing about visibility, since
that's already in 0079.

Verified board totals already respect P2's visibility rules by construction:
`get-tasks.ts` applies `visibleTaskCondition(effectiveAccess)` to the task
query, so `column.tasks` already excludes internal/hidden tasks for a caller
without `task:read_internal` before the client ever sums anything; the web
calc (`compute-column-totals.ts`) only ever sums over task ids present in
`column.tasks`. Added `tests/api-integration/board-totals-visibility.test.ts`
as regression coverage (passed immediately, no code changes needed) and a
belt-and-suspenders unit test in `compute-column-totals.test.ts` asserting a
value row for a task id outside `taskIds` never contributes to a sum.

## Execution order (subagent-driven-development)

1. Backend Developer: schema.ts columns → `db:generate` migration → `project/schema.ts` + `update-project.ts` validation (TDD: integration test first in `tests/api-integration/`, red, then implement, green) → `project/response.ts` → `openapi:check:fix`. Commit, push.
2. In parallel once #1's contract is known:
   - Frontend Developer A: `compute-column-totals.ts` + tests (TDD). No dependency on #1's files.
   - Frontend Developer B: settings UI + form plumbing + `ProjectWithTasks` type extension + i18n. Depends on #1's API shape only (field names), not its code.
3. Frontend Developer (after #2 both land, to avoid touching `ProjectWithTasks`/calc fn mid-edit): wire `column-header.tsx` using A's calc fn + B's type fields. Component test.
4. Code Reviewer (fresh context): Spec axis + Standards axis, cited findings.
5. Fix round(s) as needed (cap 2 review rounds).
6. QA Engineer (ego-browser): set totals field + group-by field via settings UI on a test project, add cards with some missing values, screenshot board column headers (single sum case and grouped case) and the settings UI.
7. Member writes `/workspace/.fleet/done/5.json` (outside repo). Open draft PR `rafarc21/kaneo` base `main` from `feat/column-totals`.

## Verification

- `pnpm --filter @kaneo/api test` and `pnpm --filter @kaneo/web test` (targeted — these run only the touched packages, not the full monorepo suite).
- `pnpm --filter @kaneo/api typecheck` and `pnpm --filter @kaneo/web typecheck`.
- `pnpm openapi:check` (no-fix, confirm clean after the earlier fix run).
- `pnpm i18n:check` (no-fix, confirm clean after the earlier fix run).
- Browser screenshots via ego-browser for the two totals display modes + settings UI.

## Amendment: board endpoint exposure

Project API (`PUT /project/{id}`) and schema already carried `totalsFieldId`/`groupByFieldId`, but board endpoint (`GET /tasks/{projectId}`, the one `useGetTasks` actually calls for both kanban board and project-settings page) didn't return them — settings UI couldn't rehydrate on reload, column header had nothing to read. Fix: pure passthrough, two fields added to `boardSchema`'s `data` object in `apps/api/src/task/response.ts` and to the returned object in `apps/api/src/task/controllers/get-tasks.ts`'s `getTasksPage` (columns already selected via `getTableColumns(projectTable)`, no query change). No filtering/permission/query-shape logic touched, so it stays out of feat/hidden-items' way.
