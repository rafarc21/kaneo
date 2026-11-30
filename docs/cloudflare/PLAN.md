# Plan: Kaneo API on Workers runtime — spike (issue #1)

## Scope
Spike. Throwaway code, GO/NO-GO verdict is the deliverable. Target: Workers Paid, Hyperdrive+Neon, R2, DO, Cron+Queues.

## Design
- New code lives in `apps/api/src/cf/` + `apps/api/wrangler.jsonc`. Minimal edits to upstream files, all behind one flag.
- Flag: `KANEO_CF_RUNTIME=1` (wrangler var), read via `apps/api/src/cf/runtime.ts` `isCfRuntime()`.
- Entry: `apps/api/src/cf/worker.ts` exports `{ fetch }`. Reuses `createApp()` from `src/index.ts`.
- DB: existing `pg` Pool + `drizzle-orm/node-postgres` unchanged. `getDatabasePool()` gains a setter for the connection string; cf entry injects `env.HYPERDRIVE.connectionString` (local dev: Hyperdrive `localConnectionString`).
- Migrations: NOT at boot. `apps/api/scripts/cf-db-setup.ts` runs drizzle migrate + the data migrations via tsx (Node side).
- Stubs (behind flag, never deleted): node-ws upgrade (501), scheduler, webhook worker, Sentry init/capture, plugin host load, plugin asset fs serving, Redis adapter init.

## Steps
1. Local Postgres, deps installed (done: PG14 on 127.0.0.1:5432, kaneo/kaneo).
2. cf entry + wrangler.jsonc (nodejs_compat, Hyperdrive binding).
3. Stubs behind flag; list every one.
4. DB setup script; run it.
5. `wrangler dev` + `scripts/cf-smoke.sh`: sign-up, sign-in, workspace, project, task, list tasks.
6. Bundle: `wrangler deploy --dry-run --outdir dist-cf`, gzip size, limit 10 MB.
7. SPIKE.md verdict + report.

## Verification
- `scripts/cf-smoke.sh` exits 0 against wrangler dev.
- Bundle gzip < 10 MB.
- Targeted checks only. No full suite.

## Risks
- Sentry bundle weight; ioredis/croner bundling under workerd; better-auth on workerd; bcryptjs cost.
- Blocker >45 min: record in SPIKE.md, continue. NO-GO with evidence is valid.
