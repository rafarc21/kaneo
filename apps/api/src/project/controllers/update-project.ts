import { and, eq, sql } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import db from "../../database";
import {
  customFieldDefinitionTable,
  projectTable,
} from "../../database/schema";
import type { Visibility } from "../../visibility/visibility";
import {
  findProjectKeyConflict,
  isSameProjectKey,
  projectKeyTakenMessage,
} from "../project-key";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function assertFieldSetting(
  tx: Transaction,
  projectId: string,
  fieldId: string,
  expectedType: "number" | "dropdown",
  settingLabel: string,
) {
  const [field] = await tx
    .select()
    .from(customFieldDefinitionTable)
    .where(eq(customFieldDefinitionTable.id, fieldId))
    .limit(1);

  if (!field || field.projectId !== projectId) {
    throw new HTTPException(400, {
      message: `${settingLabel} field must belong to this project`,
    });
  }

  if (field.type !== expectedType) {
    throw new HTTPException(400, {
      message: `${settingLabel} field must be a ${expectedType.toUpperCase()} custom field on this project`,
    });
  }
}

async function updateProject(
  id: string,
  name: string,
  icon: string,
  slug: string,
  description: string,
  isPublic: boolean,
  workspaceId: string,
  canShare: boolean,
  includeSubtasks?: boolean,
  totalsFieldId?: string | null,
  groupByFieldId?: string | null,
  defaultTaskVisibility?: Visibility,
) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(1524, hashtext(${workspaceId}))`,
    );

    const [existingProject] = await tx
      .select()
      .from(projectTable)
      .where(
        and(eq(projectTable.id, id), eq(projectTable.workspaceId, workspaceId)),
      )
      .for("update");

    if (!existingProject) {
      throw new HTTPException(404, {
        message:
          "Project doesn't exist or doesn't belong to the specified workspace",
      });
    }

    if (isPublic !== existingProject.isPublic && !canShare) {
      throw new HTTPException(403, {
        message:
          "Changing project visibility requires the project:share permission",
      });
    }

    if (!isSameProjectKey(slug, existingProject.slug)) {
      const keyConflict = await findProjectKeyConflict(tx, workspaceId, slug, {
        excludeProjectId: id,
      });
      if (keyConflict) {
        throw new HTTPException(409, {
          message: projectKeyTakenMessage(slug, keyConflict.name),
        });
      }
    }

    if (totalsFieldId) {
      await assertFieldSetting(tx, id, totalsFieldId, "number", "Totals field");
    }

    if (groupByFieldId) {
      await assertFieldSetting(
        tx,
        id,
        groupByFieldId,
        "dropdown",
        "Group by field",
      );
    }

    const [updatedProject] = await tx
      .update(projectTable)
      .set({
        name,
        icon,
        slug,
        description,
        isPublic,
        ...(includeSubtasks === undefined ? {} : { includeSubtasks }),
        ...(totalsFieldId === undefined ? {} : { totalsFieldId }),
        ...(groupByFieldId === undefined ? {} : { groupByFieldId }),
        ...(defaultTaskVisibility === undefined
          ? {}
          : { defaultTaskVisibility }),
      })
      .where(eq(projectTable.id, id))
      .returning();

    return updatedProject;
  });
}

export default updateProject;
