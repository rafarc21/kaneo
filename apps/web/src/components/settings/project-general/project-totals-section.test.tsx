import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import type { UpdateProjectRequest } from "@/fetchers/project/update-project";
import { useProjectAutosave } from "@/components/settings/project-general/use-project-autosave";
import type { ProjectWithTasks } from "@/types/project";
import { ProjectTotalsSection } from "./project-totals-section";

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  fields: [] as Array<{ id: string; name: string; type: string }>,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/hooks/mutations/project/use-update-project", () => ({
  default: () => ({ mutateAsync: mocks.update }),
}));
vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn() },
}));
vi.mock(
  "@/hooks/queries/custom-field/use-get-custom-fields-by-project",
  () => ({
    default: () => ({ data: mocks.fields }),
  }),
);

const initial = {
  id: "p1",
  name: "Project",
  slug: "PROJ",
  description: "",
  icon: "Layout",
  isPublic: false,
  includeSubtasks: true,
  totalsFieldId: null as string | null,
  groupByFieldId: null as string | null,
};

let server = { ...initial };

function Harness({ project }: { project: ProjectWithTasks }) {
  const { form } = useProjectAutosave({
    project,
    workspaceId: "w1",
    canEdit: true,
  });
  return <ProjectTotalsSection form={form} project={project} canEdit />;
}

function setup(project = { ...server } as unknown as ProjectWithTasks) {
  const queryClient = new QueryClient();
  vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue(undefined);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return render(<Harness project={project} />, { wrapper });
}

function totalsCombobox() {
  return screen.getByRole("combobox", {
    name: "settings:projectGeneral.columnTotals.totalsFieldLabel",
  });
}

function groupByCombobox() {
  return screen.getByRole("combobox", {
    name: "settings:projectGeneral.columnTotals.groupByLabel",
  });
}

describe("ProjectTotalsSection", () => {
  beforeEach(() => {
    server = { ...initial };
    mocks.fields = [];
    mocks.update.mockReset();
    mocks.update.mockImplementation(async (data: UpdateProjectRequest) => {
      server = { ...server, ...data };
      return server;
    });
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows None for both selects when no fields are configured", () => {
    setup();

    expect(totalsCombobox()).toHaveTextContent(
      "settings:projectGeneral.columnTotals.noneOption",
    );
    expect(groupByCombobox()).toHaveTextContent(
      "settings:projectGeneral.columnTotals.noneOption",
    );
    expect(groupByCombobox()).toHaveAttribute("data-disabled");
  });

  it("shows the configured totals field selected", () => {
    mocks.fields = [
      { id: "f1", name: "Amount", type: "number" },
      { id: "f2", name: "Currency", type: "dropdown" },
    ];
    setup({ ...server, totalsFieldId: "f1" } as unknown as ProjectWithTasks);

    expect(totalsCombobox()).toHaveTextContent("Amount");
    expect(groupByCombobox()).not.toHaveAttribute("data-disabled");
  });

  it("selecting a totals field saves it via the update mutation", async () => {
    mocks.fields = [{ id: "f1", name: "Amount", type: "number" }];
    setup();

    fireEvent.click(totalsCombobox());
    const option = await screen.findByRole("option", { name: "Amount" });
    fireEvent.pointerDown(option);
    fireEvent.click(option);

    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1), {
      timeout: 2000,
    });
    expect(mocks.update.mock.calls[0][0]).toHaveProperty("totalsFieldId", "f1");
  });
});
