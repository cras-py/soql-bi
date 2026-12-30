import { describe, expect, it, vi } from "vitest";
import type {
  CrossFilter,
  DatasetSummary,
  DrillThroughFilter,
  Measure,
  PageSlicer,
  Visual,
  VisualData,
} from "./ipc";
import {
  buildSnapshotFilterChips,
  composePageSnapshot,
  computePageSnapshotLayout,
  formatSnapshotCardFilterBadge,
  PAGE_SNAPSHOT_WIDTH,
  type VisualSnapshotSource,
} from "./pageSnapshotCompositor";

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "conn-1",
    soql: "SELECT Id, StageName, Amount, CloseDate FROM Opportunity",
    maxRows: 150_000,
    rowCount: 4,
    columns: [
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
      { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
    ],
  },
];

function makeFakeCanvas() {
  const fillTextCalls: string[] = [];
  const drawImageCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
  const toDataUrlCalls: Array<{ type: string; quality?: number }> = [];

  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    fillRect: vi.fn(),
    rect: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    measureText: (text: string) => ({ width: text.length * 6.5 }),
    fillText: vi.fn((text: string) => {
      fillTextCalls.push(text);
    }),
    drawImage: vi.fn((_img: unknown, x: number, y: number, w: number, h: number) => {
      drawImageCalls.push({ x, y, w, h });
    }),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "top",
  } as unknown as CanvasRenderingContext2D;

  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toDataURL: vi.fn((type: string, quality?: number) => {
      toDataUrlCalls.push({ type, quality });
      return type === "image/jpeg"
        ? "data:image/jpeg;base64,/9j/FAKE"
        : "data:image/png;base64,iVBORFAKE";
    }),
  } as unknown as HTMLCanvasElement;

  return { canvas, fillTextCalls, drawImageCalls, toDataUrlCalls };
}

describe("pageSnapshotCompositor", () => {
  it("builds header filter chips for active Slicers and date-bucketed cross-filters", () => {
    const slicers: PageSlicer[] = [
      {
        id: "sl-1",
        title: "Stage",
        field: { datasetId: "ds-opp", column: "StageName" },
        mode: "categorical",
        selection: {
          kind: "categorical",
          values: ["Closed Won"],
          includeNull: false,
        },
      },
      {
        id: "sl-inactive",
        title: "Close Date",
        field: { datasetId: "ds-opp", column: "CloseDate" },
        mode: "dateRange",
        selection: null,
      },
    ];
    const crossFilters: CrossFilter[] = [
      {
        sourceVisualId: "v-chart",
        field: {
          datasetId: "ds-opp",
          column: "CloseDate",
          dateGranularity: "quarter",
        },
        value: "2025-Q1",
      },
    ];

    const chips = buildSnapshotFilterChips(slicers, crossFilters, DATASETS);
    expect(chips).toEqual([
      { kind: "slicer", label: "Stage: Closed Won" },
      {
        kind: "crossFilter",
        label: "Opportunities.CloseDate (Quarter) = 2025-Q1",
      },
    ]);
  });

  it("includes active drill-through filters in snapshot header chips and rendered canvas text", async () => {
    const drillThroughFilters: DrillThroughFilter[] = [
      {
        field: {
          datasetId: "ds-opp",
          column: "CloseDate",
          dateGranularity: "fiscalQuarter",
        },
        condition: { kind: "datum", value: "FY2027-Q1" },
      },
      {
        field: { datasetId: "ds-opp", column: "StageName" },
        condition: {
          kind: "slicer",
          selection: {
            kind: "categorical",
            values: ["Closed Won"],
            includeNull: false,
          },
        },
      },
    ];

    const chips = buildSnapshotFilterChips(
      [],
      [],
      DATASETS,
      drillThroughFilters,
    );
    expect(chips).toEqual([
      {
        kind: "drillThrough",
        label: "Drill-Through: Opportunities.CloseDate (Fiscal Quarter) = FY2027-Q1",
      },
      {
        kind: "drillThrough",
        label: "Drill-Through: Opportunities.StageName: Closed Won",
      },
    ]);

    const { canvas, fillTextCalls } = makeFakeCanvas();
    const snapshot = await composePageSnapshot({
      reportName: "Pipeline",
      pageName: "Detail",
      visuals: [],
      sources: new Map<string, VisualSnapshotSource>(),
      slicers: [],
      crossFilters: [],
      drillThroughFilters,
      datasets: DATASETS,
      format: "png",
      createCanvas: () => canvas,
    });
    expect(snapshot.layout.chips).toHaveLength(2);
    expect(
      fillTextCalls.some((t) => t.includes("Drill-Through: Opportunities.CloseDate")),
    ).toBe(true);
  });

  it("packs 12-column multi-row Visuals deterministically with zero overlap", () => {
    const visuals: Visual[] = [
      {
        id: "v-kpi",
        title: "Total Pipeline",
        layout: { colSpan: 4, rowSpan: 1 },
        config: {
          kind: "kpiCard",
          valueField: { datasetId: "ds-opp", column: "Amount" },
          measureId: null,
          aggregation: "sum",
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
        },
      },
      {
        id: "v-tall-chart",
        title: "Pipeline by Stage",
        layout: { colSpan: 8, rowSpan: 2 },
        config: {
          kind: "barChart",
          dimension: { datasetId: "ds-opp", column: "StageName" },
          valueField: { datasetId: "ds-opp", column: "Amount" },
          measureId: null,
          aggregation: "sum",
          sortDirection: "desc",
          limit: 25,
        },
      },
      {
        id: "v-second-kpi",
        title: "Win Count",
        layout: { colSpan: 4, rowSpan: 1 },
        config: {
          kind: "kpiCard",
          valueField: { datasetId: "ds-opp", column: "StageName" },
          measureId: null,
          aggregation: "count",
          format: "number",
          decimals: 0,
          prefix: null,
          suffix: null,
        },
      },
    ];

    const layout = computePageSnapshotLayout({
      reportName: "Executive Pipeline",
      pageName: "Overview",
      visuals,
      slicers: [],
      crossFilters: [],
      datasets: DATASETS,
      exportedAt: new Date(2026, 0, 15, 9, 5),
    });

    expect(layout.width).toBe(PAGE_SNAPSHOT_WIDTH);
    expect(layout.timestampLabel).toBe("2026-01-15 09:05");
    expect(layout.cards).toHaveLength(3);
    // v-kpi sits at (row 0, col 0..4), v-tall-chart at (row 0..2, col 4..12),
    // and dense packing tucks v-second-kpi neatly under v-kpi at (row 1, col 0..4).
    expect(layout.cards[0]).toMatchObject({ rowStart: 0, colStart: 0, colSpan: 4, rowSpan: 1 });
    expect(layout.cards[1]).toMatchObject({ rowStart: 0, colStart: 4, colSpan: 8, rowSpan: 2 });
    expect(layout.cards[2]).toMatchObject({ rowStart: 1, colStart: 0, colSpan: 4, rowSpan: 1 });
    expect(layout.cards[2].y).toBeGreaterThan(layout.cards[0].y + layout.cards[0].height);
    expect(layout.cards[1].height).toBeGreaterThan(layout.cards[0].height * 2);
  });

  it("composites header, KPI, Table, Matrix, and ECharts image at 2x DPI without editor chrome", async () => {
    const visuals: Visual[] = [
      {
        id: "v-kpi",
        title: "Pipeline KPI",
        layout: { colSpan: 4, rowSpan: 1 },
        config: {
          kind: "kpiCard",
          valueField: { datasetId: "ds-opp", column: "Amount" },
          measureId: null,
          aggregation: "sum",
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
        },
      },
      {
        id: "v-chart",
        title: "By Stage",
        layout: { colSpan: 8, rowSpan: 1 },
        config: {
          kind: "barChart",
          dimension: { datasetId: "ds-opp", column: "StageName" },
          valueField: { datasetId: "ds-opp", column: "Amount" },
          measureId: null,
          aggregation: "sum",
          sortDirection: "desc",
          limit: 25,
        },
      },
      {
        id: "v-table",
        title: "Deals Table",
        layout: { colSpan: 6, rowSpan: 1 },
        config: {
          kind: "table",
          columns: [
            { datasetId: "ds-opp", column: "StageName" },
            { datasetId: "ds-opp", column: "Amount" },
          ],
          sortBy: null,
          sortDirection: "desc",
          pageSize: 50,
          showTotals: true,
        },
      },
      {
        id: "v-matrix",
        title: "Stage Matrix",
        layout: { colSpan: 6, rowSpan: 1 },
        config: {
          kind: "matrix",
          rows: [{ datasetId: "ds-opp", column: "StageName" }],
          columns: [],
          values: [
            {
              field: { datasetId: "ds-opp", column: "Amount" },
              aggregation: "sum",
            },
          ],
          sortDirection: "desc",
          rowLimit: 25,
          columnLimit: 25,
          showRowTotals: true,
          showColumnTotals: true,
        },
      },
    ];

    const sources = new Map<string, VisualSnapshotSource>([
      [
        "v-kpi",
        {
          visual: visuals[0],
          data: {
            kind: "kpiCard",
            valueLabel: "SUM(Amount)",
            value: 125000,
            recordCount: 12,
            format: "currency",
            decimals: 0,
            prefix: null,
            suffix: null,
          },
          getChartDataUrl: () => null,
        },
      ],
      [
        "v-chart",
        {
          visual: visuals[1],
          data: {
            kind: "barChart",
            dimensionLabel: "StageName",
            valueLabel: "SUM(Amount)",
            categories: ["Closed Won"],
            values: [125000],
          } satisfies VisualData,
          getChartDataUrl: () => "data:image/svg+xml;charset=UTF-8,<svg/>",
        },
      ],
      [
        "v-table",
        {
          visual: visuals[2],
          data: {
            kind: "table",
            columns: [
              {
                datasetId: "ds-opp",
                datasetName: "Opportunities",
                column: "StageName",
                label: "StageName",
                duckdbType: "VARCHAR",
                salesforceType: "picklist",
              },
              {
                datasetId: "ds-opp",
                datasetName: "Opportunities",
                column: "Amount",
                label: "Amount",
                duckdbType: "DECIMAL(18,2)",
                salesforceType: "currency",
              },
            ],
            rows: [["Closed Won", "125000"]],
            totals: [null, "125000"],
            totalRows: 1,
            offset: 0,
            limit: 50,
          },
          getChartDataUrl: () => null,
        },
      ],
      [
        "v-matrix",
        {
          visual: visuals[3],
          data: {
            kind: "matrix",
            rowLabels: ["StageName"],
            columnLabels: [],
            valueSpecs: [
              {
                field: { datasetId: "ds-opp", column: "Amount" },
                aggregation: "sum",
                label: "SUM(Amount)",
                numberFormat: "currency",
                decimals: 0,
              },
            ],
            columnKeys: [],
            rows: [{ rowKeys: ["Closed Won"], cells: [[125000]], rowTotals: [125000] }],
            columnTotals: [],
            grandTotals: [125000],
            totalRowGroups: 1,
            totalColumnGroups: 0,
            showRowTotals: true,
            showColumnTotals: true,
          },
          getChartDataUrl: () => null,
        },
      ],
    ]);

    const fake = makeFakeCanvas();
    const res = await composePageSnapshot({
      reportName: "Sales Report",
      pageName: "Q1 Summary",
      visuals,
      sources,
      slicers: [],
      crossFilters: [],
      datasets: DATASETS,
      format: "png",
      exportedAt: new Date(2026, 2, 10, 14, 30),
      createCanvas: (w, h) => {
        fake.canvas.width = w;
        fake.canvas.height = h;
        return fake.canvas;
      },
      loadImage: async () =>
        ({ naturalWidth: 800, naturalHeight: 400 }) as unknown as CanvasImageSource,
    });

    expect(res.width).toBe(PAGE_SNAPSHOT_WIDTH * 2);
    expect(res.dataUrl).toBe("data:image/png;base64,iVBORFAKE");
    expect(fake.toDataUrlCalls).toEqual([{ type: "image/png", quality: undefined }]);
    expect(fake.drawImageCalls).toHaveLength(1);
    expect(fake.fillTextCalls).toContain("Sales Report");
    expect(fake.fillTextCalls).toContain("Q1 Summary");
    expect(fake.fillTextCalls).toContain("Exported 2026-03-10 14:30");
    expect(fake.fillTextCalls).toContain("$125,000");
    expect(fake.fillTextCalls).toContain("Total");
    // No editor chrome labels rendered into the snapshot
    expect(fake.fillTextCalls).not.toContain("CSV");
    expect(fake.fillTextCalls).not.toContain("XLSX");
  });

  it("renders multi-Page numbering and empty-Page placeholder for full-Report PDF snapshots", async () => {
    const fake = makeFakeCanvas();
    const res = await composePageSnapshot({
      reportName: "Executive Deck",
      pageName: "Appendix",
      visuals: [],
      sources: new Map(),
      slicers: [],
      crossFilters: [],
      datasets: DATASETS,
      format: "jpeg",
      exportedAt: new Date(2026, 2, 10, 14, 30),
      pageNumber: 2,
      totalPages: 3,
      createCanvas: (w, h) => {
        fake.canvas.width = w;
        fake.canvas.height = h;
        return fake.canvas;
      },
    });

    expect(res.dataUrl).toBe("data:image/jpeg;base64,/9j/FAKE");
    expect(fake.toDataUrlCalls).toEqual([{ type: "image/jpeg", quality: 0.96 }]);
    expect(fake.fillTextCalls).toContain("Executive Deck");
    expect(fake.fillTextCalls).toContain("Appendix");
    expect(fake.fillTextCalls).toContain("Page 2 of 3 · Exported 2026-03-10 14:30");
    expect(fake.fillTextCalls).toContain("No Visuals on this Page");
  });

  it("formats and renders Top-N and Bottom-N Visual Filter badges in Page snapshot card headers", async () => {
    const winRate: Measure = {
      id: "m-win",
      name: "Win Rate",
      datasetId: "ds-opp",
      expression: 'SUM("Amount")',
      numberFormat: "percent",
      decimals: 1,
    };

    const topNVisual: Visual = {
      id: "v-top5",
      title: "Top Stages",
      layout: { colSpan: 6, rowSpan: 1 },
      config: {
        kind: "kpiCard",
        valueField: { datasetId: "ds-opp", column: "Amount" },
        measureId: null,
        aggregation: "sum",
        format: "currency",
        decimals: 0,
        prefix: null,
        suffix: null,
      },
      filters: [
        {
          id: "vf-top",
          field: { datasetId: "ds-opp", column: "StageName" },
          condition: {
            kind: "topN",
            direction: "top",
            count: 5,
            by: {
              field: { datasetId: "ds-opp", column: "Amount" },
              aggregation: "sum",
            },
          },
        },
      ],
    };

    const bottomNCombinedVisual: Visual = {
      ...topNVisual,
      id: "v-bottom3",
      title: "Bottom 3 by Win Rate",
      filters: [
        {
          id: "vf-bottom",
          field: { datasetId: "ds-opp", column: "StageName" },
          condition: {
            kind: "topN",
            direction: "bottom",
            count: 3,
            by: {
              field: { datasetId: "", column: "" },
              aggregation: "sum",
              measureId: "m-win",
            },
          },
        },
        {
          id: "vf-cat",
          field: { datasetId: "ds-opp", column: "StageName" },
          condition: {
            kind: "categorical",
            values: ["Closed Lost"],
            includeNull: false,
            exclude: true,
          },
        },
      ],
    };

    expect(formatSnapshotCardFilterBadge(topNVisual, DATASETS, [winRate])).toBe(
      "Top 5 by SUM(Amount)",
    );
    expect(
      formatSnapshotCardFilterBadge(bottomNCombinedVisual, DATASETS, [winRate]),
    ).toBe("Bottom 3 · +1 filter");

    const sources = new Map<string, VisualSnapshotSource>([
      [
        topNVisual.id,
        {
          visual: topNVisual,
          data: {
            kind: "kpiCard",
            valueLabel: "SUM(Amount)",
            value: 50000,
            recordCount: 5,
            format: "currency",
            decimals: 0,
            prefix: null,
            suffix: null,
          },
          getChartDataUrl: () => null,
        },
      ],
    ]);

    const fake = makeFakeCanvas();
    await composePageSnapshot({
      reportName: "Sales Report",
      pageName: "Rankings",
      visuals: [topNVisual],
      sources,
      slicers: [],
      crossFilters: [],
      datasets: DATASETS,
      measures: [winRate],
      format: "png",
      exportedAt: new Date(2026, 2, 10, 14, 30),
      createCanvas: (w, h) => {
        fake.canvas.width = w;
        fake.canvas.height = h;
        return fake.canvas;
      },
    });

    expect(fake.fillTextCalls).toContain("Top 5 by SUM(Amount)");
  });
});
