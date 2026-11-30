# Spike report: Kaneo API on the Workers runtime

PR: pending

## Verdict

GO with work. The unmodified Hono app (`createApp()`) boots under workerd via
`wrangler dev`, backed by Postgres through a Hyperdrive binding, and the curl smoke test
passes end to end. WebSockets, Redis fan-out, cron, the webhook worker, plugin loading and
startup migrations are stubbed or skipped, each with a planned replacement.

## Smoke tail (verbatim, exit 0)

```
== list tasks ==
{"data":{"id":"cymbnq0j4ttcbmcjdlye9qz5","name":"Spike Project","slug":"SPK","icon":"🚀","description":null,"descriptionDeferred":false,"isPublic":false,"includeSubtasks":true,"workspaceId":"hz9k1sPs4OVgbMbtXzjdH7y733Ta2A93","backgroundVersion":null,"columns":[{"id":"to-do","slug":"to-do","name":"To Do","position":0,"icon":null,"isFinal":false,"tasks":[{"id":"t1e6xzewo181sz3u9wiz0okm","isSubtask":false,"title":"Spike task","number":1,"description":"created by cf-smoke","descriptionDeferred":false,"status":"to-do","priority":"low","startDate":null,"dueDate":null,"recurrence":null,"position":1,"createdAt":"2026-11-30T12:47:04.530Z","userId":null,"assigneeName":null,"assigneeId":null,"assigneeImage":null,"projectId":"cymbnq0j4ttcbmcjdlye9qz5","subtaskCounts":{"completed":0,"total":0},"labels":[],"externalLinks":[]}]},{"id":"in-progress","slug":"in-progress","name":"In Progress","position":1,"icon":null,"isFinal":false,"tasks":[]},{"id":"in-review","slug":"in-review","name":"In Review","position":2,"icon":null,"isFinal":false,"tasks":[]},{"id":"done","slug":"done","name":"Done","position":3,"icon":null,"isFinal":true,"tasks":[]}],"archivedTasks":[],"plannedTasks":[]},"pagination":{"total":1,"page":1,"pageSize":50,"totalPages":1,"relatedPage":1,"relatedPageSize":100,"relatedTotalPages":1}}
ok: list tasks
SMOKE PASSED
```

## Bundle numbers

- raw: 19,969,223 bytes (`dist-cf/worker.js`; wrangler: 19,501.19 KiB)
- gzip: 3,874,449 bytes (wrangler: 3,778.03 KiB), ~37% of the 10 MB paid limit
- top contributors: i18n translation JSON 24.9%, creem 6.3%, zod 5.2%, react-email 4.3%,
  better-auth 4.1%, nodemailer 3.5%, kysely 3.4%, @modelcontextprotocol/core-internal 3.0%,
  react-dom 2.8%, drizzle-orm ~2.4%, @aws-sdk/client-s3 ~1.0%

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
| src/cf/stubs/undici.ts | undici | global fetch passthrough, no-op Agent |

Also skipped in the Worker: `runStartupTasks()` (migrations, data migrations, plugin host,
scheduler, websocket adapter) and `startWebhookWorker()`. `hono/compress()` skipped under
the CF flag (dev proxy double-gzips).

## Blockers

1. Cross-request socket reuse: workerd rejects I/O on a socket opened in a prior request;
   the spike drains the pg pool per request (`ctx.waitUntil(resetDatabasePool())`). Prod
   Hyperdrive pools upstream, so a module-scope Pool may work there — unverified, no deploy
   credentials in any studio. Must be validated on a real deployment.
2. Randomness in global scope: two modules called `randomUUID()` at import; fixed by lazy init.
3. `import.meta.url` at module scope in the plugin host; fixed by lazy resolution.
4. Double-gzip from `compress()` + dev proxy broke byte matching; `compress()` flag-gated.

Unverified surfaces (bundled, not exercised): R2/S3 uploads, MCP endpoints, integrations,
email delivery, Redis fan-out.

## Estimate for a full port

| Phase | Work | Estimate |
|---|---|---|
| Core port | Hyperdrive pooling (no per-request drain), R2 storage replacing @aws-sdk/client-s3, @sentry/cloudflare, env/binding config, static assets | 3-5 days |
| DO realtime | Durable Object per project + per user replacing @hono/node-ws, broadcast adapter, revocation delivery, reconnect | 4-6 days |
| Cron + Queues | croner → Cron Triggers, webhook setInterval → Queues, leader-lock → DO alarm or single cron | 2-3 days |
| Tests + deploy | deploy pipeline, migration runner in CI, smoke in CI, docs, staging verification | 2-3 days |

Total: roughly 11-17 working days for one developer.

Full detail: `docs/cloudflare/SPIKE.md`.
