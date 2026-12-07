import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ProjectWithTasks } from "@/types/project";
import { ColumnHeader } from "./column-header";

type MockCustomFieldValue = {
  taskId: string;
  fieldId: string;
  value: string | null;
  fieldType: string;
};

const m = vi.hoisted(() => ({
  archive: {} as {
    onConfirm?: () => void;
    disabled?: boolean;
    taskCount?: number;
  },
  mutate: vi.fn(),
  project: {} as {
    totalsFieldId?: string | null;
    groupByFieldId?: string | null;
  },
  fields: [] as Array<{ id: string; type: string; options: unknown }>,
  values: [] as MockCustomFieldValue[],
}));
vi.mock("@/hooks/mutations/task/use-bulk-archive-tasks", () => ({
  useBulkArchiveTasks: () => ({ mutateAsync: m.mutate, isPending: false }),
}));
vi.mock("@/hooks/use-workspace-permission", () => ({
  useWorkspacePermission: () => ({
    canUpdateTasks: () => true,
    canCreateTasks: () => true,
  }),
}));
vi.mock("@/components/shared/modals/create-task-modal", () => ({
  default: () => null,
}));
vi.mock("../../shared/modals/archive-tasks-modal", () => ({
  ArchiveTasksModal: (props: typeof m.archive) => {
    m.archive = props;
    return null;
  },
}));
vi.mock("@/hooks/queries/task/use-get-tasks", () => ({
  useGetTasks: () => ({ data: m.project }),
}));
vi.mock(
  "@/hooks/queries/custom-field/use-get-custom-fields-by-project",
  () => ({
    default: () => ({ data: m.fields }),
  }),
);
vi.mock(
  "@/hooks/queries/custom-field/use-get-all-custom-field-values-by-project",
  () => ({
    default: () => ({
      getValuesForTask: (taskId: string) =>
        m.values.filter((value) => value.taskId === taskId),
    }),
  }),
);
beforeEach(() => {
  m.project = {};
  m.fields = [];
  m.values = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("prevents archive confirmation while the board is partial and includes hidden tasks in the completed column afterward", async () => {
  const column = {
    id: "done",
    name: "Done",
    slug: "done",
    isFinal: true,
    tasks: [{ id: "a" }],
  } as unknown as ProjectWithTasks["columns"][number];
  const { rerender } = render(
    <ColumnHeader projectId="p" column={column} archiveTasks={column.tasks} />,
  );
  fireEvent.click(screen.getByTitle(/archiveAllTooltip/));
  rerender(
    <ColumnHeader
      projectId="p"
      column={column}
      archiveTasks={column.tasks}
      disableCollectionActions
    />,
  );
  expect(screen.getByTitle(/archiveAllTooltip/).hasAttribute("disabled")).toBe(
    true,
  );
  expect(m.archive.disabled).toBe(true);
  await act(async () => {
    await m.archive.onConfirm?.();
  });
  expect(m.mutate).not.toHaveBeenCalled();
  const complete = {
    ...column,
    tasks: [...column.tasks, { id: "b" }],
  } as typeof column;
  rerender(
    <ColumnHeader
      projectId="p"
      column={column}
      archiveTasks={complete.tasks}
    />,
  );
  expect(m.archive.taskCount).toBe(2);
  m.mutate.mockResolvedValueOnce({ success: true, updatedCount: 2 });
  await act(async () => {
    await m.archive.onConfirm?.();
  });
  expect(m.mutate).toHaveBeenCalledExactlyOnceWith(["a", "b"]);
});

it("renders no totals chip when the project has no totals field set", () => {
  m.project = { totalsFieldId: null, groupByFieldId: null };
  const column = {
    id: "doing",
    name: "Doing",
    slug: "doing",
    isFinal: false,
    tasks: [{ id: "a" }, { id: "b" }],
  } as unknown as ProjectWithTasks["columns"][number];
  render(
    <ColumnHeader projectId="p" column={column} archiveTasks={column.tasks} />,
  );
  expect(screen.getByText("2")).toBeInTheDocument();
  expect(screen.queryByTestId("column-totals-chip")).not.toBeInTheDocument();
});

it("shows the formatted sum when a totals field is set with no group-by", () => {
  m.project = { totalsFieldId: "amount", groupByFieldId: null };
  m.fields = [{ id: "amount", type: "number", options: null }];
  m.values = [
    { taskId: "a", fieldId: "amount", value: "100", fieldType: "number" },
    { taskId: "b", fieldId: "amount", value: "2500", fieldType: "number" },
  ];
  const column = {
    id: "doing",
    name: "Doing",
    slug: "doing",
    isFinal: false,
    tasks: [{ id: "a" }, { id: "b" }],
  } as unknown as ProjectWithTasks["columns"][number];
  render(
    <ColumnHeader projectId="p" column={column} archiveTasks={column.tasks} />,
  );
  expect(screen.getByTestId("column-totals-chip")).toHaveTextContent("2,600");
});

it("shows grouped sums joined by middle dots when a group-by field is set", () => {
  m.project = { totalsFieldId: "amount", groupByFieldId: "currency" };
  m.fields = [
    { id: "amount", type: "number", options: null },
    { id: "currency", type: "dropdown", options: ["USD", "BRL"] },
  ];
  m.values = [
    { taskId: "a", fieldId: "amount", value: "12400", fieldType: "number" },
    { taskId: "a", fieldId: "currency", value: "USD", fieldType: "dropdown" },
    { taskId: "b", fieldId: "amount", value: "10140", fieldType: "number" },
    { taskId: "b", fieldId: "currency", value: "BRL", fieldType: "dropdown" },
  ];
  const column = {
    id: "doing",
    name: "Doing",
    slug: "doing",
    isFinal: false,
    tasks: [{ id: "a" }, { id: "b" }],
  } as unknown as ProjectWithTasks["columns"][number];
  render(
    <ColumnHeader projectId="p" column={column} archiveTasks={column.tasks} />,
  );
  expect(screen.getByTestId("column-totals-chip")).toHaveTextContent(
    "USD 12,400 · BRL 10,140",
  );
});

it("counts a task missing the totals value but excludes it from the sum", () => {
  m.project = { totalsFieldId: "amount", groupByFieldId: null };
  m.fields = [{ id: "amount", type: "number", options: null }];
  m.values = [
    { taskId: "a", fieldId: "amount", value: "100", fieldType: "number" },
    { taskId: "b", fieldId: "amount", value: "200", fieldType: "number" },
  ];
  const column = {
    id: "doing",
    name: "Doing",
    slug: "doing",
    isFinal: false,
    tasks: [{ id: "a" }, { id: "b" }, { id: "c" }],
  } as unknown as ProjectWithTasks["columns"][number];
  render(
    <ColumnHeader projectId="p" column={column} archiveTasks={column.tasks} />,
  );
  expect(screen.getByText("3")).toBeInTheDocument();
  expect(screen.getByTestId("column-totals-chip")).toHaveTextContent("300");
});
