import { config } from "dotenv-mono";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  accountTableRelations,
  activityTableRelations,
  apikeyTableRelations,
  assetTableRelations,
  columnTableRelations,
  commentTableRelations,
  customFieldDefinitionTableRelations,
  customFieldValueTableRelations,
  externalLinkTableRelations,
  githubIntegrationTableRelations,
  integrationTableRelations,
  invitationTableRelations,
  labelTableRelations,
  notificationTableRelations,
  projectTableRelations,
  sessionTableRelations,
  taskRelationTableRelations,
  taskReminderSentTableRelations,
  taskTableRelations,
  teamMemberTableRelations,
  teamTableRelations,
  timeEntryTableRelations,
  userNotificationPreferenceTableRelations,
  userNotificationWorkspaceProjectTableRelations,
  userNotificationWorkspaceRuleTableRelations,
  userTableRelations,
  verificationTableRelations,
  workflowRuleTableRelations,
  workspaceRoleTableRelations,
  workspaceTableRelations,
  workspaceUserTableRelations,
} from "./relations";
import { resolveDatabaseConfig } from "./resolve-database-url";
import {
  dataMigrationTable,
  storageCleanupTable,
  accountTable,
  activityTable,
  adminAuditLogTable,
  instanceRoleTable,
  instanceSettingsTable,
  instanceWebhookTable,
  instanceWebhookDeliveryTable,
  apikeyTable,
  assetTable,
  billingEventTable,
  billingReminderSentTable,
  calendarFeedTable,
  columnTable,
  commentTable,
  customFieldDefinitionTable,
  customFieldValueTable,
  deviceCodeTable,
  externalLinkTable,
  githubImportTable,
  tangledIntegrationStateTable,
  tangledTaskOwnershipTable,
  githubIntegrationTable,
  importRunTable,
  integrationTable,
  invitationTable,
  jobLeaseTable,
  labelDeletionTable,
  labelTable,
  mcpOauthStateTable,
  notificationTable,
  pluginStorageTable,
  projectTable,
  sessionTable,
  taskRelationTable,
  taskReminderSentTable,
  taskTable,
  teamMemberTable,
  teamTable,
  timeEntryTable,
  trialGrantTable,
  userAvatarTable,
  userNotificationPreferenceTable,
  userNotificationWorkspaceProjectTable,
  userNotificationWorkspaceRuleTable,
  userTable,
  verificationTable,
  workflowRuleTable,
  workspaceBillingTable,
  workspacePluginTable,
  workspaceRoleTable,
  workspaceMemberAccessTable,
  workspaceMemberProjectTable,
  workspaceTable,
  workspaceUserTable,
} from "./schema";

config();

export const schema = {
  dataMigrationTable,
  storageCleanupTable,
  accountTable,
  adminAuditLogTable,
  instanceRoleTable,
  instanceSettingsTable,
  instanceWebhookTable,
  instanceWebhookDeliveryTable,
  assetTable,
  activityTable,
  apikeyTable,
  billingReminderSentTable,
  billingEventTable,
  calendarFeedTable,
  workspaceBillingTable,
  columnTable,
  commentTable,
  deviceCodeTable,
  externalLinkTable,
  githubIntegrationTable,
  githubImportTable,
  tangledIntegrationStateTable,
  tangledTaskOwnershipTable,
  importRunTable,
  integrationTable,
  invitationTable,
  jobLeaseTable,
  labelDeletionTable,
  labelTable,
  mcpOauthStateTable,
  notificationTable,
  pluginStorageTable,
  projectTable,
  sessionTable,
  taskRelationTable,
  taskReminderSentTable,
  taskTable,
  teamMemberTable,
  teamTable,
  timeEntryTable,
  trialGrantTable,
  userTable,
  userAvatarTable,
  userNotificationPreferenceTable,
  userNotificationWorkspaceProjectTable,
  userNotificationWorkspaceRuleTable,
  verificationTable,
  workflowRuleTable,
  workspacePluginTable,
  workspaceRoleTable,
  workspaceMemberAccessTable,
  workspaceMemberProjectTable,
  workspaceTable,
  workspaceUserTable,
  accountTableRelations,
  assetTableRelations,
  activityTableRelations,
  apikeyTableRelations,
  columnTableRelations,
  commentTableRelations,
  externalLinkTableRelations,
  githubIntegrationTableRelations,
  integrationTableRelations,
  invitationTableRelations,
  labelTableRelations,
  notificationTableRelations,
  projectTableRelations,
  sessionTableRelations,
  taskRelationTableRelations,
  taskReminderSentTableRelations,
  taskTableRelations,
  teamMemberTableRelations,
  teamTableRelations,
  timeEntryTableRelations,
  userTableRelations,
  userNotificationPreferenceTableRelations,
  userNotificationWorkspaceProjectTableRelations,
  userNotificationWorkspaceRuleTableRelations,
  verificationTableRelations,
  workflowRuleTableRelations,
  workspaceRoleTableRelations,
  workspaceTableRelations,
  workspaceUserTableRelations,
  customFieldDefinitionTable,
  customFieldValueTable,
  customFieldDefinitionTableRelations,
  customFieldValueTableRelations,
};

type DatabaseInstance = ReturnType<typeof drizzle<typeof schema>>;

let pool: Pool | undefined;
let dbInstance: DatabaseInstance | undefined;
let connectionStringOverride: string | undefined;

/** The Worker entry injects the Hyperdrive connection string per request. */
export function setDatabaseConnectionStringOverride(value: string): void {
  connectionStringOverride = value;
}

export function getDatabasePool(): Pool {
  if (!pool) {
    const config = resolveDatabaseConfig();
    pool = new Pool({
      connectionString: connectionStringOverride ?? config.connectionString,
      // Fail fast when Railway's internal network is slow rather than hanging
      // indefinitely and blocking every API request.
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      max: config.poolMax,
    });
  }

  return pool;
}

export function getDatabase(): DatabaseInstance {
  if (!dbInstance) {
    dbInstance = drizzle(getDatabasePool(), {
      schema,
    });
  }

  return dbInstance;
}

/**
 * Closes the pooled sockets and forgets the singleton. workerd rejects I/O on
 * a socket opened during a different request, so the Worker drains the pool
 * after each request and lets Hyperdrive pool the real connections upstream.
 */
export async function resetDatabasePool(): Promise<void> {
  const current = pool;
  pool = undefined;
  dbInstance = undefined;
  if (current) {
    await current.end().catch(() => {});
  }
}

const db = new Proxy({} as DatabaseInstance, {
  get(_target, property, receiver) {
    const value = Reflect.get(getDatabase(), property, receiver);

    if (typeof value === "function") {
      return value.bind(getDatabase());
    }

    return value;
  },
});

export default db;
