import { sql } from "drizzle-orm";
import type { DbOrTx } from "../project-access/db-or-tx";

// Recursive CTE over subtask relations, not just direct children. The `path`
// array (and `NOT tr.target_task_id = ANY(d.path)` guard) stops a malformed
// cycle in the relation graph from looping forever: each step may only visit
// a task id it has not already visited on this branch.
export async function listSubtaskDescendantIds(
  tx: DbOrTx,
  taskId: string,
): Promise<string[]> {
  const result = await tx.execute(sql`
    WITH RECURSIVE descendants AS (
      SELECT target_task_id AS id, ARRAY[source_task_id, target_task_id] AS path
      FROM task_relation
      WHERE relation_type = 'subtask' AND source_task_id = ${taskId}
      UNION
      SELECT tr.target_task_id, d.path || tr.target_task_id
      FROM task_relation tr
      JOIN descendants d ON tr.source_task_id = d.id
      WHERE tr.relation_type = 'subtask'
        AND NOT (tr.target_task_id = ANY(d.path))
    )
    SELECT DISTINCT id FROM descendants
  `);

  return result.rows.map((row) => (row as { id: string }).id);
}
