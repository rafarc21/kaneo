import { EyeOffIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import type Task from "@/types/task";

export function TaskVisibilityBadge({
  task,
}: {
  task: Pick<Task, "visibility">;
}) {
  const { t } = useTranslation();
  const { canReadInternalTasks, isCheckingPermissions } =
    useWorkspacePermission();

  // Hidden entirely, not just disabled: a role without task:read_internal
  // must never learn a task exists and is marked internal.
  if (
    task.visibility !== "internal" ||
    isCheckingPermissions ||
    !canReadInternalTasks()
  )
    return null;

  const label = t("tasks:visibility.internalBadge");

  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        className="inline-flex shrink-0 cursor-[inherit] items-center text-muted-foreground"
      >
        <EyeOffIcon className="size-3" aria-hidden="true" />
      </TooltipTrigger>
      <TooltipPopup>{t("tasks:visibility.internal")}</TooltipPopup>
    </Tooltip>
  );
}
