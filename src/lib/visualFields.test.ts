import { describe, expect, it } from "vitest";
import type { DatasetSummary, Visual, VisualConfig } from "./ipc";
import {
  assignFieldToVisualWell,
  convertVisualKind,
  createDefaultVisualConfig,
  formatMeasureNumber,
  GALLERY_VISUAL_KINDS,
  isCrossFilterValidForVisual,
} from "./visualFields";

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "org-1",
    soql: "SELECT Id, Name, Industry FROM Account",
    maxRows: 150000,
    rowCount: 10,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      { name: "Industry", duckdbType: "VARCHAR", salesforceType: "picklist" },
    ],
  },
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "org-1",
    soql: "SELECT Id, StageName, CloseDate, Amount, Probability FROM Opportunity",
    maxRows: 150000,
    rowCount: 20,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
      {
        name: "Amount",
        duckdbType: "DECIMAL(18,2)",
        salesforceType: "currency",
      },
      { name: "Probability", duckdbType: "DOUBLE", salesforceType: "percent" },
    ],
  },
];

function makeVisual(config: VisualConfig): Visual {
  return {
    id: "v-1",
    title: "Test Visual",
    layout: { colSpan: 6, rowSpan: 1 },
    config,
  };
}

describe("visualFields conversions and bindings", () => {
  it("exposes all 15 gallery visualization kinds", () => {
    const kinds = GALLERY_VISUAL_KINDS.map((m) => m.kind);
    expect(kinds).toEqual([
      "clusteredColumn",
      "stackedColumn",
      "clusteredBar",
      "stackedBar",
      "line",
      "area",
      "combo",
      "kpiCard",
      "pie",
      "donut",
      "funnel",
      "treemap",
      "scatter",
      "table",
      "matrix",
    ]);
  });

  it("preserves dimension, legend, and multi-measure bindings across Column, Combo, Matrix, Scatter, KPI, Distribution, and Table", () => {
    const industry = { datasetId: "ds-acc", column: "Industry" };
    const stage = { datasetId: "ds-opp", column: "StageName" };
    const amount = { datasetId: "ds-opp", column: "Amount" };
    const prob = { datasetId: "ds-opp", column: "Probability" };

    const start = makeVisual({
      kind: "clusteredColumn",
      dimension: industry,
      legend: stage,
      values: [
        { field: amount, aggregation: "sum" },
        { field: prob, aggregation: "avg" },
      ],
      sortBy: "value",
      sortDirection: "desc",
      limit: 25,
    });

    // Clustered Column -> Combo splits 2 values into column + line
    const combo = convertVisualKind(start, "combo", DATASETS);
    expect(combo).toMatchObject({
      kind: "combo",
      dimension: industry,
      legend: stage,
      columnValues: [{ field: amount, aggregation: "sum" }],
      lineValues: [{ field: prob, aggregation: "avg" }],
    });

    // Combo -> Matrix maps dimension->rows, legend->columns, and merges all values
    const matrix = convertVisualKind(makeVisual(combo), "matrix", DATASETS);
    expect(matrix).toMatchObject({
      kind: "matrix",
      rows: [industry],
      columns: [stage],
      values: [
        { field: amount, aggregation: "sum" },
        { field: prob, aggregation: "avg" },
      ],
    });

    // Matrix -> Scatter maps row->detail, col->legend, values[0]->xField, values[1]->yField
    const scatter = convertVisualKind(makeVisual(matrix), "scatter", DATASETS);
    expect(scatter).toMatchObject({
      kind: "scatter",
      detail: industry,
      legend: stage,
      xField: { field: amount, aggregation: "sum" },
      yField: { field: prob, aggregation: "avg" },
      sizeField: null,
    });

    // Scatter -> KPI Card preserves primary measure, aggregation, and auto-detects currency format
    const kpi = convertVisualKind(makeVisual(scatter), "kpiCard", DATASETS);
    expect(kpi).toMatchObject({
      kind: "kpiCard",
      valueField: amount,
      aggregation: "sum",
      format: "currency",
    });

    // Clustered Column -> Treemap preserves dimension, legend, and first value
    const treemap = convertVisualKind(start, "treemap", DATASETS);
    expect(treemap).toMatchObject({
      kind: "treemap",
      dimension: industry,
      legend: stage,
      valueField: amount,
      aggregation: "sum",
    });

    // Matrix -> Table preserves every unique FieldRef
    const table = convertVisualKind(makeVisual(matrix), "table", DATASETS);
    expect(table).toMatchObject({
      kind: "table",
      columns: [industry, stage, amount, prob],
    });

    // Table -> Stacked Bar infers non-numeric dimension/legend and numeric values
    const stackedBar = convertVisualKind(
      makeVisual(table),
      "stackedBar",
      DATASETS,
    );
    expect(stackedBar).toMatchObject({
      kind: "stackedBar",
      dimension: industry,
      legend: stage,
      values: [
        { field: amount, aggregation: "sum" },
        { field: prob, aggregation: "sum" },
      ],
    });
  });

  it("auto-selects category ascending sort when converting a Date dimension into Line or Area", () => {
    const closeDate = { datasetId: "ds-opp", column: "CloseDate" };
    const amount = { datasetId: "ds-opp", column: "Amount" };

    const col = makeVisual({
      kind: "clusteredColumn",
      dimension: closeDate,
      legend: null,
      values: [{ field: amount, aggregation: "sum" }],
      sortBy: "value",
      sortDirection: "desc",
      limit: 25,
    });

    const line = convertVisualKind(col, "line", DATASETS);
    expect(line).toMatchObject({
      kind: "line",
      dimension: closeDate,
      sortBy: "category",
      sortDirection: "asc",
    });
  });

  it("assigns fields to Matrix, Combo, Scatter, and KPI wells with type-aware default aggregations", () => {
    let matrix = createDefaultVisualConfig("matrix");
    matrix = assignFieldToVisualWell(matrix, "rows", {
      field: { datasetId: "ds-acc", column: "Industry" },
      column: DATASETS[0].columns[2],
    }).config;
    matrix = assignFieldToVisualWell(matrix, "matrixColumns", {
      field: { datasetId: "ds-opp", column: "StageName" },
      column: DATASETS[1].columns[1],
    }).config;
    matrix = assignFieldToVisualWell(matrix, "matrixValues", {
      field: { datasetId: "ds-opp", column: "Id" },
      column: DATASETS[1].columns[0],
    }).config;
    expect(matrix).toMatchObject({
      kind: "matrix",
      rows: [{ datasetId: "ds-acc", column: "Industry" }],
      columns: [{ datasetId: "ds-opp", column: "StageName" }],
      values: [
        { field: { datasetId: "ds-opp", column: "Id" }, aggregation: "count" },
      ],
    });

    expect(
      isCrossFilterValidForVisual(matrix, {
        datasetId: "ds-acc",
        column: "Industry",
      }),
    ).toBe(true);
    expect(
      isCrossFilterValidForVisual(matrix, {
        datasetId: "ds-opp",
        column: "StageName",
      }),
    ).toBe(true);
    expect(
      isCrossFilterValidForVisual(matrix, {
        datasetId: "ds-opp",
        column: "Amount",
      }),
    ).toBe(false);
  });

  it("preserves sortBy across Cartesian/Combo switches and keeps detail null for all-numeric Table -> Scatter", () => {
    const industry = { datasetId: "ds-acc", column: "Industry" };
    const amount = { datasetId: "ds-opp", column: "Amount" };
    const prob = { datasetId: "ds-opp", column: "Probability" };

    const line = makeVisual({
      kind: "line",
      dimension: industry,
      legend: null,
      values: [{ field: amount, aggregation: "sum" }],
      sortBy: "category",
      sortDirection: "asc",
      limit: 50,
    });
    const area = convertVisualKind(line, "area", DATASETS);
    expect(area).toMatchObject({
      kind: "area",
      sortBy: "category",
      sortDirection: "asc",
    });

    const numericTable = makeVisual({
      kind: "table",
      columns: [amount, prob],
      sortBy: null,
      sortDirection: "desc",
      pageSize: 50,
      showTotals: true,
    });
    const scatter = convertVisualKind(numericTable, "scatter", DATASETS);
    expect(scatter).toMatchObject({
      kind: "scatter",
      detail: null,
      xField: { field: amount, aggregation: "sum" },
      yField: { field: prob, aggregation: "sum" },
    });
  });

  it("formats KPI Measure values monotonically across auto, currency, percent, and compact formats", () => {
    expect(formatMeasureNumber(12500, "currency", 0)).toBe("$12,500");
    expect(formatMeasureNumber(0.5, "percent", 1)).toBe("0.5%");
    expect(formatMeasureNumber(1.5, "percent", 1)).toBe("1.5%");
    expect(formatMeasureNumber(85, "percent", 0)).toBe("85%");
    expect(formatMeasureNumber(12000, "compact", 2)).toBe("12.00K");
    expect(formatMeasureNumber(null, "currency", 2)).toBe("—");
    expect(formatMeasureNumber(42, "number", 0, "~", " deals")).toBe("~42 deals");
  });
});
