type CustomFieldValueLike = {
  taskId: string;
  fieldId: string;
  value: string | null;
  fieldType: string;
};

type ComputeColumnTotalsInput = {
  taskIds: string[];
  values: CustomFieldValueLike[];
  totalsFieldId: string | null;
  groupByFieldId: string | null;
  groupOptions: string[];
};

type ColumnTotalsResult =
  | null
  | { kind: "single"; total: number }
  | { kind: "grouped"; groups: { label: string; total: number }[] };

function findAmount(
  values: CustomFieldValueLike[],
  taskId: string,
  fieldId: string,
): number | null {
  const row = values.find(
    (value) => value.taskId === taskId && value.fieldId === fieldId,
  );
  if (
    !row ||
    row.fieldType !== "number" ||
    row.value === null ||
    row.value === ""
  ) {
    return null;
  }
  const amount = Number(row.value);
  return Number.isNaN(amount) ? null : amount;
}

function findGroupLabel(
  values: CustomFieldValueLike[],
  taskId: string,
  fieldId: string,
): string | null {
  const row = values.find(
    (value) => value.taskId === taskId && value.fieldId === fieldId,
  );
  if (
    !row ||
    row.fieldType !== "dropdown" ||
    row.value === null ||
    row.value === ""
  ) {
    return null;
  }
  return row.value;
}

export function computeColumnTotals(
  input: ComputeColumnTotalsInput,
): ColumnTotalsResult {
  const { taskIds, values, totalsFieldId, groupByFieldId, groupOptions } =
    input;

  if (totalsFieldId === null) {
    return null;
  }

  if (groupByFieldId === null) {
    const total = taskIds.reduce((sum, taskId) => {
      const amount = findAmount(values, taskId, totalsFieldId);
      return amount === null ? sum : sum + amount;
    }, 0);
    return { kind: "single", total };
  }

  const totalsByLabel = new Map<string, number>();
  for (const taskId of taskIds) {
    const label = findGroupLabel(values, taskId, groupByFieldId);
    if (label === null) {
      continue;
    }
    const amount = findAmount(values, taskId, totalsFieldId);
    if (amount === null) {
      continue;
    }
    totalsByLabel.set(label, (totalsByLabel.get(label) ?? 0) + amount);
  }

  const groups = groupOptions
    .filter((label) => totalsByLabel.has(label))
    .map((label) => ({ label, total: totalsByLabel.get(label) ?? 0 }));

  return { kind: "grouped", groups };
}

export function formatColumnTotal(total: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(
    total,
  );
}
