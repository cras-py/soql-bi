import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext } from "@codemirror/autocomplete";
import { createMeasureSqlCompletionSource } from "./measureSqlCompletion";
import type { DatasetColumn, Measure } from "./ipc";

const COLUMNS: DatasetColumn[] = [
  { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
  { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
  { name: "Account.Name", duckdbType: "VARCHAR", salesforceType: "string" },
];

const MEASURES: Measure[] = [
  {
    id: "m-won",
    name: "Won Amount",
    datasetId: "ds-opp",
    expression: 'SUM("Amount") FILTER (WHERE "StageName" = \'Closed Won\')',
    numberFormat: "currency",
    decimals: 0,
  },
  {
    id: "m-total",
    name: "Total Amount",
    datasetId: "ds-opp",
    expression: 'SUM("Amount")',
    numberFormat: "currency",
    decimals: 0,
  },
];

function completeAt(doc: string, explicit = false) {
  const source = createMeasureSqlCompletionSource(() => ({
    columns: COLUMNS,
    sameTableMeasures: MEASURES,
  }));
  const state = EditorState.create({ doc });
  const ctx = new CompletionContext(state, doc.length, explicit);
  return source(ctx);
}

describe("measureSqlCompletion", () => {
  it("suggests same-table Measures inside {{ composition syntax and auto-closes }}", () => {
    const res = completeAt("{{Won");
    expect(res).not.toBeNull();
    expect(res!.from).toBe(2);
    const labels = res!.options.map((o) => o.label);
    expect(labels).toContain("Won Amount");
    expect(labels).toContain("Total Amount");
    const won = res!.options.find((o) => o.label === "Won Amount");
    expect(won?.apply).toBe("Won Amount}}");
  });

  it("does not duplicate }} when closing braces already exist after cursor and returns null when no same-table Measures exist", () => {
    const source = createMeasureSqlCompletionSource(() => ({
      columns: COLUMNS,
      sameTableMeasures: MEASURES,
    }));
    const doc = "{{Won}}";
    const state = EditorState.create({ doc });
    const ctx = new CompletionContext(state, 5, false);
    const res = source(ctx);
    expect(res).not.toBeNull();
    const won = res!.options.find((o) => o.label === "Won Amount");
    expect(won?.apply).toBe("Won Amount");

    const emptySource = createMeasureSqlCompletionSource(() => ({
      columns: COLUMNS,
      sameTableMeasures: [],
    }));
    const emptyState = EditorState.create({ doc: "{{" });
    expect(emptySource(new CompletionContext(emptyState, 2, false))).toBeNull();
  });

  it("suggests home-table columns (quoting dot columns), Measures, and aggregate keywords including explicit Ctrl+Space", () => {
    const res = completeAt("SUM(Am");
    expect(res).not.toBeNull();
    const amount = res!.options.find((o) => o.label === "Amount");
    expect(amount?.apply).toBe("Amount");
    const dotCol = res!.options.find((o) => o.label === "Account.Name");
    expect(dotCol?.apply).toBe('"Account.Name"');
    expect(res!.options.some((o) => o.label === "{{Won Amount}}")).toBe(true);
    expect(res!.options.some((o) => o.label === "NULLIF")).toBe(true);

    const explicitRes = completeAt("", true);
    expect(explicitRes).not.toBeNull();
    expect(explicitRes!.options.some((o) => o.label === "SUM")).toBe(true);
  });
});
