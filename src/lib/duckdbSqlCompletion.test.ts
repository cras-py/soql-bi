import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { CompletionContext } from "@codemirror/autocomplete";
import {
  createDuckDbSqlCompletionSource,
  quoteSqlIdentIfNeeded,
} from "./duckdbSqlCompletion";
import type { DatasetSummary } from "./ipc";

const SAMPLE_DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "org-1",
    soql: "SELECT Id, Name FROM Account",
    maxRows: 150000,
    rowCount: 12,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      { name: "Industry", duckdbType: "VARCHAR", salesforceType: "string" },
    ],
  },
  {
    id: "dt-won",
    name: "Won Deals",
    orgConnectionId: "",
    soql: "",
    maxRows: 0,
    rowCount: 5,
    isDerived: true,
    columns: [
      { name: "AccountId", duckdbType: "VARCHAR", salesforceType: null },
      { name: "WonTotal", duckdbType: "DECIMAL(18,2)", salesforceType: null },
    ],
  },
];

function completeAt(doc: string, explicit = true) {
  const state = EditorState.create({ doc });
  const ctx = new CompletionContext(state, doc.length, explicit);
  const source = createDuckDbSqlCompletionSource(() => SAMPLE_DATASETS);
  return source(ctx);
}

describe("duckdbSqlCompletion", () => {
  it("quotes identifiers with spaces and leaves simple identifiers unquoted", () => {
    expect(quoteSqlIdentIfNeeded("Accounts")).toBe("Accounts");
    expect(quoteSqlIdentIfNeeded("Won Deals")).toBe('"Won Deals"');
  });

  it("suggests local Datasets and Derived Tables after FROM and JOIN", () => {
    const res = completeAt("SELECT * FROM ");
    expect(res).not.toBeNull();
    const labels = res!.options.map((o) => o.label);
    expect(labels).toContain("Accounts");
    expect(labels).toContain("Won Deals");
    const wonOpt = res!.options.find((o) => o.label === "Won Deals");
    expect(wonOpt?.apply).toBe('"Won Deals"');
    expect(wonOpt?.detail).toContain("Derived Table");
  });

  it("suggests columns after an alias or quoted table qualifier dot", () => {
    const doc = 'SELECT w. FROM "Won Deals" w';
    const state = EditorState.create({ doc });
    const ctx = new CompletionContext(state, "SELECT w.".length, true);
    const source = createDuckDbSqlCompletionSource(() => SAMPLE_DATASETS);
    const res = source(ctx);

    expect(res).not.toBeNull();
    expect(res!.options.map((o) => o.label)).toEqual(["AccountId", "WonTotal"]);

    const quotedRes = completeAt('SELECT "Accounts".');
    expect(quotedRes).not.toBeNull();
    expect(quotedRes!.options.map((o) => o.label)).toEqual([
      "Id",
      "Name",
      "Industry",
    ]);
  });

  it("suggests referenced table columns and DuckDB keywords in SELECT context", () => {
    const doc = "SELECT Ind";
    const res = completeAt(doc, false);
    expect(res).not.toBeNull();
    const labels = res!.options.map((o) => o.label);
    expect(labels).toContain("Industry");
    expect(labels).toContain("DATE_TRUNC");
  });
});
