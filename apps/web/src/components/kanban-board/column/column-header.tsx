import { Archive, Plus, ArchiveIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import CreateTaskModal from "@/components/shared/modals/create-task-modal";
import { useBulkArchiveTasks } from "@/hooks/mutations/task/use-bulk-archive-tasks";
import useGetCachedCustomFieldValues from "@/hooks/queries/custom-field/use-get-all-custom-field-values-by-project";
import useGetCustomFieldsByProject from "@/hooks/queries/custom-field/use-get-custom-fields-by-project";
import { useGetTasks } from "@/hooks/queries/task/use-get-tasks";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { getColumnIcon } from "@/lib/column";
import { toast } from "@/lib/toast";
import type { ProjectWithTasks } from "@/types/project";
import { ArchiveTasksModal } from "../../shared/modals/archive-tasks-modal";
import {
  computeColumnTotals,
  formatColumnTotal,
} from "./compute-column-totals";

type ColumnHeaderProps = {
  projectId: string;
  archiveTasks: ProjectWithTasks["columns"][number]["tasks"];
  column: ProjectWithTasks["columns"][number];
  disableCollectionActions?: boolean;
};

export function ColumnHeader({
  projectId,
  column,
  archiveTasks,
  disableCollectionActions = false,
}: ColumnHeaderProps) {
  const { t } = useTranslation();
  const { mutateAsync: bulkArchive, isPending: isArchiving } =
    useBulkArchiveTasks();
  const { canUpdateTasks, canCreateTasks } = useWorkspacePermission();
  const canTask = canUpdateTasks();
  const canCreate = canCreateTasks();

  const [isArchiveModalOpen, setIsArchiveModalOpen] = useState(false);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);

  // Same query cache keys as the board/settings pages already use for
  // `projectId` — this is a cache hit, not an extra network request.
  const { data: project } = useGetTasks(projectId);
  const { data: customFields } = useGetCustomFieldsByProject(projectId);
  const { getValuesForTask } = useGetCachedCustomFieldValues(projectId);

  const totalsFieldId = project?.totalsFieldId ?? null;
  const groupByFieldId = project?.groupByFieldId ?? null;

  const columnTotals = useMemo(() => {
    if (!totalsFieldId) {
      return null;
    }
    const groupField = groupByFieldId
      ? customFields?.find((field) => field.id === groupByFieldId)
      : undefined;
    const groupOptions = Array.isArray(groupField?.options)
      ? groupField.options.filter(
          (option): option is string => typeof option === "string",
        )
      : [];
    const taskIds = column.tasks.map((task) => task.id);
    const values = taskIds.flatMap((taskId) => getValuesForTask(taskId));
    return computeColumnTotals({
      taskIds,
      values,
      totalsFieldId,
      groupByFieldId,
      groupOptions,
    });
  }, [
    column.tasks,
    totalsFieldId,
    groupByFieldId,
    customFields,
    getValuesForTask,
  ]);

  const handleConfirmArchive = async () => {
    if (
      disableCollectionActions ||
      isArchiving ||
      !column.isFinal ||
      !archiveTasks.length
    )
      return;
    try {
      const { updatedCount } = await bulkArchive(
        archiveTasks.map((task) => task.id),
      );
      toast.success(t("tasks:archive.success", { count: updatedCount }), {
        icon: ArchiveIcon,
      });
      setIsArchiveModalOpen(false);
    } catch {
      toast.error(t("tasks:bulk.archiveError"));
    }
  };

  return (
    <div className="flex h-8 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-chip-icon">
          {getColumnIcon(column.id, column.isFinal, column.icon)}
        </span>
        <span className="truncate font-medium text-[13px] text-board-title leading-5">
          {column.name}
        </span>
        <span className="text-board-id text-xs tabular-nums">
          {column.tasks.length}
        </span>
        {columnTotals && (
          <span
            className="truncate text-board-id text-xs tabular-nums"
            data-testid="column-totals-chip"
          >
            {columnTotals.kind === "single"
              ? formatColumnTotal(columnTotals.total)
              : columnTotals.groups
                  .map(
                    (group) =>
                      `${group.label} ${formatColumnTotal(group.total)}`,
                  )
                  .join(" · ")}
          </span>
        )}
      </div>

      <div className="flex items-center">
        {canTask && column.isFinal && column.tasks.length > 0 && (
          <button
            type="button"
            disabled={disableCollectionActions}
            onClick={() => setIsArchiveModalOpen(true)}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md text-chip-icon transition-colors hover:bg-chip-hover hover:text-board-title"
            title={t("tasks:listView.archiveAllTooltip")}
            aria-label={t("tasks:listView.archiveAllTooltip")}
          >
            <Archive className="size-3.5" />
          </button>
        )}
        {canCreate && (
          <button
            type="button"
            onClick={() => setIsTaskModalOpen(true)}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md text-chip-icon transition-colors hover:bg-chip-hover hover:text-board-title"
            title={t("tasks:kanban.addTask")}
          >
            <Plus className="size-3.5" />
          </button>
        )}
      </div>

      <CreateTaskModal
        open={isTaskModalOpen}
        onClose={() => setIsTaskModalOpen(false)}
        projectId={projectId}
        status={column.id}
      />

      <ArchiveTasksModal
        open={isArchiveModalOpen}
        onClose={() => setIsArchiveModalOpen(false)}
        disabled={disableCollectionActions || isArchiving}
        onConfirm={handleConfirmArchive}
        taskCount={archiveTasks.length}
      />
    </div>
  );
}
