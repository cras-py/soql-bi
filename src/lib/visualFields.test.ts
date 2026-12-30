import { describe, expect, it } from "vitest";
import type {
  DatasetSummary,
  Measure,
  Visual,
  VisualConfig,
  VisualFilter,
} from "./ipc";
import {
  assignFieldToVisualWell,
  assignMeasureToVisualWell,
  convertVisualKind,
  countActiveVisualFilters,
  createDefaultVisualConfig,
  dateGranularityLabel,
  fieldRefMatches,
  fieldRefMatchesWithGranularity,
  formatMeasureNumber,
  formatVisualFilterSummary,
  GALLERY_VISUAL_KINDS,
  hasDuplicateActiveTopNFilter,
  isCrossFilterValidForVisual,
  isDateDuckDbType,
  isVisualFilterActive,
  pickDefaultTopNByField,
  withDateGranularity,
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

  it("binds Measures into aggregated Visual wells, preserves them across Visual type switches, and rejects row-level Tables", () => {
    const winRate: Measure = {
      id: "m-win-rate",
      name: "Win Rate",
      datasetId: "ds-opp",
      expression: '100.0 * SUM("Amount") / NULLIF(COUNT(*), 0)',
      numberFormat: "percent",
      decimals: 1,
    };

    // Table Visuals reject Measure binding
    const tableCfg = createDefaultVisualConfig("table");
    expect(assignMeasureToVisualWell(tableCfg, "columns", winRate)).toBeNull();

    // KPI Card binds Measure and resets format to auto so Measure formatting inherits
    const kpiAssigned = assignMeasureToVisualWell(
      createDefaultVisualConfig("kpiCard"),
      "valueField",
      winRate,
    );
    expect(kpiAssigned?.config).toMatchObject({
      kind: "kpiCard",
      valueField: null,
      measureId: "m-win-rate",
      format: "auto",
      decimals: null,
    });

    // KPI Card -> Clustered Column -> Pie -> Matrix preserves Measure binding
    const colCfg = convertVisualKind(
      makeVisual(kpiAssigned!.config),
      "clusteredColumn",
      DATASETS,
    );
    expect(colCfg).toMatchObject({
      kind: "clusteredColumn",
      values: [expect.objectContaining({ measureId: "m-win-rate" })],
    });

    const pieCfg = convertVisualKind(makeVisual(colCfg), "pie", DATASETS);
    expect(pieCfg).toMatchObject({
      kind: "pie",
      valueField: null,
      measureId: "m-win-rate",
    });

    const matrixCfg = convertVisualKind(makeVisual(pieCfg), "matrix", DATASETS);
    expect(matrixCfg).toMatchObject({
      kind: "matrix",
      values: [expect.objectContaining({ measureId: "m-win-rate" })],
    });

    // Converting to Table strips Measure-only ValueFields rather than adding empty FieldRefs
    const toTable = convertVisualKind(makeVisual(matrixCfg), "table", DATASETS);
    expect(toTable).toMatchObject({
      kind: "table",
      columns: [],
      sortBy: null,
    });

    // Combo, Scatter (smart fallback when activeWell is detail), BarChart, and overwrite with physical column
    const combo1 = assignMeasureToVisualWell(
      createDefaultVisualConfig("combo"),
      "dimension",
      winRate,
    );
    expect(combo1?.config).toMatchObject({
      kind: "combo",
      columnValues: [expect.objectContaining({ measureId: "m-win-rate" })],
      lineValues: [],
    });
    const combo2 = assignMeasureToVisualWell(combo1!.config, "lineValues", winRate);
    expect(combo2?.config).toMatchObject({
      kind: "combo",
      lineValues: [expect.objectContaining({ measureId: "m-win-rate" })],
    });
    // Deduplication prevents adding duplicate Measure in the same well
    const comboDup = assignMeasureToVisualWell(combo2!.config, "lineValues", winRate);
    expect(comboDup?.config).toMatchObject({
      kind: "combo",
      lineValues: [expect.objectContaining({ measureId: "m-win-rate" })],
    });

    // Scatter picks first empty axis when activeWell is "detail"
    let scatterCfg = createDefaultVisualConfig("scatter");
    scatterCfg = assignMeasureToVisualWell(scatterCfg, "xField", winRate)!.config;
    scatterCfg = assignMeasureToVisualWell(scatterCfg, "detail", winRate)!.config;
    expect(scatterCfg).toMatchObject({
      kind: "scatter",
      xField: expect.objectContaining({ measureId: "m-win-rate" }),
      yField: expect.objectContaining({ measureId: "m-win-rate" }),
    });

    // Overwriting a Measure-bound KPI Card with a physical column clears measureId
    const overwrittenKpi = assignFieldToVisualWell(
      kpiAssigned!.config,
      "valueField",
      {
        field: { datasetId: "ds-opp", column: "Amount" },
        column: DATASETS[1].columns[3],
      },
    );
    expect(overwrittenKpi.config).toMatchObject({
      kind: "kpiCard",
      valueField: { datasetId: "ds-opp", column: "Amount" },
      measureId: null,
    });
  });

  it("manages DateGranularity on FieldRef and invalidates cross-filters when granularity changes", () => {
    const raw = { datasetId: "ds-opp", column: "CloseDate" };
    const quarter = withDateGranularity(raw, "quarter");
    const month = withDateGranularity(quarter, "month");
    const backToRaw = withDateGranularity(month, null);

    expect(quarter).toEqual({
      datasetId: "ds-opp",
      column: "CloseDate",
      dateGranularity: "quarter",
    });
    expect(backToRaw).toEqual({ datasetId: "ds-opp", column: "CloseDate" });
    expect("dateGranularity" in backToRaw).toBe(false);
    expect(dateGranularityLabel("quarter")).toBe("Quarter");
    expect(dateGranularityLabel(null)).toBeNull();

    expect(fieldRefMatches(quarter, month)).toBe(true);
    expect(fieldRefMatchesWithGranularity(quarter, month)).toBe(false);
    expect(fieldRefMatchesWithGranularity(raw, backToRaw)).toBe(true);
    expect(isDateDuckDbType("DATE")).toBe(true);
    expect(isDateDuckDbType("TIMESTAMPTZ")).toBe(true);
    expect(isDateDuckDbType("TIMESTAMP WITH TIME ZONE")).toBe(true);
    expect(isDateDuckDbType("VARCHAR")).toBe(false);

    const cfg: VisualConfig = {
      kind: "clusteredColumn",
      dimension: quarter,
      legend: null,
      values: [
        { field: { datasetId: "ds-opp", column: "Amount" }, aggregation: "sum" },
      ],
      sortBy: "category",
      sortDirection: "asc",
      limit: 25,
    };
    expect(isCrossFilterValidForVisual(cfg, quarter)).toBe(true);
    expect(isCrossFilterValidForVisual(cfg, month)).toBe(false);
    expect(isCrossFilterValidForVisual(cfg, raw)).toBe(false);
  });

  it("evaluates, summarizes, and deduplicates Top-N / Bottom-N Visual Filters", () => {
    const winRate: Measure = {
      id: "m-win-rate",
      name: "Win Rate",
      datasetId: "ds-opp",
      expression: '100.0 * SUM("Amount") / NULLIF(COUNT(*), 0)',
      numberFormat: "percent",
      decimals: 1,
    };

    const topColFilter: VisualFilter = {
      id: "vf-1",
      field: { datasetId: "ds-acc", column: "Name" },
      condition: {
        kind: "topN",
        direction: "top",
        count: 5,
        by: { field: { datasetId: "ds-opp", column: "Amount" }, aggregation: "sum" },
      },
    };
    const bottomMeasureFilter: VisualFilter = {
      id: "vf-2",
      field: {
        datasetId: "ds-opp",
        column: "CloseDate",
        dateGranularity: "fiscalQuarter",
      },
      condition: {
        kind: "topN",
        direction: "bottom",
        count: 3,
        by: { field: { datasetId: "", column: "" }, aggregation: "sum", measureId: "m-win-rate" },
      },
    };
    const inactiveTopN: VisualFilter = {
      id: "vf-3",
      field: { datasetId: "ds-acc", column: "Industry" },
      condition: {
        kind: "topN",
        direction: "top",
        count: 0,
        by: { field: { datasetId: "ds-opp", column: "Amount" }, aggregation: "sum" },
      },
    };

    expect(isVisualFilterActive(topColFilter)).toBe(true);
    expect(isVisualFilterActive(bottomMeasureFilter)).toBe(true);
    expect(isVisualFilterActive(inactiveTopN)).toBe(false);
    expect(
      countActiveVisualFilters([topColFilter, bottomMeasureFilter, inactiveTopN]),
    ).toBe(2);

    expect(formatVisualFilterSummary(topColFilter, DATASETS, [winRate])).toBe(
      "Top 5 by SUM(Amount)",
    );
    expect(
      formatVisualFilterSummary(bottomMeasureFilter, DATASETS, [winRate]),
    ).toBe("Bottom 3 by Win Rate");
    expect(formatVisualFilterSummary(inactiveTopN, DATASETS, [winRate])).toBe(
      "Top N (inactive)",
    );

    // Duplicate detection matches case-insensitively on column + exact dateGranularity
    const filters = [topColFilter, bottomMeasureFilter];
    expect(
      hasDuplicateActiveTopNFilter(filters, { datasetId: "ds-acc", column: "name" }),
    ).toBe(true);
    expect(
      hasDuplicateActiveTopNFilter(
        filters,
        { datasetId: "ds-acc", column: "name" },
        "vf-1",
      ),
    ).toBe(false);
    expect(
      hasDuplicateActiveTopNFilter(filters, {
        datasetId: "ds-opp",
        column: "CloseDate",
        dateGranularity: "fiscalYear",
      }),
    ).toBe(false);
    expect(
      hasDuplicateActiveTopNFilter(filters, {
        datasetId: "ds-opp",
        column: "CloseDate",
        dateGranularity: "fiscalQuarter",
      }),
    ).toBe(true);

    // Default TopN `by` prefers numeric column on preferred dataset
    expect(pickDefaultTopNByField(DATASETS, [winRate], "ds-opp")).toEqual({
      field: { datasetId: "ds-opp", column: "Amount" },
      aggregation: "sum",
    });
  });
});
