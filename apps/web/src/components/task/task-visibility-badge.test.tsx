import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { TaskVisibilityBadge } from "./task-visibility-badge";

const mocks = vi.hoisted(() => ({
  canReadInternalTasks: vi.fn(),
  isCheckingPermissions: false,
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.isCheckingPermissions = false;
});

describe("TaskVisibilityBadge", () => {
  it("shows the internal badge only for internal tasks", () => {
    mocks.canReadInternalTasks.mockReturnValue(true);
    render(<TaskVisibilityBadge task={{ visibility: "internal" }} />);
    expect(
      screen.getByLabelText("tasks:visibility.internalBadge"),
    ).toBeInTheDocument();

    cleanup();

    render(<TaskVisibilityBadge task={{ visibility: "shared" }} />);
    expect(
      screen.queryByLabelText("tasks:visibility.internalBadge"),
    ).not.toBeInTheDocument();
  });

  it("hides the badge without readInternalTasks, even for internal tasks", () => {
    mocks.canReadInternalTasks.mockReturnValue(false);
    render(<TaskVisibilityBadge task={{ visibility: "internal" }} />);
    expect(
      screen.queryByLabelText("tasks:visibility.internalBadge"),
    ).not.toBeInTheDocument();
  });

  it("hides the badge while permissions are still loading", () => {
    mocks.canReadInternalTasks.mockReturnValue(true);
    mocks.isCheckingPermissions = true;
    render(<TaskVisibilityBadge task={{ visibility: "internal" }} />);
    expect(
      screen.queryByLabelText("tasks:visibility.internalBadge"),
    ).not.toBeInTheDocument();
  });
});
