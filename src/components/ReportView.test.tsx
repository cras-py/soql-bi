import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import * as echarts from "echarts/core";
import { ReportView } from "./ReportView";
import type {
  CrossFilter,
  DatasetSummary,
  PageSlicer,
  Report,
  Visual,
  VisualInput,
} from "../lib/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const SAMPLE_DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "conn-1",
    soql: "SELECT Id, Name FROM Account",
    maxRows: 150000,
    rowCount: 2,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
    ],
  },
  {
    id: "ds-lines",
    name: "Opp Lines",
    orgConnectionId: "conn-1",
    soql: "SELECT Id, OpportunityId, New_ARR__c FROM OpportunityLineItem",
    maxRows: 150000,
    rowCount: 3,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "OpportunityId", duckdbType: "VARCHAR", salesforceType: "reference" },
      {
        name: "New_ARR__c",
        duckdbType: "DECIMAL(16,2)",
        salesforceType: "currency",
      },
    ],
  },
];

const SAMPLE_REPORTS: Report[] = [
  {
    id: "rep-1",
    name: "ARR Overview",
    pages: [
      {
        id: "page-1",
        name: "Page 1",
        visuals: [
          {
            id: "vis-table",
            title: "Line Breakdown",
            layout: { colSpan: 6, rowSpan: 1 },
            config: {
              kind: "table",
              columns: [
                { datasetId: "ds-acc", column: "Name" },
                { datasetId: "ds-lines", column: "New_ARR__c" },
              ],
              sortBy: { datasetId: "ds-lines", column: "New_ARR__c" },
              sortDirection: "desc",
              pageSize: 50,
            },
          },
          {
            id: "vis-bar",
            title: "New ARR by Account",
            layout: { colSpan: 6, rowSpan: 1 },
            config: {
              kind: "barChart",
              dimension: { datasetId: "ds-acc", column: "Name" },
              valueField: { datasetId: "ds-lines", column: "New_ARR__c" },
              aggregation: "sum",
              sortDirection: "desc",
              limit: 25,
            },
          },
        ],
      },
    ],
  },
];

describe("ReportView Power BI 3-pane studio and Cross-Dataset Visuals", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("renders cross-Dataset Table and Bar Chart Visuals, paginates/sorts, re-queries on refresh, and handles schema-drift alerts", async () => {
    let queryCount = 0;
    let barDrifted = false;
    const tableOffsets: number[] = [];

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "query_visual") throw new Error(`unexpected: ${cmd}`);
      queryCount++;
      const { visualId, offset } = args as { visualId: string; offset: number };
      if (visualId === "vis-table") {
        tableOffsets.push(offset);
        return {
          kind: "table",
          columns: [
            {
              datasetId: "ds-acc",
              datasetName: "Accounts",
              column: "Name",
              label: "Accounts.Name",
              duckdbType: "VARCHAR",
              salesforceType: "string",
            },
            {
              datasetId: "ds-lines",
              datasetName: "Opp Lines",
              column: "New_ARR__c",
              label: "Opp Lines.New_ARR__c",
              duckdbType: "DECIMAL(16,2)",
              salesforceType: "currency",
            },
          ],
          rows:
            offset === 0
              ? [
                  ["Acme Corp", "3500.00"],
                  ["Globex", "750.00"],
                ]
              : [["Initech", "250.00"]],
          totalRows: 75,
          offset,
          limit: 50,
        };
      }
      if (barDrifted) {
        throw new Error(
          "column `New_ARR__c` is missing from Dataset `Opp Lines` (schema drift)",
        );
      }
      return {
        kind: "barChart",
        dimensionLabel: "Accounts.Name",
        valueLabel: "SUM(Opp Lines.New_ARR__c)",
        categories: ["Acme Corp", "Globex"],
        values: [3500, 750],
      };
    });

    const onSaveVisual = vi.fn().mockImplementation(
      async (_r, _p, input): Promise<Visual> => ({
        id: input.id ?? "vis-created",
        title: input.title,
        layout: input.layout,
        config: input.config,
      }),
    );
    const onReorder = vi.fn().mockResolvedValue(undefined);
    const noop = vi.fn().mockResolvedValue(undefined);

    const { rerender, container } = render(
      <ReportView
        reports={SAMPLE_REPORTS}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={onReorder}
      />,
    );

    expect(await screen.findByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("3500.00")).toBeInTheDocument();
    expect(
      screen.getByText("SUM(Opp Lines.New_ARR__c) by Accounts.Name"),
    ).toBeInTheDocument();
    expect(container.querySelector("svg")).not.toBeNull();
    expect(queryCount).toBe(2);

    // Table pagination Next queries DuckDB with offset = 50
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Initech")).toBeInTheDocument();
    expect(tableOffsets).toEqual([0, 50]);

    // Clicking a cross-Dataset Table column header triggers sort save with FieldRef
    fireEvent.click(
      screen.getByRole("button", { name: /^Opp Lines\.New_ARR__c/i }),
    );
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        config: expect.objectContaining({
          kind: "table",
          sortBy: { datasetId: "ds-lines", column: "New_ARR__c" },
          sortDirection: "asc",
        }),
      }),
    );

    // Resize width & height + reorder
    fireEvent.click(screen.getByLabelText("Resize Line Breakdown width"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        layout: { colSpan: 8, rowSpan: 1 },
      }),
    );
    fireEvent.click(screen.getByLabelText("Resize Line Breakdown height"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        layout: { colSpan: 6, rowSpan: 2 },
      }),
    );
    fireEvent.click(screen.getByLabelText("Move Line Breakdown right"));
    expect(onReorder).toHaveBeenCalledWith("rep-1", "page-1", [
      "vis-bar",
      "vis-table",
    ]);

    // Dataset refresh increments dataVersion -> resets offset to 0, re-queries, shows schema-drift alert
    barDrifted = true;
    rerender(
      <ReportView
        reports={SAMPLE_REPORTS}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={onReorder}
      />,
    );

    await waitFor(() => expect(tableOffsets).toEqual([0, 50, 0]));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /column `New_ARR__c` is missing/i,
    );
    expect(screen.getByText("Acme Corp")).toBeInTheDocument();
  });

  it("binds cross-Dataset fields live from the Data pane, switches Visual types preserving fields, and removes drifted chips", async () => {
    invokeMock.mockResolvedValue({
      kind: "incomplete",
      message: "Bind fields to render.",
    });

    let currentReports: Report[] = [
      {
        id: "rep-1",
        name: "ARR Overview",
        pages: [
          {
            id: "page-1",
            name: "Page 1",
            visuals: [
              {
                id: "vis-bar",
                title: "New ARR by Account",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "barChart",
                  dimension: { datasetId: "ds-acc", column: "RemovedField__c" },
                  valueField: { datasetId: "ds-lines", column: "New_ARR__c" },
                  aggregation: "sum",
                  sortDirection: "desc",
                  limit: 25,
                },
              },
            ],
          },
        ],
      },
    ];

    const noop = vi.fn().mockResolvedValue(undefined);
    let rerenderView: ((ui: React.ReactElement) => void) | null = null;
    const onSaveVisual = vi.fn().mockImplementation(
      async (_r, pageId, input): Promise<Visual> => {
        const saved: Visual = {
          id: input.id ?? "vis-created",
          title: input.title,
          layout: input.layout,
          config: input.config,
        };
        currentReports = currentReports.map((rep) => ({
          ...rep,
          pages: rep.pages.map((p) => {
            if (p.id !== pageId) return p;
            const exists = p.visuals.some((v) => v.id === saved.id);
            return {
              ...p,
              visuals: exists
                ? p.visuals.map((v) => (v.id === saved.id ? saved : v))
                : [...p.visuals, saved],
            };
          }),
        }));
        rerenderView?.(
          <ReportView
            reports={currentReports}
            datasets={SAMPLE_DATASETS}
            dataVersion={0}
            onCreateReport={vi.fn()}
            onDeleteReport={noop}
            onCreatePage={vi.fn()}
            onDeletePage={noop}
            onSaveVisual={onSaveVisual}
            onDeleteVisual={noop}
            onReorderVisuals={noop}
          />,
        );
        return saved;
      },
    );

    const { rerender } = render(
      <ReportView
        reports={currentReports}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );
    rerenderView = rerender;

    // Selected visual shows missing-field indicator in X-Axis well and lets user clear it
    expect(screen.getByText("(missing)")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Clear Accounts.RemovedField__c"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-bar",
        config: expect.objectContaining({
          kind: "barChart",
          dimension: null,
        }),
      }),
    );

    // Click X on Accounts.Name and Y on Opp Lines.New_ARR__c directly in Data pane
    fireEvent.click(screen.getByLabelText("Set Accounts.Name as X-Axis"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-bar",
        config: expect.objectContaining({
          kind: "barChart",
          dimension: { datasetId: "ds-acc", column: "Name" },
        }),
      }),
    );

    fireEvent.click(
      screen.getByLabelText("Set Opp Lines.New_ARR__c as Y-Axis"),
    );
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-bar",
        config: expect.objectContaining({
          kind: "barChart",
          valueField: { datasetId: "ds-lines", column: "New_ARR__c" },
          aggregation: "sum",
        }),
      }),
    );

    // Switch aggregation pill to AVG
    fireEvent.click(screen.getByRole("button", { name: "AVG" }));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-bar",
        config: expect.objectContaining({
          kind: "barChart",
          aggregation: "avg",
        }),
      }),
    );

    // Switching Visual type in Visualizations gallery from Bar Chart -> Table preserves bound FieldRefs
    fireEvent.click(screen.getByRole("button", { name: /^Table$/i }));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-bar",
        config: expect.objectContaining({
          kind: "table",
          columns: [
            { datasetId: "ds-acc", column: "Name" },
            { datasetId: "ds-lines", column: "New_ARR__c" },
          ],
        }),
      }),
    );

    // Search qualified Dataset.Column in Data pane and verify empty-search message
    const searchInput = screen.getByLabelText("Search Data fields");
    fireEvent.change(searchInput, { target: { value: "Accounts.Name" } });
    expect(screen.getByTitle("Accounts.Name (VARCHAR)")).toBeInTheDocument();
    expect(
      screen.queryByTitle("Opp Lines.New_ARR__c (DECIMAL(16,2))"),
    ).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "NoSuchField" } });
    expect(screen.getByText(/No matching fields/i)).toBeInTheDocument();
    fireEvent.change(searchInput, { target: { value: "" } });

    // Clicking empty grid canvas deselects Visual, then clicking a field auto-creates a Clustered Column Visual
    fireEvent.click(screen.getByTestId("page-grid"));
    expect(screen.getByText("No Visual selected")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Opp Lines.New_ARR__c (DECIMAL(16,2))"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: null,
        config: expect.objectContaining({
          kind: "clusteredColumn",
          dimension: null,
          values: [
            {
              field: { datasetId: "ds-lines", column: "New_ARR__c" },
              aggregation: "sum",
            },
          ],
        }),
      }),
    );
  });

  it("displays Visual schema-drift banner and respects explicit Y-Axis target for non-numeric COUNT fields", async () => {
    invokeMock.mockResolvedValue({
      kind: "incomplete",
      message: "Bind fields to render.",
    });

    const onSaveVisual = vi.fn().mockImplementation(
      async (_r, _p, input): Promise<Visual> => ({
        id: input.id ?? "vis-created",
        title: input.title,
        layout: input.layout,
        config: input.config,
      }),
    );
    const noop = vi.fn().mockResolvedValue(undefined);

    const blankBarReports: Report[] = [
      {
        id: "rep-1",
        name: "ARR Overview",
        pages: [
          {
            id: "page-1",
            name: "Page 1",
            visuals: [
              {
                id: "vis-blank",
                title: "Account Count",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "barChart",
                  dimension: null,
                  valueField: null,
                  aggregation: "sum",
                  sortDirection: "desc",
                  limit: 25,
                },
              },
            ],
          },
        ],
      },
    ];

    render(
      <ReportView
        reports={blankBarReports}
        datasets={SAMPLE_DATASETS}
        warnings={[
          {
            targetKind: "visual",
            targetId: "vis-other",
            datasetId: "ds-acc",
            datasetName: "Accounts",
            missingColumn: "OldTier__c",
            message:
              "Column `OldTier__c` used by Visual `Legacy` is missing on Dataset `Accounts` after refresh",
          },
        ]}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    // Schema-drift banner is visible inside Reports view
    expect(
      screen.getByRole("status", { name: "Visual schema drift warnings" }),
    ).toHaveTextContent(/OldTier__c.*Legacy/i);

    // Target Y-Axis explicitly and click non-numeric Accounts.Id -> binds COUNT(Accounts.Id) to Y-Axis
    fireEvent.click(screen.getByText("Y-Axis (Value)"));
    fireEvent.click(screen.getByTitle("Accounts.Id (VARCHAR)"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-blank",
        config: expect.objectContaining({
          kind: "barChart",
          dimension: null,
          valueField: { datasetId: "ds-acc", column: "Id" },
          aggregation: "count",
        }),
      }),
    );
  });

  it("creates a Report from the empty state and adds a second Page", async () => {
    const createdReport: Report = {
      id: "rep-new",
      name: "Executive Summary",
      pages: [{ id: "p-1", name: "Page 1", visuals: [] }],
    };
    const onCreateReport = vi.fn().mockResolvedValue(createdReport);
    const onCreatePage = vi.fn().mockResolvedValue("p-2");
    const onSaveVisual = vi.fn();
    const noop = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <ReportView
        reports={[]}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={onCreateReport}
        onDeleteReport={noop}
        onCreatePage={onCreatePage}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    fireEvent.change(screen.getByLabelText("New Report Name"), {
      target: { value: "Executive Summary" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Report" }));
    await waitFor(() =>
      expect(onCreateReport).toHaveBeenCalledWith("Executive Summary"),
    );

    rerender(
      <ReportView
        reports={[createdReport]}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={onCreateReport}
        onDeleteReport={noop}
        onCreatePage={onCreatePage}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "+ Page" }));
    await waitFor(() =>
      expect(onCreatePage).toHaveBeenCalledWith("rep-new", "Page 2"),
    );
  });

  it("cross-filters sibling Visuals on Table cell and Bar Chart clicks, renders filter pills, scopes per Page, and resets cleanly", async () => {
    const queryCalls: Array<{ visualId: string; filters: CrossFilter[] }> = [];

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "query_visual") throw new Error(`unexpected: ${cmd}`);
      const { visualId, filters = [] } = args as {
        visualId: string;
        filters?: CrossFilter[];
      };
      queryCalls.push({ visualId, filters });
      if (visualId === "vis-table") {
        return {
          kind: "table",
          columns: [
            {
              datasetId: "ds-acc",
              datasetName: "Accounts",
              column: "Name",
              label: "Accounts.Name",
              duckdbType: "VARCHAR",
              salesforceType: "string",
            },
            {
              datasetId: "ds-lines",
              datasetName: "Opp Lines",
              column: "New_ARR__c",
              label: "Opp Lines.New_ARR__c",
              duckdbType: "DECIMAL(16,2)",
              salesforceType: "currency",
            },
          ],
          rows: [
            ["Acme Corp", "3500.00"],
            [null, "100.00"],
          ],
          totalRows: 2,
          offset: 0,
          limit: 50,
          appliedFilterCount: filters.length,
        };
      }
      return {
        kind: "barChart",
        dimensionLabel: "Accounts.Name",
        valueLabel: "SUM(Opp Lines.New_ARR__c)",
        categories: ["Acme Corp", "Globex"],
        values: [3500, 750],
        appliedFilterCount: filters.length,
      };
    });

    const multiPageReports: Report[] = [
      {
        ...SAMPLE_REPORTS[0],
        pages: [
          SAMPLE_REPORTS[0].pages[0],
          { id: "page-2", name: "Page 2", visuals: [] },
        ],
      },
    ];

    const noop = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <ReportView
        reports={multiPageReports}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={vi.fn()}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    const acmeCell = await screen.findByTitle(
      "Click to cross-filter by Accounts.Name = Acme Corp",
    );
    expect(queryCalls).toHaveLength(2);
    expect(screen.queryByText("Filtered")).not.toBeInTheDocument();

    // Clicking a Table cell cross-filters sibling Bar Chart (and does NOT re-query Table itself)
    fireEvent.click(acmeCell);

    const filterBar = await screen.findByRole("region", {
      name: "Active cross-filters",
    });
    expect(filterBar).toHaveTextContent(/Accounts\.Name = Acme Corp/i);

    await waitFor(() => expect(queryCalls).toHaveLength(3));
    expect(queryCalls[2]).toEqual({
      visualId: "vis-bar",
      filters: [
        {
          sourceVisualId: "vis-table",
          field: { datasetId: "ds-acc", column: "Name" },
          value: "Acme Corp",
        },
      ],
    });
    expect(await screen.findByText("Filtered")).toBeInTheDocument();

    // Clicking the same Table cell again toggles the cross-filter OFF
    fireEvent.click(acmeCell);
    expect(
      screen.queryByRole("region", { name: "Active cross-filters" }),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(queryCalls).toHaveLength(4));
    expect(queryCalls[3]).toEqual({ visualId: "vis-bar", filters: [] });

    // Clicking a NULL cell cross-filters with value: null and displays `(Blank)` pill
    fireEvent.click(
      screen.getByTitle("Click to cross-filter by Accounts.Name = (Blank)"),
    );
    expect(
      await screen.findByRole("region", { name: "Active cross-filters" }),
    ).toHaveTextContent(/Accounts\.Name = \(Blank\)/i);
    await waitFor(() => expect(queryCalls).toHaveLength(5));
    expect(queryCalls[4]).toEqual({
      visualId: "vis-bar",
      filters: [
        {
          sourceVisualId: "vis-table",
          field: { datasetId: "ds-acc", column: "Name" },
          value: null,
        },
      ],
    });

    // Clicking a bar in the Bar Chart adds a second filter pill and cross-filters the sibling Table
    const chartHost = container.querySelector(
      '[data-echarts-host="true"]',
    ) as HTMLElement;
    expect(chartHost).not.toBeNull();
    const chartInstance = echarts.getInstanceByDom(chartHost);
    expect(chartInstance).toBeDefined();
    (
      chartInstance as unknown as {
        trigger: (event: string, payload: Record<string, unknown>) => void;
      }
    ).trigger("click", { name: "Globex", dataIndex: 1 });

    await waitFor(() =>
      expect(
        screen.getByRole("region", { name: "Active cross-filters" }),
      ).toHaveTextContent(/Accounts\.Name = Globex/i),
    );
    await waitFor(() => expect(queryCalls).toHaveLength(6));
    expect(queryCalls[5]).toEqual({
      visualId: "vis-table",
      filters: [
        {
          sourceVisualId: "vis-bar",
          field: { datasetId: "ds-acc", column: "Name" },
          value: "Globex",
        },
      ],
    });

    // Switching to Page 2 isolates Page 1's cross-filters
    fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
    expect(
      screen.queryByRole("region", { name: "Active cross-filters" }),
    ).not.toBeInTheDocument();

    // Switching back to Page 1 restores pills; removing 1 pill then clearing all resets siblings
    fireEvent.click(screen.getByRole("button", { name: "Page 1" }));
    expect(
      await screen.findByRole("region", { name: "Active cross-filters" }),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByLabelText("Remove filter Accounts.Name = (Blank)"),
    );
    expect(
      screen.queryByLabelText("Remove filter Accounts.Name = (Blank)"),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear all filters" }));
    expect(
      screen.queryByRole("region", { name: "Active cross-filters" }),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      const latestTable = [...queryCalls]
        .reverse()
        .find((c) => c.visualId === "vis-table");
      expect(latestTable?.filters).toEqual([]);
    });
  });

  it("renders expanded Visualizations gallery (KPI Card, Matrix, Scatter, Stacked Column, Table Totals) and switches types preserving bindings", async () => {
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "query_visual") throw new Error(`unexpected: ${cmd}`);
      const { visualId } = args as { visualId: string };
      if (visualId === "vis-kpi") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Opp Lines.New_ARR__c)",
          value: 4250,
          recordCount: 3,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 0,
        };
      }
      if (visualId === "vis-matrix") {
        return {
          kind: "matrix",
          rowLabels: ["Accounts.Name"],
          columnLabels: ["Opp Lines.OpportunityId"],
          valueSpecs: [
            {
              label: "SUM(Opp Lines.New_ARR__c)",
              field: { datasetId: "ds-lines", column: "New_ARR__c" },
              aggregation: "sum",
            },
          ],
          columnKeys: [["0061"], ["0062"]],
          rows: [
            {
              rowKeys: ["Acme Corp"],
              cells: [[3500], [null]],
              rowTotals: [3500],
            },
            {
              rowKeys: ["Globex"],
              cells: [[null], [750]],
              rowTotals: [750],
            },
          ],
          columnTotals: [[3500], [750]],
          grandTotals: [4250],
          totalRowGroups: 2,
          totalColumnGroups: 2,
          showRowTotals: true,
          showColumnTotals: true,
          appliedFilterCount: 0,
        };
      }
      if (visualId === "vis-table-totals") {
        return {
          kind: "table",
          columns: [
            {
              datasetId: "ds-acc",
              datasetName: "Accounts",
              column: "Name",
              label: "Accounts.Name",
              duckdbType: "VARCHAR",
              salesforceType: "string",
            },
            {
              datasetId: "ds-lines",
              datasetName: "Opp Lines",
              column: "New_ARR__c",
              label: "Opp Lines.New_ARR__c",
              duckdbType: "DECIMAL(16,2)",
              salesforceType: "currency",
            },
          ],
          rows: [
            ["Acme Corp", "3500.00"],
            ["Globex", "750.00"],
          ],
          totals: [null, "4250.00"],
          totalRows: 2,
          offset: 0,
          limit: 50,
          appliedFilterCount: 0,
        };
      }
      return {
        kind: "seriesChart",
        dimensionLabel: "Accounts.Name",
        legendLabel: null,
        valueLabels: ["SUM(Opp Lines.New_ARR__c)"],
        secondaryValueLabels: [],
        categories: ["Acme Corp", "Globex"],
        series: [
          {
            name: "SUM(Opp Lines.New_ARR__c)",
            legendValue: null,
            renderAs: "bar",
            yAxisIndex: 0,
            values: [3500, 750],
          },
        ],
        appliedFilterCount: 0,
      };
    });

    const galleryReports: Report[] = [
      {
        id: "rep-g",
        name: "Gallery Report",
        pages: [
          {
            id: "page-g",
            name: "Page 1",
            visuals: [
              {
                id: "vis-kpi",
                title: "Total ARR",
                layout: { colSpan: 4, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: { datasetId: "ds-lines", column: "New_ARR__c" },
                  aggregation: "sum",
                  format: "currency",
                  decimals: 0,
                  prefix: null,
                  suffix: null,
                },
              },
              {
                id: "vis-matrix",
                title: "ARR Matrix",
                layout: { colSpan: 8, rowSpan: 1 },
                config: {
                  kind: "matrix",
                  rows: [{ datasetId: "ds-acc", column: "Name" }],
                  columns: [{ datasetId: "ds-lines", column: "OpportunityId" }],
                  values: [
                    {
                      field: { datasetId: "ds-lines", column: "New_ARR__c" },
                      aggregation: "sum",
                    },
                  ],
                  sortDirection: "desc",
                  rowLimit: 100,
                  columnLimit: 25,
                  showRowTotals: true,
                  showColumnTotals: true,
                },
              },
              {
                id: "vis-table-totals",
                title: "Deals Table",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "table",
                  columns: [
                    { datasetId: "ds-acc", column: "Name" },
                    { datasetId: "ds-lines", column: "New_ARR__c" },
                  ],
                  sortBy: null,
                  sortDirection: "desc",
                  pageSize: 50,
                  showTotals: true,
                },
              },
            ],
          },
        ],
      },
    ];

    const onSaveVisual = vi.fn().mockImplementation(
      async (_r, _p, input): Promise<Visual> => ({
        id: input.id ?? "vis-new",
        title: input.title,
        layout: input.layout,
        config: input.config,
      }),
    );
    const noop = vi.fn().mockResolvedValue(undefined);

    render(
      <ReportView
        reports={galleryReports}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    // All 15 visualization gallery buttons exist
    const gallery = screen.getByRole("group", {
      name: "Visualizations gallery",
    });
    expect(gallery.querySelectorAll("button")).toHaveLength(15);
    for (const name of [
      "Clustered Column",
      "Stacked Column",
      "Clustered Bar",
      "Stacked Bar",
      "Line",
      "Area",
      "Combo",
      "KPI Card",
      "Pie",
      "Donut",
      "Funnel",
      "Treemap",
      "Scatter",
      "Table",
      "Matrix",
    ]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }

    // KPI Card renders formatted currency headline & record count
    expect(await screen.findByTestId("kpi-card-visual")).toHaveTextContent(
      "$4,250",
    );
    expect(screen.getByTestId("kpi-card-visual")).toHaveTextContent(
      "3 records",
    );

    // Matrix renders rows, pivot columns, row/column/grand totals
    const matrixEl = await screen.findByTestId("matrix-visual");
    expect(matrixEl).toHaveTextContent("Acme Corp");
    expect(matrixEl).toHaveTextContent("0061");
    expect(matrixEl).toHaveTextContent("4,250");

    // Table renders sticky Totals row
    const totalsRow = await screen.findByTestId("table-totals-row");
    expect(totalsRow).toHaveTextContent("Total");
    expect(totalsRow).toHaveTextContent("4250.00");

    // Select the Matrix visual and switch it to Stacked Column -> preserves Row->Dimension, Col->Legend, Value->Values!
    fireEvent.click(screen.getByText("ARR Matrix"));
    fireEvent.click(screen.getByRole("button", { name: "Stacked Column" }));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-g",
      "page-g",
      expect.objectContaining({
        id: "vis-matrix",
        config: expect.objectContaining({
          kind: "stackedColumn",
          dimension: { datasetId: "ds-acc", column: "Name" },
          legend: { datasetId: "ds-lines", column: "OpportunityId" },
          values: [
            {
              field: { datasetId: "ds-lines", column: "New_ARR__c" },
              aggregation: "sum",
            },
          ],
        }),
      }),
    );

    // Clicking a Matrix row cross-filters sibling Visuals cleanly
    fireEvent.click(
      within(matrixEl).getByTitle(
        "Click to cross-filter by Accounts.Name = Acme Corp",
      ),
    );
    expect(
      await screen.findByRole("region", { name: "Active cross-filters" }),
    ).toHaveTextContent(/Accounts\.Name = Acme Corp/i);
  });

  it("lets users select DateGranularity on date wells, persists it, and cross-filters siblings with bucketed date chips", async () => {
    const dateDatasets: DatasetSummary[] = [
      {
        id: "ds-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, StageName, Amount, CloseDate FROM Opportunity",
        maxRows: 1000,
        rowCount: 3,
        columns: [
          { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
          { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
          {
            name: "Amount",
            duckdbType: "DECIMAL(18,2)",
            salesforceType: "currency",
          },
          { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
        ],
      },
    ];

    const queryCalls: Array<{ visualId: string; filters: CrossFilter[] }> = [];
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "query_visual") throw new Error(`unexpected: ${cmd}`);
      const { visualId, filters } = args as {
        visualId: string;
        filters: CrossFilter[];
      };
      queryCalls.push({ visualId, filters });
      if (visualId === "vis-col") {
        return {
          kind: "seriesChart",
          dimensionLabel: "CloseDate (Quarter)",
          legendLabel: null,
          valueLabels: ["SUM(Amount)"],
          secondaryValueLabels: [],
          categories: ["2025-Q1", "2025-Q2"],
          series: [
            {
              name: "SUM(Amount)",
              legendValue: null,
              renderAs: "bar",
              yAxisIndex: 0,
              values: [650, 600],
            },
          ],
          appliedFilterCount: 0,
        };
      }
      return {
        kind: "table",
        columns: [
          {
            datasetId: "ds-opp",
            datasetName: "Opportunities",
            column: "Id",
            label: "Id",
            duckdbType: "VARCHAR",
            salesforceType: "id",
          },
        ],
        rows: [["O2"]],
        totalRows: 1,
        offset: 0,
        limit: 50,
        appliedFilterCount: filters.length,
      };
    });

    let currentReports: Report[] = [
      {
        id: "rep-date",
        name: "Date Report",
        pages: [
          {
            id: "page-date",
            name: "Page 1",
            visuals: [
              {
                id: "vis-col",
                title: "Pipeline by CloseDate",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "clusteredColumn",
                  dimension: { datasetId: "ds-opp", column: "CloseDate" },
                  legend: { datasetId: "ds-opp", column: "StageName" },
                  values: [
                    {
                      field: { datasetId: "ds-opp", column: "Amount" },
                      aggregation: "sum",
                    },
                  ],
                  sortBy: "category",
                  sortDirection: "asc",
                  limit: 25,
                },
              },
              {
                id: "vis-tbl",
                title: "Opp Details",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "table",
                  columns: [{ datasetId: "ds-opp", column: "Id" }],
                  sortBy: null,
                  sortDirection: "desc",
                  pageSize: 50,
                  showTotals: false,
                },
              },
            ],
          },
        ],
      },
    ];

    const onSaveVisual = vi.fn(
      async (_repId: string, _pageId: string, input: VisualInput) => {
        const updated: Visual = {
          id: input.id ?? "vis-new",
          title: input.title,
          layout: input.layout ?? { colSpan: 6, rowSpan: 1 },
          config: input.config,
        };
        currentReports = currentReports.map((r) => ({
          ...r,
          pages: r.pages.map((p) => ({
            ...p,
            visuals: p.visuals.map((v) => (v.id === updated.id ? updated : v)),
          })),
        }));
        return updated;
      },
    );

    const { container, rerender } = render(
      <ReportView
        reports={currentReports}
        datasets={dateDatasets}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />,
    );

    // Date grouping pills render for CloseDate (DATE) but NOT for StageName (VARCHAR)
    const dateGroup = await screen.findByRole("group", {
      name: "Date grouping for Opportunities.CloseDate",
    });
    expect(dateGroup).toBeInTheDocument();
    expect(
      screen.queryByRole("group", {
        name: "Date grouping for Opportunities.StageName",
      }),
    ).toBeNull();

    // Selecting Qtr persists dateGranularity: "quarter"
    fireEvent.click(within(dateGroup).getByRole("button", { name: "Qtr" }));
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-date",
        "page-date",
        expect.objectContaining({
          id: "vis-col",
          config: expect.objectContaining({
            dimension: {
              datasetId: "ds-opp",
              column: "CloseDate",
              dateGranularity: "quarter",
            },
          }),
        }),
      ),
    );

    rerender(
      <ReportView
        reports={currentReports}
        datasets={dateDatasets}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />,
    );

    // Clicking bucketed bar 2025-Q1 shows labeled cross-filter chip and forwards dateGranularity to sibling query
    const chartHost = container.querySelector(
      '[data-echarts-host="true"]',
    ) as HTMLElement;
    expect(chartHost).not.toBeNull();
    const chartInstance = echarts.getInstanceByDom(chartHost);
    expect(chartInstance).toBeDefined();
    (
      chartInstance as unknown as {
        trigger: (event: string, payload: Record<string, unknown>) => void;
      }
    ).trigger("click", { name: "2025-Q1", dataIndex: 0 });

    const filterRegion = await screen.findByRole("region", {
      name: "Active cross-filters",
    });
    expect(filterRegion).toHaveTextContent(
      /Opportunities\.CloseDate \(Quarter\) = 2025-Q1/i,
    );

    await waitFor(() => {
      const latestTbl = [...queryCalls]
        .reverse()
        .find((c) => c.visualId === "vis-tbl");
      expect(latestTbl?.filters).toEqual([
        {
          sourceVisualId: "vis-col",
          field: {
            datasetId: "ds-opp",
            column: "CloseDate",
            dateGranularity: "quarter",
          },
          value: "2025-Q1",
        },
      ]);
    });
  });

  it("adds, toggles Include/Exclude, updates, badges, and removes per-Visual Visual Filters in the Inspector", async () => {
    const oppDatasets: DatasetSummary[] = [
      {
        id: "ds-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, StageName, Amount FROM Opportunity",
        maxRows: 1000,
        rowCount: 3,
        columns: [
          { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
          {
            name: "Amount",
            duckdbType: "DECIMAL(18,2)",
            salesforceType: "currency",
          },
        ],
      },
    ];

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "query_field_options") {
        const { mode } = args as { mode: string };
        if (mode === "numericRange") {
          return { kind: "numericRange", min: 100, max: 10000 };
        }
        return {
          kind: "categorical",
          options: [
            { value: "Closed Won", count: 5 },
            { value: "Closed Lost", count: 2 },
          ],
          hasNull: true,
          nullCount: 1,
          totalDistinct: 2,
          truncated: false,
        };
      }
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 5000,
          recordCount: 5,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 1,
        };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    let currentReports: Report[] = [
      {
        id: "rep-vf",
        name: "VF Report",
        pages: [
          {
            id: "page-vf",
            name: "Page 1",
            visuals: [
              {
                id: "vis-kpi",
                title: "Pipeline KPI",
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
                filters: [],
              },
            ],
          },
        ],
      },
    ];

    const onSaveVisual = vi.fn(
      async (_repId: string, _pageId: string, input: VisualInput) => {
        const updated: Visual = {
          id: input.id ?? "vis-kpi",
          title: input.title,
          layout: input.layout,
          config: input.config,
          filters: input.filters ?? [],
        };
        currentReports = currentReports.map((r) => ({
          ...r,
          pages: r.pages.map((p) => ({
            ...p,
            visuals: p.visuals.map((v) => (v.id === updated.id ? updated : v)),
          })),
        }));
        return updated;
      },
    );

    const renderView = () => (
      <ReportView
        reports={currentReports}
        datasets={oppDatasets}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />
    );

    const { rerender } = render(renderView());

    const vfSection = await screen.findByRole("region", {
      name: "Filters on this Visual",
    });

    // Add a categorical Visual Filter on StageName
    fireEvent.click(within(vfSection).getByRole("button", { name: "+ Add Filter" }));
    fireEvent.click(within(vfSection).getByRole("button", { name: "Add Visual Filter" }));

    await waitFor(() => expect(onSaveVisual).toHaveBeenCalledTimes(1));
    rerender(renderView());

    // Options load via query_field_options; toggle Exclude mode and check Closed Lost
    const closedLostCheckbox = await within(vfSection).findByLabelText(/Closed Lost/i);
    fireEvent.click(within(vfSection).getByRole("button", { name: "Exclude" }));
    await waitFor(() => expect(onSaveVisual).toHaveBeenCalledTimes(2));
    rerender(renderView());

    fireEvent.click(closedLostCheckbox);
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenLastCalledWith(
        "rep-vf",
        "page-vf",
        expect.objectContaining({
          id: "vis-kpi",
          filters: [
            expect.objectContaining({
              field: { datasetId: "ds-opp", column: "StageName" },
              condition: {
                kind: "categorical",
                values: ["Closed Lost"],
                includeNull: false,
                exclude: true,
              },
            }),
          ],
        }),
      ),
    );
    rerender(renderView());

    // Visual card header displays "1 Visual Filter" badge and Inspector shows summary
    expect(await screen.findByText("1 Visual Filter")).toBeInTheDocument();
    expect(vfSection).toHaveTextContent(/Excludes Closed Lost/i);

    // Add a NumericRange Visual Filter on Amount -> validates min <= max, applies, shows plural badge
    fireEvent.click(within(vfSection).getByRole("button", { name: "+ Add Filter" }));
    fireEvent.change(
      within(vfSection).getByLabelText("Visual Filter Field"),
      { target: { value: "ds-opp::Amount" } },
    );
    fireEvent.click(within(vfSection).getByRole("button", { name: "Add Visual Filter" }));
    await waitFor(() => expect(onSaveVisual).toHaveBeenCalledTimes(4));
    rerender(renderView());

    const minInput = await within(vfSection).findByLabelText(
      "Minimum for Opportunities.Amount",
    );
    const maxInput = within(vfSection).getByLabelText(
      "Maximum for Opportunities.Amount",
    );
    fireEvent.change(minInput, { target: { value: "500" } });
    fireEvent.change(maxInput, { target: { value: "100" } });
    fireEvent.click(within(vfSection).getByRole("button", { name: "Apply" }));
    expect(await within(vfSection).findByRole("alert")).toHaveTextContent(
      /Minimum cannot exceed maximum/i,
    );

    fireEvent.change(minInput, { target: { value: "250" } });
    fireEvent.change(maxInput, { target: { value: "2500" } });
    fireEvent.click(within(vfSection).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(onSaveVisual).toHaveBeenCalledTimes(5));
    rerender(renderView());
    expect(await screen.findByText("2 Visual Filters")).toBeInTheDocument();

    // Removing both Visual Filters clears them and drops the badge
    fireEvent.click(
      within(vfSection).getByRole("button", {
        name: "Remove Visual Filter Opportunities.Amount",
      }),
    );
    await waitFor(() => expect(onSaveVisual).toHaveBeenCalledTimes(6));
    rerender(renderView());
    expect(await screen.findByText("1 Visual Filter")).toBeInTheDocument();

    fireEvent.click(
      within(vfSection).getByRole("button", {
        name: "Remove Visual Filter Opportunities.StageName",
      }),
    );
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenLastCalledWith(
        "rep-vf",
        "page-vf",
        expect.objectContaining({ id: "vis-kpi", filters: [] }),
      ),
    );
    rerender(renderView());
    expect(screen.queryByText(/^\d+ Visual Filters?$/)).toBeNull();
  });

  it("exports Visual data to CSV/XLSX and Page data to multi-worksheet XLSX via Tauri IPC", async () => {
    const exportCalls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    invokeMock.mockImplementation(async (cmd, args) => {
      exportCalls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 4200,
          recordCount: 4,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 0,
        };
      }
      if (cmd === "pick_export_csv_path") return "/tmp/Pipeline_KPI.csv";
      if (cmd === "pick_export_xlsx_path") return "/tmp/Sales_Page_1.xlsx";
      if (cmd === "export_visual_csv") {
        return {
          path: "/tmp/Pipeline_KPI.csv",
          rowsExported: 1,
          sheetCount: 1,
          truncated: false,
        };
      }
      if (cmd === "export_visual_xlsx") {
        return {
          path: "/tmp/Sales_Page_1.xlsx",
          rowsExported: 1,
          sheetCount: 1,
          truncated: false,
        };
      }
      if (cmd === "export_page_xlsx") {
        return {
          path: "/tmp/Sales_Page_1.xlsx",
          rowsExported: 12,
          sheetCount: 2,
          truncated: false,
        };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const reports: Report[] = [
      {
        id: "rep-exp",
        name: "Sales",
        pages: [
          {
            id: "page-exp",
            name: "Page 1",
            visuals: [
              {
                id: "vis-kpi",
                title: "Pipeline KPI",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: { datasetId: "ds-acc", column: "Name" },
                  measureId: null,
                  aggregation: "count",
                  format: "number",
                  decimals: 0,
                  prefix: null,
                  suffix: null,
                },
              },
            ],
          },
        ],
      },
    ];

    render(
      <ReportView
        reports={reports}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />,
    );

    const csvBtn = await screen.findByRole("button", {
      name: "Export Pipeline KPI to CSV",
    });
    await waitFor(() => expect(csvBtn).not.toBeDisabled());
    fireEvent.click(csvBtn);

    expect(await screen.findByRole("status")).toHaveTextContent(
      /Exported 1 rows from "Pipeline KPI" to Pipeline_KPI\.csv/i,
    );
    expect(
      exportCalls.some(
        (c) =>
          c.cmd === "export_visual_csv" &&
          c.args.visualId === "vis-kpi" &&
          c.args.path === "/tmp/Pipeline_KPI.csv",
      ),
    ).toBe(true);

    // Single-Visual Excel export
    fireEvent.click(
      screen.getByRole("button", { name: "Export Pipeline KPI to Excel" }),
    );
    await waitFor(() =>
      expect(
        exportCalls.some(
          (c) =>
            c.cmd === "export_visual_xlsx" &&
            c.args.visualId === "vis-kpi" &&
            c.args.path === "/tmp/Sales_Page_1.xlsx",
        ),
      ).toBe(true),
    );

    // Multi-worksheet Page Excel export
    fireEvent.click(screen.getByRole("button", { name: "Export Page (.xlsx)" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      /Exported 12 rows across 2 worksheets to Sales_Page_1\.xlsx/i,
    );
    expect(
      exportCalls.some(
        (c) =>
          c.cmd === "export_page_xlsx" &&
          c.args.pageId === "page-exp" &&
          c.args.path === "/tmp/Sales_Page_1.xlsx",
      ),
    ).toBe(true);
  });

  it("handles cancelled export dialog, forwards active cross-filters, and surfaces export errors", async () => {
    const exportCalls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    let csvPickCount = 0;
    invokeMock.mockImplementation(async (cmd, args) => {
      exportCalls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 4200,
          recordCount: 4,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 1,
        };
      }
      if (cmd === "pick_export_csv_path") {
        csvPickCount += 1;
        return csvPickCount === 1 ? null : "/tmp/Pipeline_KPI.csv";
      }
      if (cmd === "export_visual_csv") {
        throw new Error("export error: permission denied");
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const reports: Report[] = [
      {
        id: "rep-exp",
        name: "Sales",
        pages: [
          {
            id: "page-exp",
            name: "Page 1",
            visuals: [
              {
                id: "vis-kpi",
                title: "Pipeline KPI",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: { datasetId: "ds-acc", column: "Name" },
                  measureId: null,
                  aggregation: "count",
                  format: "number",
                  decimals: 0,
                  prefix: null,
                  suffix: null,
                },
              },
              {
                id: "vis-other",
                title: "Account Breakdown",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "barChart",
                  dimension: { datasetId: "ds-acc", column: "Name" },
                  valueField: { datasetId: "ds-acc", column: "Name" },
                  measureId: null,
                  aggregation: "count",
                  sortDirection: "desc",
                  limit: 25,
                },
              },
            ],
          },
        ],
      },
    ];

    const activeFilter = {
      sourceVisualId: "vis-other",
      field: { datasetId: "ds-acc", column: "Name" },
      value: "Acme",
    };

    render(
      <ReportView
        reports={reports}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        pageFiltersByKey={{ "rep-exp:page-exp": [activeFilter] }}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />,
    );

    const csvBtn = await screen.findByRole("button", {
      name: "Export Pipeline KPI to CSV",
    });
    await waitFor(() => expect(csvBtn).not.toBeDisabled());

    // First click: user cancels file dialog -> no export_visual_csv IPC call
    fireEvent.click(csvBtn);
    await waitFor(() => expect(csvPickCount).toBe(1));
    expect(exportCalls.some((c) => c.cmd === "export_visual_csv")).toBe(false);

    // Second click: dialog returns a path, export fails -> alert banner shown & cross-filter forwarded
    fireEvent.click(csvBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /permission denied/i,
    );
    const failedCall = exportCalls.find((c) => c.cmd === "export_visual_csv");
    expect(failedCall?.args.filters).toEqual([activeFilter]);
  });

  it("exports active Page snapshot to high-DPI PNG and landscape PDF from the toolbar", async () => {
    const deferredPng: { resolve: ((v: unknown) => void) | null } = {
      resolve: null,
    };
    let pdfPickCount = 0;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    invokeMock.mockImplementation(async (cmd, args) => {
      calls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 4200,
          recordCount: 4,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 0,
        };
      }
      if (cmd === "pick_export_png_path") return "/tmp/Sales_Page_1.png";
      if (cmd === "pick_export_pdf_path") {
        pdfPickCount += 1;
        return pdfPickCount === 1 ? null : "/tmp/Sales_Page_1.pdf";
      }
      if (cmd === "export_page_png") {
        return new Promise((resolve) => {
          deferredPng.resolve = resolve;
        });
      }
      if (cmd === "export_page_pdf") {
        return {
          path: "/tmp/Sales_Page_1.pdf",
          width: 2880,
          height: 820,
          bytesWritten: 23456,
        };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    // Stub 2D canvas in jsdom so the compositor renders cleanly
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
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
      measureText: (t: string) => ({ width: t.length * 6.5 }),
      fillText: vi.fn(),
      drawImage: vi.fn(),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.toDataURL = vi.fn((type?: string) =>
      type === "image/jpeg"
        ? "data:image/jpeg;base64,/9j/TEST"
        : "data:image/png;base64,iVBORTEST",
    );

    try {
      const reports: Report[] = [
        {
          id: "rep-snap",
          name: "Sales",
          pages: [
            {
              id: "page-snap",
              name: "Page 1",
              visuals: [
                {
                  id: "vis-kpi",
                  title: "Pipeline KPI",
                  layout: { colSpan: 6, rowSpan: 1 },
                  config: {
                    kind: "kpiCard",
                    valueField: { datasetId: "ds-acc", column: "Name" },
                    measureId: null,
                    aggregation: "count",
                    format: "number",
                    decimals: 0,
                    prefix: null,
                    suffix: null,
                  },
                },
              ],
            },
          ],
        },
      ];

      render(
        <ReportView
          reports={reports}
          datasets={SAMPLE_DATASETS}
          dataVersion={1}
          onCreateReport={vi.fn()}
          onDeleteReport={vi.fn()}
          onCreatePage={vi.fn()}
          onDeletePage={vi.fn()}
          onSaveVisual={vi.fn()}
          onDeleteVisual={vi.fn()}
          onReorderVisuals={vi.fn()}
        />,
      );

      await screen.findByText("$4,200");

      fireEvent.click(screen.getByRole("button", { name: "Export PNG" }));
      const busyBtn = await screen.findByRole("button", {
        name: "Exporting PNG…",
      });
      expect(busyBtn).toBeDisabled();
      expect(busyBtn).toHaveAttribute("aria-busy", "true");

      deferredPng.resolve?.({
        path: "/tmp/Sales_Page_1.png",
        width: 2880,
        height: 820,
        bytesWritten: 12345,
      });

      expect(await screen.findByRole("status")).toHaveTextContent(
        /Exported "Page 1" \(2880×820 PNG\) to Sales_Page_1\.png/i,
      );
      expect(
        calls.some(
          (c) =>
            c.cmd === "export_page_png" &&
            c.args.path === "/tmp/Sales_Page_1.png" &&
            c.args.pngBase64 === "data:image/png;base64,iVBORTEST",
        ),
      ).toBe(true);

      // Cancelled PDF dialog triggers no export_page_pdf call
      fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
      await waitFor(() => expect(pdfPickCount).toBe(1));
      expect(calls.some((c) => c.cmd === "export_page_pdf")).toBe(false);

      // Confirmed PDF dialog writes landscape PDF
      fireEvent.click(screen.getByRole("button", { name: "Export PDF" }));
      expect(await screen.findByRole("status")).toHaveTextContent(
        /Exported "Page 1" as landscape PDF to Sales_Page_1\.pdf/i,
      );
      expect(
        calls.some(
          (c) =>
            c.cmd === "export_page_pdf" &&
            c.args.path === "/tmp/Sales_Page_1.pdf" &&
            c.args.title === "Sales — Page 1" &&
            c.args.imageBase64 === "data:image/jpeg;base64,/9j/TEST",
        ),
      ).toBe(true);
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    }
  });

  it("exports multi-Page full Report to landscape PDF including inactive Pages without switching view", async () => {
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    const origImage = globalThis.Image;
    const fillTextHistory: string[] = [];
    const loadedImageSrcs: string[] = [];

    class FakeImage {
      naturalWidth = 640;
      naturalHeight = 240;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        loadedImageSrcs.push(value);
        queueMicrotask(() => this.onload?.());
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;

    const stubCtx = {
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
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillText: vi.fn((text: string) => {
        fillTextHistory.push(text);
      }),
      drawImage: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "top",
    } as unknown as CanvasRenderingContext2D;

    HTMLCanvasElement.prototype.getContext = vi.fn(
      () => stubCtx,
    ) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    let encodedCount = 0;
    HTMLCanvasElement.prototype.toDataURL = vi.fn((type?: string) => {
      encodedCount += 1;
      return type === "image/jpeg"
        ? `data:image/jpeg;base64,/9j/PAGE${encodedCount}`
        : `data:image/png;base64,iVBORPAGE${encodedCount}`;
    }) as unknown as typeof HTMLCanvasElement.prototype.toDataURL;

    try {
      const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
      let pdfPickCount = 0;

      invokeMock.mockImplementation(async (cmd, args) => {
        const record = (args ?? {}) as Record<string, unknown>;
        calls.push({ cmd, args: record });

        if (cmd === "query_visual") {
          if (record.pageId === "page-1") {
            return {
              kind: "kpiCard",
              valueLabel: "SUM(Amount)",
              value: 4200,
              recordCount: 4,
              format: "currency",
              decimals: 0,
              prefix: null,
              suffix: null,
              appliedFilterCount: 0,
            };
          }
          if (record.pageId === "page-2") {
            return {
              kind: "barChart",
              dimensionLabel: "Industry",
              valueLabel: "COUNT(Name)",
              categories: ["Tech", "Finance"],
              values: [10, 5],
              appliedFilterCount: 1,
            };
          }
        }
        if (cmd === "pick_export_pdf_path") {
          pdfPickCount += 1;
          return pdfPickCount === 1 ? null : "/tmp/Executive_Sales.pdf";
        }
        if (cmd === "export_report_pdf") {
          const imgs = record.imagesBase64 as string[];
          return {
            path: record.path,
            pageCount: imgs.length,
            bytesWritten: 98765,
          };
        }
        throw new Error(`unexpected cmd: ${cmd}`);
      });

      const reports: Report[] = [
        {
          id: "rep-multi",
          name: "Executive Sales",
          pages: [
            {
              id: "page-1",
              name: "Overview",
              visuals: [
                {
                  id: "vis-kpi",
                  title: "Pipeline KPI",
                  layout: { colSpan: 6, rowSpan: 1 },
                  config: {
                    kind: "kpiCard",
                    valueField: { datasetId: "ds-acc", column: "Name" },
                    measureId: null,
                    aggregation: "count",
                    format: "number",
                    decimals: 0,
                    prefix: null,
                    suffix: null,
                  },
                },
              ],
            },
            {
              id: "page-2",
              name: "Industry Breakdown",
              slicers: [
                {
                  id: "sl-ind",
                  title: "Industry",
                  field: { datasetId: "ds-acc", column: "Industry" },
                  mode: "categorical",
                  selection: {
                    kind: "categorical",
                    values: ["Tech"],
                    includeNull: false,
                  },
                },
              ],
              visuals: [
                {
                  id: "vis-bar",
                  title: "Accounts by Industry",
                  layout: { colSpan: 8, rowSpan: 1 },
                  config: {
                    kind: "barChart",
                    dimension: { datasetId: "ds-acc", column: "Industry" },
                    valueField: { datasetId: "ds-acc", column: "Name" },
                    measureId: null,
                    aggregation: "count",
                    sortDirection: "desc",
                    limit: 25,
                  },
                },
              ],
            },
          ],
        },
      ];

      render(
        <ReportView
          reports={reports}
          datasets={SAMPLE_DATASETS}
          dataVersion={1}
          onCreateReport={vi.fn()}
          onDeleteReport={vi.fn()}
          onCreatePage={vi.fn()}
          onDeletePage={vi.fn()}
          onSaveVisual={vi.fn()}
          onDeleteVisual={vi.fn()}
          onReorderVisuals={vi.fn()}
        />,
      );

      await screen.findByText("$4,200");

      // Cancelled dialog does not query inactive Page 2 or invoke export_report_pdf
      fireEvent.click(
        screen.getByRole("button", { name: "Export Report PDF" }),
      );
      await waitFor(() => expect(pdfPickCount).toBe(1));
      expect(
        calls.some((c) => c.cmd === "query_visual" && c.args.pageId === "page-2"),
      ).toBe(false);
      expect(calls.some((c) => c.cmd === "export_report_pdf")).toBe(false);

      // Confirmed dialog renders both Pages (including querying inactive Page 2) into a 2-page PDF
      fireEvent.click(
        screen.getByRole("button", { name: "Export Report PDF" }),
      );
      expect(await screen.findByRole("status")).toHaveTextContent(
        /Exported "Executive Sales" \(2 pages PDF\) to Executive_Sales\.pdf/i,
      );

      expect(
        calls.some(
          (c) =>
            c.cmd === "query_visual" &&
            c.args.pageId === "page-2" &&
            c.args.visualId === "vis-bar",
        ),
      ).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.cmd === "export_report_pdf" &&
            c.args.path === "/tmp/Executive_Sales.pdf" &&
            c.args.title === "Executive Sales" &&
            Array.isArray(c.args.imagesBase64) &&
            (c.args.imagesBase64 as string[]).length === 2,
        ),
      ).toBe(true);

      // Page numbers rendered in multi-Page headers, offscreen ECharts SVG drawn on Page 2,
      // and active Page stays on Overview
      expect(fillTextHistory.some((t) => t.startsWith("Page 1 of 2 · Exported "))).toBe(true);
      expect(fillTextHistory.some((t) => t.startsWith("Page 2 of 2 · Exported "))).toBe(true);
      expect(loadedImageSrcs.some((src) => src.startsWith("data:image/svg+xml"))).toBe(true);
      expect(stubCtx.drawImage).toHaveBeenCalledTimes(1);
      expect(screen.getByText("$4,200")).toBeInTheDocument();
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
      HTMLCanvasElement.prototype.toDataURL = origToDataURL;
      globalThis.Image = origImage;
    }
  });

  it("supports Report/Page rename & reorder, Visual duplicate, drag/resize snap grid, and Undo/Redo shortcuts", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 4200,
          recordCount: 4,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 0,
        };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const onRenameReport = vi.fn().mockImplementation(async (id, name) => ({
      id,
      name,
      pages: [],
    }));
    const onRenamePage = vi.fn().mockImplementation(async (_r, id, name) => ({
      id,
      name,
      visuals: [],
      slicers: [],
    }));
    const onReorderPages = vi.fn().mockResolvedValue(undefined);
    const onSaveVisual = vi.fn().mockResolvedValue(undefined);
    const onDuplicateVisual = vi.fn().mockResolvedValue({
      id: "vis-copy",
      title: "KPI One (Copy)",
      layout: { colSpan: 6, rowSpan: 1 },
      config: {
        kind: "kpiCard",
        valueField: { datasetId: "ds-acc", column: "Name" },
        measureId: null,
        aggregation: "count",
        format: "number",
        decimals: 0,
        prefix: null,
        suffix: null,
      },
    });
    const onReorderVisuals = vi.fn().mockResolvedValue(undefined);
    const onUndoReport = vi.fn().mockResolvedValue(undefined);
    const onRedoReport = vi.fn().mockResolvedValue(undefined);

    const reports: Report[] = [
      {
        id: "rep-ux",
        name: "Pipeline",
        pages: [
          {
            id: "page-1",
            name: "Summary",
            visuals: [
              {
                id: "vis-1",
                title: "KPI One",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: { datasetId: "ds-acc", column: "Name" },
                  measureId: null,
                  aggregation: "count",
                  format: "number",
                  decimals: 0,
                  prefix: null,
                  suffix: null,
                },
              },
              {
                id: "vis-2",
                title: "KPI Two",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: { datasetId: "ds-acc", column: "Name" },
                  measureId: null,
                  aggregation: "count",
                  format: "number",
                  decimals: 0,
                  prefix: null,
                  suffix: null,
                },
              },
            ],
          },
          {
            id: "page-2",
            name: "Details",
            visuals: [],
          },
        ],
      },
    ];

    render(
      <ReportView
        reports={reports}
        reportHistory={{
          canUndo: true,
          canRedo: true,
          undoDepth: 2,
          redoDepth: 1,
        }}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onRenameReport={onRenameReport}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onRenamePage={onRenamePage}
        onReorderPages={onReorderPages}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDuplicateVisual={onDuplicateVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={onReorderVisuals}
        onUndoReport={onUndoReport}
        onRedoReport={onRedoReport}
      />,
    );

    await screen.findAllByText("$4,200");

    // 1. Report rename
    fireEvent.click(
      screen.getByRole("button", { name: "Rename Report Pipeline" }),
    );
    const repInput = screen.getByLabelText("Rename Report");
    fireEvent.change(repInput, { target: { value: "Executive Pipeline" } });
    fireEvent.keyDown(repInput, { key: "Enter" });
    await waitFor(() =>
      expect(onRenameReport).toHaveBeenCalledWith(
        "rep-ux",
        "Executive Pipeline",
      ),
    );

    // 2. Page rename & reorder
    fireEvent.click(
      screen.getByRole("button", { name: "Rename Page Summary" }),
    );
    const pageInput = screen.getByLabelText("Rename Page");
    fireEvent.change(pageInput, { target: { value: "Overview" } });
    fireEvent.keyDown(pageInput, { key: "Enter" });
    await waitFor(() =>
      expect(onRenamePage).toHaveBeenCalledWith("rep-ux", "page-1", "Overview"),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Move Page Summary right" }),
    );
    await waitFor(() =>
      expect(onReorderPages).toHaveBeenCalledWith("rep-ux", [
        "page-2",
        "page-1",
      ]),
    );

    // 3. Visual duplication
    fireEvent.click(screen.getByRole("button", { name: "Duplicate KPI One" }));
    await waitFor(() =>
      expect(onDuplicateVisual).toHaveBeenCalledWith(
        "rep-ux",
        "page-1",
        "vis-1",
      ),
    );

    // 4. Drag-and-drop Visual reordering
    const card1Header = screen.getByText("KPI One").closest("header")!;
    const card2Article = screen.getByText("KPI Two").closest("article")!;
    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
    };
    fireEvent.dragStart(card1Header, { dataTransfer });
    fireEvent.dragOver(card2Article, { dataTransfer });
    fireEvent.drop(card2Article, { dataTransfer });
    await waitFor(() =>
      expect(onReorderVisuals).toHaveBeenCalledWith("rep-ux", "page-1", [
        "vis-2",
        "vis-1",
      ]),
    );

    // 5. Interactive right-edge colSpan and bottom-edge rowSpan (up to 3) resize handles commit on pointerup
    const colHandle = screen.getByTestId("resize-col-handle-vis-1");
    fireEvent.pointerDown(colHandle, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 292, clientY: 100 }); // +192px / 96px fallback = +2 cols -> 8
    expect(onSaveVisual).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 292, clientY: 100 });
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-ux",
        "page-1",
        expect.objectContaining({
          id: "vis-1",
          layout: { colSpan: 8, rowSpan: 1 },
        }),
      ),
    );

    const rowHandle = screen.getByTestId("resize-row-handle-vis-1");
    fireEvent.pointerDown(rowHandle, { clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 772 }); // +672px / 336px = +2 rows -> rowSpan 3
    fireEvent.pointerUp(window, { clientX: 100, clientY: 772 });
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-ux",
        "page-1",
        expect.objectContaining({
          id: "vis-1",
          layout: { colSpan: 6, rowSpan: 3 },
        }),
      ),
    );

    // 6. Undo/Redo toolbar buttons + keyboard shortcuts (and skip inside inputs)
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    await waitFor(() => expect(onUndoReport).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onRedoReport).toHaveBeenCalledTimes(1));

    // Ctrl+Z on window triggers Undo; Ctrl+Shift+Z triggers Redo
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(onUndoReport).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(onRedoReport).toHaveBeenCalledTimes(2));

    // Ctrl+Z while focus is inside an <input> or CodeMirror (.cm-editor) must NOT fire Report Undo
    const newReportInput = screen.getByLabelText("New Report Name");
    fireEvent.keyDown(newReportInput, { key: "z", ctrlKey: true });
    const cmDiv = document.createElement("div");
    cmDiv.className = "cm-editor";
    const cmContent = document.createElement("div");
    cmDiv.appendChild(cmContent);
    document.body.appendChild(cmDiv);
    fireEvent.keyDown(cmContent, { key: "z", ctrlKey: true });
    document.body.removeChild(cmDiv);
    expect(onUndoReport).toHaveBeenCalledTimes(2);
  });

  it("disables Undo/Redo buttons and ignores shortcuts when history is empty, and shows Undo in empty Report state", () => {
    const onUndoReport = vi.fn().mockResolvedValue(undefined);
    const onRedoReport = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <ReportView
        reports={[
          {
            id: "rep-1",
            name: "Pipeline",
            pages: [{ id: "p-1", name: "Page 1", visuals: [] }],
          },
        ]}
        reportHistory={{
          canUndo: false,
          canRedo: false,
          undoDepth: 0,
          redoDepth: 0,
        }}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onUndoReport={onUndoReport}
        onRedoReport={onRedoReport}
      />,
    );

    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(onUndoReport).not.toHaveBeenCalled();
    expect(onRedoReport).not.toHaveBeenCalled();

    // After deleting the last Report, Undo remains reachable in the empty state
    rerender(
      <ReportView
        reports={[]}
        reportHistory={{
          canUndo: true,
          canRedo: false,
          undoDepth: 1,
          redoDepth: 0,
        }}
        datasets={SAMPLE_DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onUndoReport={onUndoReport}
        onRedoReport={onRedoReport}
      />,
    );

    const emptyUndoBtn = screen.getByRole("button", { name: "Undo" });
    expect(emptyUndoBtn).not.toBeDisabled();
    fireEvent.click(emptyUndoBtn);
    expect(onUndoReport).toHaveBeenCalledTimes(1);
  });

  it("configures Workbook Fiscal Calendar, selects FY/FQ date groupings, and applies fiscal Slicer presets", async () => {
    const fiscalDatasets: DatasetSummary[] = [
      {
        id: "ds-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, CloseDate, Amount FROM Opportunity",
        maxRows: 1000,
        rowCount: 2,
        columns: [
          { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
          { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
          {
            name: "Amount",
            duckdbType: "DECIMAL(18,2)",
            salesforceType: "currency",
          },
        ],
      },
    ];

    const fiscalVisual: Visual = {
      id: "vis-fy",
      title: "Pipeline by Fiscal Quarter",
      layout: { colSpan: 6, rowSpan: 1 },
      config: {
        kind: "clusteredColumn",
        dimension: { datasetId: "ds-opp", column: "CloseDate" },
        legend: null,
        values: [
          {
            field: { datasetId: "ds-opp", column: "Amount" },
            aggregation: "sum",
          },
        ],
        sortBy: "category",
        sortDirection: "asc",
        limit: 25,
      },
    };

    const dateSlicer: PageSlicer = {
      id: "s-close",
      title: "Close Date",
      field: { datasetId: "ds-opp", column: "CloseDate" },
      mode: "dateRange",
      selection: null,
    };

    const fiscalReports: Report[] = [
      {
        id: "rep-fy",
        name: "Fiscal Overview",
        pages: [
          {
            id: "page-fy",
            name: "FY Page",
            slicers: [dateSlicer],
            visuals: [fiscalVisual],
          },
        ],
      },
    ];

    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "query_slicer_options") {
        return { kind: "dateRange", min: "2025-02-01", max: "2027-01-31" };
      }
      if (cmd === "query_visual") {
        return {
          kind: "seriesChart",
          dimensionLabel: "Opportunities.CloseDate (Fiscal Quarter)",
          legendLabel: null,
          valueLabels: ["Sum of Amount"],
          secondaryValueLabels: [],
          categories: ["FY2027-Q1"],
          series: [
            {
              name: "Sum of Amount",
              legendValue: null,
              renderAs: "bar",
              yAxisIndex: 0,
              values: [500],
            },
          ],
          appliedFilterCount: 0,
        };
      }
      return [];
    });

    const onSaveVisual = vi.fn(async (_r, _p, input) => ({
      ...fiscalVisual,
      ...input,
      id: input.id ?? "vis-fy",
    }));
    const onSaveFiscalCalendar = vi.fn(async () => {});
    const onSaveSlicer = vi.fn(async (_r, _p, input) => ({
      ...dateSlicer,
      ...input,
      id: input.id ?? "s-close",
    }));

    const { rerender } = render(
      <ReportView
        reports={fiscalReports}
        datasets={fiscalDatasets}
        dataVersion={1}
        fiscalCalendar={{ startMonth: 1, yearNaming: "endingYear" }}
        onSaveFiscalCalendar={onSaveFiscalCalendar}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={vi.fn()}
        onClearPageSlicers={vi.fn()}
      />,
    );

    // 1. Open Fiscal Calendar popover, choose February + Starting Year, and Apply
    const fyBtn = screen.getByRole("button", {
      name: "Configure Fiscal Calendar",
    });
    expect(fyBtn).toHaveTextContent("FY: Jan (Cal)");
    fireEvent.click(fyBtn);

    const dialog = screen.getByRole("dialog", {
      name: "Fiscal Calendar settings",
    });
    fireEvent.change(
      within(dialog).getByLabelText("Fiscal Year Start Month"),
      { target: { value: "2" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Starting Year" }),
    );
    expect(dialog).toHaveTextContent(/Q1: Feb–Apr/i);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apply" }));

    await waitFor(() =>
      expect(onSaveFiscalCalendar).toHaveBeenCalledWith({
        startMonth: 2,
        yearNaming: "startingYear",
      }),
    );

    // Rerender with custom Feb EndingYear calendar and verify badge updates
    rerender(
      <ReportView
        reports={fiscalReports}
        datasets={fiscalDatasets}
        dataVersion={2}
        fiscalCalendar={{ startMonth: 2, yearNaming: "endingYear" }}
        onSaveFiscalCalendar={onSaveFiscalCalendar}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={onSaveVisual}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={vi.fn()}
        onClearPageSlicers={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Configure Fiscal Calendar" }),
    ).toHaveTextContent("FY: Feb (End)");

    // 2. Select FQ and FY date granularity pills on CloseDate
    const dateGroup = screen.getByRole("group", {
      name: "Date grouping for Opportunities.CloseDate",
    });
    fireEvent.click(within(dateGroup).getByRole("button", { name: "FQ" }));
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-fy",
        "page-fy",
        expect.objectContaining({
          config: expect.objectContaining({
            dimension: {
              datasetId: "ds-opp",
              column: "CloseDate",
              dateGranularity: "fiscalQuarter",
            },
          }),
        }),
      ),
    );

    fireEvent.click(within(dateGroup).getByRole("button", { name: "FY" }));
    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-fy",
        "page-fy",
        expect.objectContaining({
          config: expect.objectContaining({
            dimension: {
              datasetId: "ds-opp",
              column: "CloseDate",
              dateGranularity: "fiscalYear",
            },
          }),
        }),
      ),
    );

    // 3. Open Date Range Slicer and click "This FY" preset -> uses Feb 1..Jan 31 boundaries!
    const slicerBar = screen.getByRole("region", { name: "Page Slicer Bar" });
    fireEvent.click(
      within(slicerBar).getByRole("button", { name: /^Close Date\b/i }),
    );
    const thisFyBtn = await screen.findByRole("button", { name: "This FY" });
    fireEvent.click(thisFyBtn);

    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-fy",
        "page-fy",
        expect.objectContaining({
          id: "s-close",
          selection: expect.objectContaining({
            kind: "dateRange",
            start: expect.stringMatching(/^\d{4}-02-01$/),
            end: expect.stringMatching(/^\d{4}-01-31$/),
          }),
        }),
      ),
    );
  });
});
