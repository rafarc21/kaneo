# Spike report: Kaneo API on the Workers runtime

PR: https://github.com/rafarc21/kaneo-cloudflare/pull/3

## Verdict

GO. The unmodified Hono app (`createApp()`) runs under workerd via `wrangler dev`, backed
by Postgres through a Hyperdrive binding; the curl smoke test passes end to end.
WebSockets, Redis fan-out, cron, webhooks, plugins and startup migrations are stubbed or skipped, each with a planned replacement.

## Smoke tail (exit 0)

```
== sign-up ==
{"token":"<redacted-session-token>","user":{"name":"Spike User","email":"spike-1796042824@example.com","emailVerified":false,"image":null,"createdAt":"2026-11-30T12:47:04.246Z","updatedAt":"2026-11-30T12:47:04.246Z","isAnonymous":false,"role":"user","banned":false,"banReason":null,"banExpires":null,"locale":null,"id":"pcXblReQYApBJpRMqqawUF3PWWnDgbDv"}}ok: sign-up
...
{"data":{"id":"cymbnq0j4ttcbmcjdlye9qz5","name":"Spike Project","slug":"SPK","icon":"🚀","description":null,"descriptionDeferred":false,"isPublic":false,"includeSubtasks":true,"workspaceId":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","backgroundVersion":null,"columns":[{"id":"to-do","slug":"to-do","name":"To Do","position":0,"icon":null,"isFinal":false,"tasks":[{"id":"t1e6xzewo181sz3u9wiz0okm","isSubtask":false,"title":"Spike task","number":1,"description":"created by cf-smoke","descriptionDeferred":false,"status":"to-do","priority":"low","startDate":null,"dueDate":null,"recurrence":null,"position":1,"createdAt":"2026-11-30T12:47:04.530Z","userId":null,"assigneeName":null,"assigneeId":null,"assigneeImage":null,"projectId":"cymbnq0j4ttcbmcjdlye9qz5","subtaskCounts":{"completed":0,"total":0},"labels":[],"externalLinks":[]}]},{"id":"in-progress","slug":"in-progress","name":"In Progress","position":1,"icon":null,"isFinal":false,"tasks":[]},{"id":"in-review","slug":"in-review","name":"In Review","position":2,"icon":null,"isFinal":false,"tasks":[]},{"id":"done","slug":"done","name":"Done","position":3,"icon":null,"isFinal":true,"tasks":[]}],"archivedTasks":[],"plannedTasks":[]},"pagination":{"total":1,"page":1,"pageSize":50,"totalPages":1,"relatedPage":1,"relatedPageSize":100,"relatedTotalPages":1}}
ok: list tasks
== concurrent burst ==
ok: concurrent burst (10x200)
SMOKE PASSED
```

## Bundle numbers

- raw: 19,969,477 bytes (`ls -l dist-cf/worker.js`; wrangler: 19,501.44 KiB)
- gzip: 3,874,527 bytes (`gzip -c dist-cf/worker.js | wc -c`; wrangler: 3,778.09 KiB), ~37% of the 10 MB paid limit

## Stubs (wrangler `alias` in `apps/api/wrangler.jsonc`)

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

## Blockers

1. Cross-request socket reuse: workerd rejects I/O on a socket opened in a prior request;
   the spike drains the pg pool per request (`ctx.waitUntil(resetDatabasePool())`). A burst
   of 10 concurrent GETs all returned 200, so the drain did not fail in this burst; ten short
   GETs are not proof concurrent pool teardown is safe. Production Hyperdrive still needs its own validation.
2. Randomness in global scope: two modules called `randomUUID()` at import; fixed by lazy init.
3. `import.meta.url` at module scope in the plugin host; fixed by lazy resolution.
4. Double-gzip from `compress()` + dev proxy broke byte matching; `compress()` flag-gated.
5. undici Agent stub throws: the SSRF/DNS-pinning guard cannot run under workerd without a
   workerd-compatible resolver; any port must replace it before those integrations go live.
6. Sentry is a no-op in the Worker: 5xx captures produce no telemetry and no log;
   @sentry/cloudflare is the replacement.
7. `apps/api/scripts/cf-db-setup.ts` duplicates the ordered migration chain in
   `runStartupTasks`; a new migration must be added in both places until it is extracted into one runner.

## Estimate for a full port

| Phase | Work | Estimate |
|---|---|---|
| Core port | Hyperdrive pooling (no per-request drain), R2 storage replacing @aws-sdk/client-s3, @sentry/cloudflare, env/binding config, static assets | 3-5 days |
| DO realtime | Durable Object per project + per user replacing @hono/node-ws, broadcast adapter, revocation delivery, reconnect | 4-6 days |
| Cron + Queues | croner → Cron Triggers, webhook setInterval → Queues, leader-lock → DO alarm or single cron | 2-3 days |
| Tests + deploy | deploy pipeline, migration runner in CI, smoke in CI, docs, staging verification | 2-3 days |

Total: roughly 11-17 working days for one developer.