import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { TaskActivity } from "./task-activity";

const mocks = vi.hoisted(() => ({
  canCreateComments: vi.fn(),
  canUpdateTasks: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/components/providers/auth-provider/hooks/use-auth", () => ({
  default: () => ({ user: { id: "user-1" } }),
}));
vi.mock("@/hooks/queries/activity/use-get-activities-by-task-id", () => ({
  default: () => ({ data: [] }),
}));
vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canCreateComments: mocks.canCreateComments,
    canUpdateTasks: mocks.canUpdateTasks,
  }),
}));
vi.mock("@/components/activity", () => ({ default: () => null }));
vi.mock("@/components/activity/comment-input", () => ({
  default: () => <div>comment-input</div>,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function renderActivity() {
  return render(<TaskActivity taskId="task-1" projectId="project-1" />);
}

describe("TaskActivity", () => {
  it("does not render the comment composer when the user lacks both permissions", () => {
    mocks.canCreateComments.mockReturnValue(false);
    mocks.canUpdateTasks.mockReturnValue(false);

    renderActivity();

    expect(screen.queryByText("comment-input")).not.toBeInTheDocument();
  });

  it("renders the comment composer when the user can create comments", () => {
    mocks.canCreateComments.mockReturnValue(true);
    mocks.canUpdateTasks.mockReturnValue(false);

    renderActivity();

    expect(screen.getByText("comment-input")).toBeInTheDocument();
  });

  it("renders the comment composer when the user can update tasks", () => {
    mocks.canCreateComments.mockReturnValue(false);
    mocks.canUpdateTasks.mockReturnValue(true);

    renderActivity();

    expect(screen.getByText("comment-input")).toBeInTheDocument();
  });
});
