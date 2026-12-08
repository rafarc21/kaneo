import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import CommentInput from "./comment-input";

afterEach(cleanup);

const mocks = vi.hoisted(() => ({
  createComment: vi.fn(),
  canReadInternalComments: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/hooks/mutations/comment/use-create-comment", () => ({
  default: () => ({
    mutateAsync: mocks.createComment,
    isPending: false,
  }),
}));

vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canReadInternalComments: mocks.canReadInternalComments,
  }),
}));

vi.mock("@/components/activity/comment-editor", () => ({
  default: ({
    value,
    onChange,
  }: {
    value: string;
    onChange?: (value: string) => void;
  }) => (
    <textarea
      aria-label="comment"
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  ),
}));

function renderCommentInput() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <CommentInput taskId="task-1" projectId="project-1" />
    </QueryClientProvider>,
  );
}

function typeComment(text: string) {
  fireEvent.change(screen.getByLabelText("comment"), {
    target: { value: text },
  });
}

function submit() {
  fireEvent.click(
    screen.getByRole("button", { name: "activity:comment.submitShortcut" }),
  );
}

describe("CommentInput", () => {
  it("staff composer defaults internal and one click flips to shared", async () => {
    mocks.canReadInternalComments.mockReturnValue(true);
    mocks.createComment.mockResolvedValue({});
    renderCommentInput();

    typeComment("Hello");
    submit();

    expect(mocks.createComment).toHaveBeenLastCalledWith({
      taskId: "task-1",
      comment: "Hello",
      visibility: "internal",
    });

    fireEvent.click(
      screen.getByRole("button", {
        name: "activity:comment.visibility.internal",
      }),
    );

    typeComment("World");
    submit();

    expect(mocks.createComment).toHaveBeenLastCalledWith({
      taskId: "task-1",
      comment: "World",
      visibility: "shared",
    });
  });

  it("client composer has no toggle and sends no visibility", () => {
    mocks.canReadInternalComments.mockReturnValue(false);
    mocks.createComment.mockResolvedValue({});
    renderCommentInput();

    expect(
      screen.queryByRole("button", {
        name: "activity:comment.visibility.internal",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "activity:comment.visibility.shared",
      }),
    ).not.toBeInTheDocument();

    typeComment("Hi there");
    submit();

    expect(mocks.createComment).toHaveBeenLastCalledWith({
      taskId: "task-1",
      comment: "Hi there",
    });
  });
});
