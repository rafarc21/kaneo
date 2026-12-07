import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import db, { schema } from "../../apps/api/src/database";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

beforeEach(resetTestDatabase);

async function putProject(projectId: string, body: Record<string, unknown>) {
  const { app } = createApp();
  return app.request(`/api/project/${projectId}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function storedDefaultTaskVisibility(projectId: string) {
  const [row] = await db
    .select({
      defaultTaskVisibility: schema.projectTable.defaultTaskVisibility,
    })
    .from(schema.projectTable)
    .where(eq(schema.projectTable.id, projectId));
  return row?.defaultTaskVisibility;
}

describe("project default task visibility", () => {
  it("new project defaults to internal", async () => {
    const member = await createWorkspaceMember({ role: "member" });
    mockAuthenticatedSession(member.user);
    const { app } = createApp();

    const response = await app.request("/api/project", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceId: member.workspace.id,
        name: "Default Visibility Project",
        icon: "Folder",
        slug: "default-visibility",
      }),
    });

    expect(response.status).toBe(200);
    const payload =
      (await response.json()) as typeof schema.projectTable.$inferSelect;
    expect(payload.defaultTaskVisibility).toBe("internal");
  });

  it("staff with task:read_internal sets the default to shared", async () => {
    // "admin" holds both project:update and task:read_internal by default;
    // plain "member" lacks project:update, so it can't reach this route at
    // all regardless of the visibility check this test targets.
    const member = await createWorkspaceMember({ role: "admin" });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    mockAuthenticatedSession(member.user);

    const response = await putProject(project.id, {
      name: project.name,
      icon: project.icon ?? "Layout",
      slug: project.slug,
      description: project.description ?? "",
      isPublic: project.isPublic ?? false,
      defaultTaskVisibility: "shared",
    });

    expect(response.status).toBe(200);
    const payload =
      (await response.json()) as typeof schema.projectTable.$inferSelect;
    expect(payload.defaultTaskVisibility).toBe("shared");
    expect(await storedDefaultTaskVisibility(project.id)).toBe("shared");
  });

  it("a role with project:update but no task:read_internal cannot change the default", async () => {
    const member = await createWorkspaceMember({ role: "limited" });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: member.workspace.id,
      role: "limited",
      permission: JSON.stringify({ project: ["read", "update"] }),
    });
    mockAuthenticatedSession(member.user);

    const before = await storedDefaultTaskVisibility(project.id);
    expect(before).toBe("internal");

    const response = await putProject(project.id, {
      name: project.name,
      icon: project.icon ?? "Layout",
      slug: project.slug,
      description: project.description ?? "",
      isPublic: project.isPublic ?? false,
      defaultTaskVisibility: "shared",
    });

    expect(response.status).toBe(403);
    expect(await storedDefaultTaskVisibility(project.id)).toBe(before);
  });

  it("allows an unrelated update without task:read_internal when the default is unchanged", async () => {
    const member = await createWorkspaceMember({ role: "limited" });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    await db.insert(schema.workspaceRoleTable).values({
      workspaceId: member.workspace.id,
      role: "limited",
      permission: JSON.stringify({ project: ["read", "update"] }),
    });
    mockAuthenticatedSession(member.user);

    const response = await putProject(project.id, {
      name: "Renamed",
      icon: project.icon ?? "Layout",
      slug: project.slug,
      description: project.description ?? "",
      isPublic: project.isPublic ?? false,
    });

    expect(response.status).toBe(200);
    expect(await storedDefaultTaskVisibility(project.id)).toBe("internal");
  });
});
