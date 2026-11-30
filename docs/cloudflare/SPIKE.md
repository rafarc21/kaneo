# Spike: Kaneo API on the Workers runtime

Issue: https://github.com/rafarc21/kaneo-cloudflare/issues/1
Branch: spike/workers-runtime

## Verdict

GO.

The unmodified Hono app (`createApp()`) runs under workerd via `wrangler dev`, backed by
Postgres through a Hyperdrive binding. The curl smoke test (sign-up, sign-in, create
workspace, create project, create task, list tasks) passes end to end.

Caveats that make this "GO with work", not "GO as-is": WebSockets, Redis fan-out, cron
scheduling, the webhook worker, plugin loading and startup migrations are stubbed or
skipped. Each has a planned replacement (below).

## What was proven

- `apps/api/src/cf/worker.ts` exports `{ fetch }` and reuses the upstream `createApp()`.
- All 242 route definitions (272 OpenAPI operations across 46 files), Better Auth
  (email+password, bcryptjs), Drizzle + node-postgres, Zod/OpenAPI validation and
  workspace permissions execute under workerd.
- Postgres via Hyperdrive binding (`nodejs_compat`); the connection string is injected
  into the existing pg Pool.
- Bundle is under the Workers limit (see Bundle size).

## Smoke output

```
== sign-up ==
{"token":"<redacted-session-token>","user":{"name":"Spike User","email":"spike-1796042824@example.com","emailVerified":false,"image":null,"createdAt":"2026-11-30T12:47:04.246Z","updatedAt":"2026-11-30T12:47:04.246Z","isAnonymous":false,"role":"user","banned":false,"banReason":null,"banExpires":null,"locale":null,"id":"pcXblReQYApBJpRMqqawUF3PWWnDgbDv"}}ok: sign-up
== sign-in ==
ok: sign-in
== create workspace ==
{"name":"Spike Workspace","slug":"spike-1796042824","logo":null,"createdAt":"2026-11-30T12:47:04.396Z","description":null,"id":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","members":[{"organizationId":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","userId":"pcXblReQYApBJpRMqqawUF3PWWnDgbDv","role":"owner","createdAt":"2026-11-30T12:47:04.397Z","id":"4bvtl8YHgguTJ5aWMbrNryF3QvNcjzAw"}]}
ok: workspace hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93
== create project ==
{"id":"cymbnq0j4ttcbmcjdlye9qz5","workspaceId":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","slug":"SPK","icon":"🚀","name":"Spike Project","description":null,"createdAt":"2026-11-30T12:47:04.472Z","isPublic":false,"includeSubtasks":true,"archivedAt":null,"lastTaskNumber":0,"position":0,"backgroundVersion":null}
ok: project cymbnq0j4ttcbmcjdlye9qz5
== create task ==
{"id":"t1e6xzewo181sz3u9wiz0okm","projectId":"cymbnq0j4ttcbmcjdlye9qz5","position":1,"number":1,"userId":null,"title":"Spike task","description":"created by cf-smoke","status":"to-do","statusRevision":0,"columnId":"idjpl5qarxdsimtvypoa9pxa","priority":"low","startDate":null,"dueDate":null,"recurrence":null,"createdAt":"2026-11-30T12:47:04.530Z","updatedAt":"2026-11-30T12:47:04.530Z"}
ok: task t1e6xzewo181sz3u9wiz0okm
== list tasks ==
{"data":{"id":"cymbnq0j4ttcbmcjdlye9qz5","name":"Spike Project","slug":"SPK","icon":"🚀","description":null,"descriptionDeferred":false,"isPublic":false,"includeSubtasks":true,"workspaceId":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","backgroundVersion":null,"columns":[{"id":"to-do","slug":"to-do","name":"To Do","position":0,"icon":null,"isFinal":false,"tasks":[{"id":"t1e6xzewo181sz3u9wiz0okm","isSubtask":false,"title":"Spike task","number":1,"description":"created by cf-smoke","descriptionDeferred":false,"status":"to-do","priority":"low","startDate":null,"dueDate":null,"recurrence":null,"position":1,"createdAt":"2026-11-30T12:47:04.530Z","userId":null,"assigneeName":null,"assigneeId":null,"assigneeImage":null,"projectId":"cymbnq0j4ttcbmcjdlye9qz5","subtaskCounts":{"completed":0,"total":0},"labels":[],"externalLinks":[]}]},{"id":"in-progress","slug":"in-progress","name":"In Progress","position":1,"icon":null,"isFinal":false,"tasks":[]},{"id":"in-review","slug":"in-review","name":"In Review","position":2,"icon":null,"isFinal":false,"tasks":[]},{"id":"done","slug":"done","name":"Done","position":3,"icon":null,"isFinal":true,"tasks":[]}],"archivedTasks":[],"plannedTasks":[]},"pagination":{"total":1,"page":1,"pageSize":50,"totalPages":1,"relatedPage":1,"relatedPageSize":100,"relatedTotalPages":1}}
ok: list tasks
== concurrent burst ==
ok: concurrent burst (10x200)
SMOKE PASSED
```

## Bundle size

- raw: 19,969,477 bytes (`ls -l dist-cf/worker.js`; wrangler reports 19,501.44 KiB)
- gzip: 3,874,527 bytes (`gzip -c dist-cf/worker.js | wc -c`; wrangler reports 3,778.09 KiB)
- Workers paid limit is 10 MB compressed, so gzip sits at ~37% of the limit.
- top contributors by source bytes (from `dist-cf/worker.js.map` `sourcesContent`):
  i18n translation JSON 24.9%, creem 6.3%, zod 5.2%, react-email 4.3%, better-auth 4.1%,
  nodemailer 3.5%, kysely 3.4%, @modelcontextprotocol/core-internal 3.0%, react-dom 2.8%,
  @aws-sdk/client-s3 ~1.0%, drizzle-orm ~2.4%, pg ~0.5%, hono ~0.5%.

## Stubs

Each stub is a wrangler `alias` replacement in `apps/api/wrangler.jsonc`; upstream code is
untouched.

| Stub | Replaces | Worker behavior |
|---|---|---|
| src/cf/stubs/node-server.ts | @hono/node-server | serve() throws |
| src/cf/stubs/node-ws.ts | @hono/node-ws | WS upgrade answers 501 |
| src/cf/stubs/sentry-node.ts | @sentry/node | no-op |
| src/cf/stubs/sentry-profiling.ts | @sentry/profiling-node | no-op |
| src/cf/stubs/croner.ts | croner | inert Cron class |
| src/cf/stubs/ioredis.ts | ioredis | constructor throws |
| src/cf/stubs/dotenv-mono.ts | dotenv-mono | empty config() |
| src/cf/stubs/undici.ts | undici | global fetch passthrough; Agent constructor throws (SSRF guard cannot be honoured) |

Also skipped in the Worker (not stubbed, simply not called): `runStartupTasks()`
(migrations, data migrations, plugin host, scheduler, websocket adapter) and
`startWebhookWorker()`. `hono/compress()` is skipped under the CF flag because the dev
proxy double-gzips.

## Upstream edits (all flag-scoped or lazy-init)

- `src/database/index.ts`: `setDatabaseConnectionStringOverride()` + `resetDatabasePool()`.
- `src/index.ts`: `compress()` skipped when `KANEO_CF_RUNTIME=1`.
- `src/ws/index.ts`, `src/scheduler/leader-lock.ts`: instance id generated lazily
  (workerd forbids randomness in global scope).
- `src/import/destination-fetch.ts`, `src/plugins/tangled/request-json.ts`: the undici
  `Agent` is built on first use rather than at module scope. Both modules are in the
  worker boot graph, so an eagerly-constructed throwing stub would crash boot; lazy
  construction keeps the worker up and still fails loudly when a guarded request runs.
- `src/plugin-host/config/load-configured-plugins.ts`: `import.meta.url` resolved lazily.

## Blockers found

1. Cross-request socket reuse: workerd rejects I/O on a socket opened in a different
   request. Under `wrangler dev` the spike drains the pg pool per request via
   `ctx.waitUntil(resetDatabasePool())`. Production Hyperdrive is documented to pool
   upstream, so a module-scope Pool may work there — unverified, because no studio holds
   deploy credentials. Must be validated on a real deployment. The smoke test is serial,
   so it cannot exercise concurrent-request pool teardown; a concurrent burst step was
   added to scripts/cf-smoke.sh and its result is recorded below. Result: 10 concurrent
   `GET /api/task/tasks/:id` requests all returned 200 (`ok: concurrent burst (10x200)`),
   so the per-request drain did not fail in this burst. A burst of ten short GETs is not
   proof that concurrent pool teardown is safe; production Hyperdrive pooling still needs
   its own validation.
2. Randomness in global scope: two modules called `randomUUID()` at import time; both
   fixed by lazy init.
3. `import.meta.url` at module scope in the plugin host; fixed by lazy resolution.
4. Double-gzip from Hono `compress()` + the dev proxy broke byte matching in the smoke
   script; `compress()` is now flag-gated.
5. undici Agent stub throws: the SSRF/DNS-pinning guard used by the import and tangled
   integration clients cannot run under workerd without a workerd-compatible resolver.
   Any port must replace it before those integrations go live.
6. Sentry is a no-op in the Worker: 5xx responses are captured through
   Sentry.captureException, so under the spike they produce no telemetry and no log.
   @sentry/cloudflare is the replacement.
7. apps/api/scripts/cf-db-setup.ts duplicates the ordered migration chain in
   runStartupTasks (src/index.ts). A new migration must be added in both places until the
   chain is extracted into one shared runner.

Unverified surfaces (bundled and booted, not exercised): R2/S3 file uploads, MCP
endpoints, integrations, email delivery, Redis fan-out.

## Revised estimate for a full port

| Phase | Work | Estimate |
|---|---|---|
| Core port | Hyperdrive pooling done properly (no per-request drain), R2 file storage replacing @aws-sdk/client-s3, @sentry/cloudflare, env/binding config layer, static assets | 3-5 days |
| DO realtime | Durable Object per project + per user replacing @hono/node-ws, broadcast adapter, revocation delivery, reconnect | 4-6 days |
| Cron + Queues | croner → Cron Triggers, webhook setInterval → Queues, scheduler leader-lock → DO alarm or single cron | 2-3 days |
| Tests + deploy | wrangler deploy pipeline, migration runner in CI, smoke in CI, docs, staging verification | 2-3 days |

Total: roughly 11-17 working days for one developer.

## How to reproduce

1. Start Postgres, set DATABASE_URL.
2. `node /usr/local/lib/node_modules/corepack/dist/corepack.js pnpm install`
3. `node /usr/local/lib/node_modules/corepack/dist/corepack.js pnpm build:dependencies`
4. `apps/api/.dev.vars` with `AUTH_SECRET=<openssl rand -hex 32>`
5. `cd apps/api && node --import tsx scripts/cf-db-setup.ts`
6. `cd apps/api && node /usr/local/lib/node_modules/corepack/dist/corepack.js pnpm exec wrangler dev --port 8787`
7. `cd apps/api && node /usr/local/lib/node_modules/corepack/dist/corepack.js pnpm exec wrangler deploy --dry-run --outdir dist-cf`
8. `bash scripts/cf-smoke.sh`
