import {
  resetDatabasePool,
  setDatabaseConnectionStringOverride,
} from "../database";
import { createApp } from "../index";
import type { ExecutionContext } from "hono";

type Env = {
  HYPERDRIVE?: { connectionString: string };
};

const { app } = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (connectionString) setDatabaseConnectionStringOverride(connectionString);
    try {
      return await app.fetch(request, env, ctx);
    } finally {
      // workerd forbids I/O on a socket opened during a previous request, so
      // each request gets its own pool. Hyperdrive pools upstream. Cleanup runs
      // detached: fire-and-forget work (events, activity) can still hold a
      // client, and awaiting end() here would hang the response.
      ctx.waitUntil(resetDatabasePool());
    }
  },
};
