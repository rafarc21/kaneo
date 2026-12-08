import db from "../../database";
import type { Visibility } from "../../visibility/visibility";
import { insertProject } from "./insert-project";

async function createProject(
  workspaceId: string,
  name: string,
  icon: string,
  slug: string,
  userId: string,
  defaultTaskVisibility?: Visibility,
) {
  return db.transaction((tx) =>
    insertProject(tx, {
      workspaceId,
      name,
      icon,
      slug,
      userId,
      defaultTaskVisibility,
    }),
  );
}

export default createProject;
