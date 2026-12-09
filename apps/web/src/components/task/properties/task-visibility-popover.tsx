import { useState } from "react";
import { useTranslation } from "react-i18next";
import { OptionMenu } from "@/components/common/option-menu/option-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useUpdateTaskVisibility } from "@/hooks/mutations/task/use-update-task-visibility";
import { useWorkspacePermission } from "@/hooks/use-workspace-permission";
import { toast } from "@/lib/toast";
import type Task from "@/types/task";
import type { Visibility } from "@/types/task";

type TaskVisibilityPopoverProps = {
  task: Task;
  children: React.ReactNode;
};

const visibilities: Visibility[] = ["shared", "internal"];

export function TaskVisibilityPopover({
  task,
  children,
}: TaskVisibilityPopoverProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { mutateAsync: updateTaskVisibility } = useUpdateTaskVisibility();
  const { canReadInternalTasks, isCheckingPermissions } =
    useWorkspacePermission();

  // Hidden entirely, not just disabled: a role without task:read_internal
  // must never see that marking a task internal is possible.
  if (isCheckingPermissions || !canReadInternalTasks()) return null;

  const changeVisibility = async (visibility: string) => {
    setOpen(false);
    try {
      await updateTaskVisibility({
        task,
        visibility: visibility as Visibility,
      });
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t("tasks:visibility.updateError"),
      );
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-60 p-0" align="start">
        <OptionMenu
          label={t("tasks:visibility.label")}
          placeholder={t("tasks:visibility.label")}
          options={visibilities.map((value) => ({
            value,
            label: t(`tasks:visibility.${value}`),
            selected: (task.visibility ?? "shared") === value,
          }))}
          onSelect={changeVisibility}
        />
      </PopoverContent>
    </Popover>
  );
}
