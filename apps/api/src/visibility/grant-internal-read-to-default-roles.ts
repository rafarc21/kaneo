import { eq, sql } from "drizzle-orm";
import db, { schema } from "../database";

const COMPLETION_ID = "visibility-default-roles-v1";
const PATCHED_ROLES = new Set(["member", "admin"]);

/**
 * One-time backfill: stored `workspace_role` rows for the built-in
 * member/admin roles predate the `task:read_internal` and `comment`
 * permissions (Task 1 of the hidden-items plan). New installs get both via
 * the role defaults seeded at workspace creation, but existing installs'
 * stored role JSON needs patching so their members/admins keep seeing
 * internal tasks and comments after this release. `owner` is not a stored
 * row and `viewer`/custom roles are intentionally left untouched.
 *
 * Idempotent via the same advisory-lock + `data_migration` marker pattern as
 * `migrateColumns` (see `apps/api/src/migrations/column-migration.ts`).
 */
export async function grantInternalReadToDefaultRoles(
  database: typeof db = db,
): Promise<number> {
  return database.transaction(async (coordinator) => {
    await coordinator.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${COMPLETION_ID}))`,
    );
    const markers = await coordinator
      .select({ id: schema.dataMigrationTable.id })
      .from(schema.dataMigrationTable);
    if (markers.some((marker) => marker.id === COMPLETION_ID)) return 0;

    const rows = await coordinator
      .select({
        id: schema.workspaceRoleTable.id,
        role: schema.workspaceRoleTable.role,
        permission: schema.workspaceRoleTable.permission,
      })
      .from(schema.workspaceRoleTable);

    let changed = 0;
    for (const row of rows) {
      if (!PATCHED_ROLES.has(row.role)) continue;

      let permission: Record<string, unknown>;
      try {
        permission = JSON.parse(row.permission);
        if (!permission || typeof permission !== "object")
          throw new Error("Invalid permission payload");
      } catch {
        console.error(
          `Skipping workspace_role row ${row.id} with unparsable permission JSON`,
        );
        continue;
      }

      const task = Array.isArray(permission.task) ? permission.task : [];
      permission.task = task.includes("read_internal")
        ? task
        : [...task, "read_internal"];
      permission.comment = ["create", "read_internal"];

      await coordinator
        .update(schema.workspaceRoleTable)
        .set({ permission: JSON.stringify(permission) })
        .where(eq(schema.workspaceRoleTable.id, row.id));
      changed++;
    }

    await coordinator
      .insert(schema.dataMigrationTable)
      .values({ id: COMPLETION_ID });
    return changed;
  });
}
