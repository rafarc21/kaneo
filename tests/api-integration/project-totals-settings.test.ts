import { beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

describe("API integration: project column-totals settings", () => {
  beforeEach(async () => {
    await resetTestDatabase();
  });

  async function createFixture() {
    const member = await createWorkspaceMember({ role: "admin" });
    const { project } = await createProjectFixture({
      workspaceId: member.workspace.id,
    });
    mockAuthenticatedSession(member.user);
    const { app } = createApp();
    return { member, project, app };
  }

  async function createField(
    app: ReturnType<typeof createApp>["app"],
    projectId: string,
    overrides: Partial<{
      name: string;
      type: string;
      required: boolean;
      options: string[];
    }>,
  ) {
    const response = await app.request("/api/custom-field", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        name: overrides.name ?? "Field",
        type: overrides.type ?? "text",
        required: overrides.required ?? false,
        ...(overrides.options ? { options: overrides.options } : {}),
      }),
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    return JSON.parse(body);
  }

  function updateProject(
    app: ReturnType<typeof createApp>["app"],
    projectId: string,
    body: Record<string, unknown>,
  ) {
    return app.request(`/api/project/${projectId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Integration Project",
        icon: "Folder",
        slug: "integration-project",
        description: "",
        isPublic: false,
        ...body,
      }),
    });
  }

  it("sets totalsFieldId to a NUMBER field on the same project", async () => {
    const { app, project } = await createFixture();
    const numberField = await createField(app, project.id, {
      name: "Score",
      type: "number",
    });

    const response = await updateProject(app, project.id, {
      slug: project.slug,
      totalsFieldId: numberField.id,
    });
    const body = await response.text();

    expect(response.status, body).toBe(200);
    expect(JSON.parse(body)).toMatchObject({
      totalsFieldId: numberField.id,
    });
  });

  it("rejects totalsFieldId pointing at a field from another project", async () => {
    const { app, project, member } = await createFixture();
    const other = await createWorkspaceMember({ role: "admin" });
    const { project: otherProject } = await createProjectFixture({
      workspaceId: other.workspace.id,
    });
    mockAuthenticatedSession(other.user);
    const otherField = await createField(app, otherProject.id, {
      name: "Score",
      type: "number",
    });
    mockAuthenticatedSession(member.user);

    const response = await updateProject(app, project.id, {
      slug: project.slug,
      totalsFieldId: otherField.id,
    });
    const body = await response.text();

    expect(response.status, body).toBe(400);
  });

  it("rejects totalsFieldId pointing at a non-number field", async () => {
    const { app, project } = await createFixture();
    const textField = await createField(app, project.id, {
      name: "Notes",
      type: "text",
    });

    const response = await updateProject(app, project.id, {
      slug: project.slug,
      totalsFieldId: textField.id,
    });
    const body = await response.text();

    expect(response.status, body).toBe(400);
  });

  it("sets groupByFieldId to a DROPDOWN field on the same project", async () => {
    const { app, project } = await createFixture();
    const dropdownField = await createField(app, project.id, {
      name: "Currency",
      type: "dropdown",
      options: ["USD", "BRL"],
    });

    const response = await updateProject(app, project.id, {
      slug: project.slug,
      groupByFieldId: dropdownField.id,
    });
    const body = await response.text();

    expect(response.status, body).toBe(200);
    expect(JSON.parse(body)).toMatchObject({
      groupByFieldId: dropdownField.id,
    });
  });

  it("rejects groupByFieldId pointing at a non-dropdown field", async () => {
    const { app, project } = await createFixture();
    const numberField = await createField(app, project.id, {
      name: "Score",
      type: "number",
    });

    const response = await updateProject(app, project.id, {
      slug: project.slug,
      groupByFieldId: numberField.id,
    });
    const body = await response.text();

    expect(response.status, body).toBe(400);
  });

  it("clears a previously-set totalsFieldId when set to null", async () => {
    const { app, project } = await createFixture();
    const numberField = await createField(app, project.id, {
      name: "Score",
      type: "number",
    });

    const setResponse = await updateProject(app, project.id, {
      slug: project.slug,
      totalsFieldId: numberField.id,
    });
    expect(setResponse.status, await setResponse.text()).toBe(200);

    const clearResponse = await updateProject(app, project.id, {
      slug: project.slug,
      totalsFieldId: null,
    });
    const clearBody = await clearResponse.text();

    expect(clearResponse.status, clearBody).toBe(200);
    expect(JSON.parse(clearBody)).toMatchObject({ totalsFieldId: null });
  });
});
