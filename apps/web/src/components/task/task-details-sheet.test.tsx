import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import TaskDetailsSheet from "./task-details-sheet";

const mocks = vi.hoisted(() => ({
  getTask: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/queries/task/use-get-task", () => ({
  default: (taskId: string) => mocks.getTask(taskId),
}));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  SheetContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("./header/task-sheet-header", () => ({
  TaskSheetHeader: () => <div>task-sheet-header</div>,
}));
vi.mock("./properties/properties-rail", () => ({
  PropertiesRail: () => <div>properties-rail</div>,
}));
vi.mock("./properties/property-chips", () => ({
  PropertyChips: () => <div>property-chips</div>,
}));
vi.mock("./task-delete-dialog", () => ({
  default: () => <div>task-delete-dialog</div>,
}));
vi.mock("./task-details-content", () => ({
  default: () => <div>task-details-content</div>,
}));
vi.mock("./task-shortcuts", () => ({
  TaskShortcuts: () => <div>task-shortcuts</div>,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function renderSheet(taskId = "task-1") {
  return render(
    <TaskDetailsSheet
      taskId={taskId}
      projectId="project-1"
      workspaceId="workspace-1"
      onClose={vi.fn()}
    />,
  );
}

describe("TaskDetailsSheet", () => {
  it("shows a not-found message instead of an empty shell when the task errors", () => {
    mocks.getTask.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    });

    renderSheet();

    expect(screen.getByText("tasks:common.taskNotFound")).toBeInTheDocument();
    expect(
      screen.getByText("tasks:common.taskNotFoundDescription"),
    ).toBeInTheDocument();
    expect(screen.queryByText("task-details-content")).not.toBeInTheDocument();
    expect(screen.queryByText("task-sheet-header")).not.toBeInTheDocument();
  });

  it("does not show a not-found message while the task is still loading", () => {
    mocks.getTask.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
    });

    renderSheet();

    expect(
      screen.queryByText("tasks:common.taskNotFound"),
    ).not.toBeInTheDocument();
  });

  it("renders the task content when the task loads successfully", () => {
    mocks.getTask.mockReturnValue({
      data: { id: "task-1", title: "Task" },
      isLoading: false,
      isError: false,
    });

    renderSheet();

    expect(
      screen.queryByText("tasks:common.taskNotFound"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("task-details-content")).toBeInTheDocument();
    expect(screen.getByText("task-sheet-header")).toBeInTheDocument();
  });
});
