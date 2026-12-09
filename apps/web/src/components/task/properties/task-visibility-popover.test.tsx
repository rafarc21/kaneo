import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type Task from "@/types/task";
import { TaskVisibilityPopover } from "./task-visibility-popover";

const mocks = vi.hoisted(() => ({
  canReadInternalTasks: vi.fn(),
  isCheckingPermissions: false,
  updateTaskVisibility: vi.fn(async () => ({
    id: "task-1",
    visibility: "internal",
    cascadedTaskIds: [],
  })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canReadInternalTasks: mocks.canReadInternalTasks,
    isCheckingPermissions: mocks.isCheckingPermissions,
  }),
}));

vi.mock("@/hooks/mutations/task/use-update-task-visibility", () => ({
  useUpdateTaskVisibility: () => ({ mutateAsync: mocks.updateTaskVisibility }),
}));

vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn() } }));

function createWrapper() {
  const queryClient = new QueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

const task = {
  id: "task-1",
  title: "Task",
  projectId: "project-1",
  visibility: "shared",
} as Task;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.isCheckingPermissions = false;
});

describe("TaskVisibilityPopover", () => {
  it("hides the visibility toggle without readInternalTasks", () => {
    mocks.canReadInternalTasks.mockReturnValue(false);
    render(
      <TaskVisibilityPopover task={task}>
        <button type="button">trigger</button>
      </TaskVisibilityPopover>,
      { wrapper: createWrapper() },
    );
    expect(screen.queryByText("trigger")).not.toBeInTheDocument();
  });

  it("hides the toggle while permissions are loading", () => {
    mocks.canReadInternalTasks.mockReturnValue(true);
    mocks.isCheckingPermissions = true;
    render(
      <TaskVisibilityPopover task={task}>
        <button type="button">trigger</button>
      </TaskVisibilityPopover>,
      { wrapper: createWrapper() },
    );
    expect(screen.queryByText("trigger")).not.toBeInTheDocument();
  });

  it("shows the toggle and flips visibility to internal", async () => {
    mocks.canReadInternalTasks.mockReturnValue(true);
    render(
      <TaskVisibilityPopover task={task}>
        <button type="button">trigger</button>
      </TaskVisibilityPopover>,
      { wrapper: createWrapper() },
    );
    fireEvent.click(screen.getByText("trigger"));
    fireEvent.click(await screen.findByText("tasks:visibility.internal"));
    await vi.waitFor(() =>
      expect(mocks.updateTaskVisibility).toHaveBeenCalledWith({
        task,
        visibility: "internal",
      }),
    );
  });
});
