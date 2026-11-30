/**
 * Applies the schema and the data migrations the Node entry normally runs at
 * boot. The Worker must never migrate, so this runs once from Node.
 */
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { sql } from "drizzle-orm";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getDatabase } from "../src/database";
import { migrateWorkspaceUserEmail } from "../src/utils/migrate-workspace-user-email";
import { migrateSessionColumn } from "../src/utils/migrate-session-column";
import { migrateApiKeyReferenceId } from "../src/utils/migrate-apikey-reference-id";
import { migrateNotificationPreferencesSchema } from "../src/utils/migrate-notification-preferences-schema";
import { migrateGitHubIntegration } from "../src/plugins/github/migration";
import { migrateColumns } from "../src/migrations/column-migration";
import { seedDefaultWorkspaceRoles } from "../src/utils/seed-default-workspace-roles";

const currentDir = dirname(fileURLToPath(import.meta.url));

async function main() {
  await getDatabase().execute(sql`SELECT 1`);
  await migrateWorkspaceUserEmail();
  await migrateSessionColumn();
  await migrate(getDatabase(), {
    migrationsFolder: `${currentDir}/../drizzle`,
  });
  await migrateApiKeyReferenceId();
  await migrateNotificationPreferencesSchema();
  await migrateGitHubIntegration();
  await migrateColumns();
  await seedDefaultWorkspaceRoles();
  console.log("cf-db-setup: done");
  process.exit(0);
}

main().catch((error) => {
  console.error("cf-db-setup failed", error);
  process.exit(1);
});
