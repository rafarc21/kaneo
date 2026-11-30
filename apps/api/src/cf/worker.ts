import { setDatabaseConnectionStringOverride } from "../database";
import { createApp } from "../index";

type Env = {
  HYPERDRIVE?: { connectionString: string };
};

const { app } = createApp();

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const connectionString = env.HYPERDRIVE?.connectionString;
    if (connectionString) setDatabaseConnectionStringOverride(connectionString);
    return app.fetch(request, env, ctx);
  },
};
