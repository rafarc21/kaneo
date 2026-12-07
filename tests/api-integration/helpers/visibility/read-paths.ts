import type { VisibilityWorkspace } from "./create-visibility-workspace";

// One row per read surface the leak matrix exercises. `setup` lets a path
// seed extra state (e.g. an internal custom field value) before the request
// fires. `clientStatus` overrides the expected status for the client
// request when it isn't a plain 200 (e.g. a route the client role can't
// reach at all). `staffControl` opts the path into also asserting staff
// *can* see the internal marker, as a sanity check that the fixture itself
// is wired correctly.
export type ReadPath = {
  name: string;
  path: (ctx: VisibilityWorkspace) => string;
  clientStatus?: number;
  staffControl?: boolean;
  setup?: (ctx: VisibilityWorkspace) => Promise<void>;
};

// Starts empty on purpose: this task only builds the scaffold. Tasks 4-14
// push entries onto this array as each read surface gets visibility
// enforcement.
export const VISIBILITY_READ_PATHS: ReadPath[] = [
  {
    name: "task detail by id",
    path: (c) => `/task/${c.internalTask.id}`,
    clientStatus: 404,
    staffControl: true,
  },
  {
    name: "time entries",
    path: (c) => `/time-entry/task/${c.sharedTask.id}`,
    clientStatus: 403,
  },
  {
    name: "board/list/calendar",
    path: (c) => `/task/tasks/${c.project.id}`,
    staffControl: true,
  },
  {
    name: "relations + subtask counts (detail)",
    path: (c) => `/task/${c.sharedTask.id}?view=board`,
  },
  {
    name: "task detail by number",
    path: (c) => `/task/by-ticket-id/VIS-${c.internalTask.number}`,
    clientStatus: 404,
    staffControl: true,
  },
  {
    name: "exports",
    path: (c) => `/task/export/${c.project.id}`,
    staffControl: true,
  },
  {
    name: "relations",
    path: (c) => `/task-relation/project/${c.project.id}`,
  },
  {
    name: "project list counts",
    path: (c) => `/project?workspaceId=${c.workspace.id}`,
  },
  {
    name: "custom field values",
    path: (c) => `/custom-field/project/${c.project.id}/values`,
  },
];
