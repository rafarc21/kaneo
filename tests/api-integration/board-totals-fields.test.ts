import { beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../../apps/api/src/index";
import { mockAuthenticatedSession } from "./helpers/auth";
import { resetTestDatabase } from "./helpers/database";
import {
  createProjectFixture,
  createWorkspaceMember,
} from "./helpers/fixtures";

describe("API integration: board endpoint exposes column-totals settings", () => {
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

  it("includes totalsFieldId and groupByFieldId in the board response data after they're set", async () => {
    const { app, project } = await createFixture();
    const numberField = await createField(app, project.id, {
      name: "Score",
      type: "number",
    });
    const dropdownField = await createField(app, project.id, {
      name: "Currency",
      type: "dropdown",
      options: ["USD", "BRL"],
    });

    const updateResponse = await app.request(`/api/project/${project.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Integration Project",
        icon: "Folder",
        slug: project.slug,
        description: "",
        isPublic: false,
        totalsFieldId: numberField.id,
        groupByFieldId: dropdownField.id,
      }),
    });
    expect(updateResponse.status, await updateResponse.text()).toBe(200);

    const boardResponse = await app.request(`/api/task/tasks/${project.id}`);
    const boardBody = await boardResponse.text();

    expect(boardResponse.status, boardBody).toBe(200);
    expect(JSON.parse(boardBody).data).toMatchObject({
      totalsFieldId: numberField.id,
      groupByFieldId: dropdownField.id,
    });
  });
});
