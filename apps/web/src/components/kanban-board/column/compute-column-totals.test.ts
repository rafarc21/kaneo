import { describe, expect, it } from "vite-plus/test";
import {
  computeColumnTotals,
  formatColumnTotal,
} from "./compute-column-totals";

describe("computeColumnTotals", () => {
  it("returns null when no totals field is configured", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
      ],
      totalsFieldId: null,
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toBeNull();
  });

  it("sums only tasks that have a value, excluding tasks with no value row", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2", "task-3"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          taskId: "task-3",
          fieldId: "amount",
          value: "5",
          fieldType: "number",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 15 });
  });

  it("excludes tasks whose value is an empty string", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        { taskId: "task-2", fieldId: "amount", value: "", fieldType: "number" },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 10 });
  });

  it("excludes non-numeric corrupt values without crashing", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          taskId: "task-2",
          fieldId: "amount",
          value: "abc",
          fieldType: "number",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 10 });
  });

  it("excludes stale field references where fieldType no longer matches number", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        { taskId: "task-2", fieldId: "amount", value: "20", fieldType: "text" },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 10 });
  });

  it("groups totals by dropdown option in configured order, regardless of task order", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2", "task-3", "task-4"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          taskId: "task-1",
          fieldId: "currency",
          value: "BRL",
          fieldType: "dropdown",
        },
        {
          taskId: "task-2",
          fieldId: "amount",
          value: "5",
          fieldType: "number",
        },
        {
          taskId: "task-2",
          fieldId: "currency",
          value: "USD",
          fieldType: "dropdown",
        },
        {
          taskId: "task-3",
          fieldId: "amount",
          value: "7",
          fieldType: "number",
        },
        {
          taskId: "task-3",
          fieldId: "currency",
          value: "USD",
          fieldType: "dropdown",
        },
        {
          taskId: "task-4",
          fieldId: "amount",
          value: "3",
          fieldType: "number",
        },
        {
          taskId: "task-4",
          fieldId: "currency",
          value: "BRL",
          fieldType: "dropdown",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: "currency",
      groupOptions: ["USD", "BRL"],
    });

    expect(result).toEqual({
      kind: "grouped",
      groups: [
        { label: "USD", total: 12 },
        { label: "BRL", total: 13 },
      ],
    });
  });

  it("excludes a task from every group's total when its group value is missing", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1", "task-2"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          taskId: "task-1",
          fieldId: "currency",
          value: "USD",
          fieldType: "dropdown",
        },
        {
          taskId: "task-2",
          fieldId: "amount",
          value: "100",
          fieldType: "number",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: "currency",
      groupOptions: ["USD", "BRL"],
    });

    expect(result).toEqual({
      kind: "grouped",
      groups: [{ label: "USD", total: 10 }],
    });
  });

  it("omits groupOptions entries with zero contributing tasks", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          taskId: "task-1",
          fieldId: "currency",
          value: "USD",
          fieldType: "dropdown",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: "currency",
      groupOptions: ["USD", "BRL", "EUR"],
    });

    expect(result).toEqual({
      kind: "grouped",
      groups: [{ label: "USD", total: 10 }],
    });
  });

  it("returns the raw decimal number from the calc, leaving rounding to the formatter", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "12400.456",
          fieldType: "number",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 12400.456 });
  });

  it("formats a raw number with thousands separators and max 2 decimals", () => {
    expect(formatColumnTotal(12400.456)).toBe("12,400.46");
  });

  it("never sums a value row whose taskId is absent from taskIds (e.g. a task the viewer can't see)", () => {
    const result = computeColumnTotals({
      taskIds: ["task-1"],
      values: [
        {
          taskId: "task-1",
          fieldId: "amount",
          value: "10",
          fieldType: "number",
        },
        {
          // Not in taskIds — e.g. an internal task the API already
          // filtered out of the column before this ever runs. Must never
          // contribute, regardless of what the values endpoint returns.
          taskId: "hidden-task",
          fieldId: "amount",
          value: "1000",
          fieldType: "number",
        },
      ],
      totalsFieldId: "amount",
      groupByFieldId: null,
      groupOptions: [],
    });

    expect(result).toEqual({ kind: "single", total: 10 });
  });
});
