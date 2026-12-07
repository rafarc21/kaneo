import { type UseFormReturn, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { ProjectFormValues } from "@/components/settings/project-general/project-form-values";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsFormRow } from "@/components/settings/settings-form-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { Form, FormField } from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import useGetCustomFieldsByProject from "@/hooks/queries/custom-field/use-get-custom-fields-by-project";
import type { ProjectWithTasks } from "@/types/project";

const NONE_VALUE = "none";

type ProjectTotalsSectionProps = {
  form: UseFormReturn<ProjectFormValues>;
  project: ProjectWithTasks;
  canEdit: boolean;
};

export function ProjectTotalsSection({
  form,
  project,
  canEdit,
}: ProjectTotalsSectionProps) {
  const { t } = useTranslation();
  const { data: fields } = useGetCustomFieldsByProject(project.id);
  const numberFields = (fields ?? []).filter(
    (field) => field.type === "number",
  );
  const dropdownFields = (fields ?? []).filter(
    (field) => field.type === "dropdown",
  );
  const totalsFieldId = useWatch({
    control: form.control,
    name: "totalsFieldId",
  });
  const noneLabel = t("settings:projectGeneral.columnTotals.noneOption");
  const totalsFieldLabel = t(
    "settings:projectGeneral.columnTotals.totalsFieldLabel",
  );
  const groupByLabel = t("settings:projectGeneral.columnTotals.groupByLabel");

  return (
    <SettingsSection title={t("settings:projectGeneral.columnTotals.title")}>
      <Form {...form}>
        <form onSubmit={(event) => event.preventDefault()}>
          <SettingsCard>
            <FormField
              control={form.control}
              name="totalsFieldId"
              render={({ field }) => {
                const selected = numberFields.find(
                  (option) => option.id === field.value,
                );
                return (
                  <SettingsFormRow label={totalsFieldLabel}>
                    <Select
                      value={field.value ?? NONE_VALUE}
                      disabled={!canEdit}
                      onValueChange={(value) =>
                        field.onChange(value === NONE_VALUE ? null : value)
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="sm:w-48"
                        aria-label={totalsFieldLabel}
                      >
                        <SelectValue>{selected?.name ?? noneLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE_VALUE}>{noneLabel}</SelectItem>
                        {numberFields.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {option.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </SettingsFormRow>
                );
              }}
            />
            <FormField
              control={form.control}
              name="groupByFieldId"
              render={({ field }) => {
                const selected = dropdownFields.find(
                  (option) => option.id === field.value,
                );
                return (
                  <SettingsFormRow label={groupByLabel}>
                    <Select
                      value={field.value ?? NONE_VALUE}
                      disabled={!canEdit || !totalsFieldId}
                      onValueChange={(value) =>
                        field.onChange(value === NONE_VALUE ? null : value)
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        className="sm:w-48"
                        aria-label={groupByLabel}
                      >
                        <SelectValue>{selected?.name ?? noneLabel}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE_VALUE}>{noneLabel}</SelectItem>
                        {dropdownFields.map((option) => (
                          <SelectItem key={option.id} value={option.id}>
                            {option.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </SettingsFormRow>
                );
              }}
            />
          </SettingsCard>
        </form>
      </Form>
    </SettingsSection>
  );
}
