import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ReportView } from "./ReportView";
import type { DatasetSummary, Report } from "../lib/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const SAMPLE_DATASETS: DatasetSummary[] = [
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "conn-1",
    soql: "SELECT Id, Name, StageName, Amount FROM Opportunity",
    maxRows: 150000,
    rowCount: 3,
    columns: [
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      {
        name: "Amount",
        duckdbType: "DECIMAL(18,2)",
        salesforceType: "currency",
      },
    ],
  },
];

const SAMPLE_REPORTS: Report[] = [
  {
    id: "rep-1",
    name: "Pipeline Review",
    pages: [
      {
        id: "page-1",
        name: "Page 1",
        visuals: [
          {
            id: "vis-table",
            title: "Top Deals",
            layout: { colSpan: 6, rowSpan: 1 },
            config: {
              kind: "table",
              datasetId: "ds-opp",
              columns: ["Name", "Amount"],
              sortBy: "Amount",
              sortDirection: "desc",
              pageSize: 50,
            },
          },
          {
            id: "vis-bar",
            title: "Revenue by Stage",
            layout: { colSpan: 6, rowSpan: 1 },
            config: {
              kind: "barChart",
              datasetId: "ds-opp",
              dimension: "StageName",
              measureColumn: "Amount",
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

describe("ReportView snap-to-grid Page and Visuals", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("renders Table and Bar Chart Visuals, re-queries on Dataset refresh, and handles schema-drift errors non-destructively", async () => {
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
            { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
            {
              name: "Amount",
              duckdbType: "DECIMAL(18,2)",
              salesforceType: "currency",
            },
          ],
          rows:
            offset === 0
              ? [
                  ["Enterprise Deal", "25000.00"],
                  ["Expansion", "12000.00"],
                ]
              : [["Starter Deal", "4000.00"]],
          totalRows: 75,
          offset,
          limit: 50,
        };
      }
      if (barDrifted) {
        throw new Error(
          "column `Amount` is missing from Dataset `Opportunities` (schema drift)",
        );
      }
      return {
        kind: "barChart",
        dimensionLabel: "StageName",
        valueLabel: "SUM(Amount)",
        categories: ["Closed Won", "Prospecting"],
        values: [25000, 12000],
      };
    });

    const onSaveVisual = vi.fn().mockResolvedValue(undefined);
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

    expect(await screen.findByText("Enterprise Deal")).toBeInTheDocument();
    expect(screen.getByText("25000.00")).toBeInTheDocument();
    expect(screen.getByText("SUM(Amount) by StageName")).toBeInTheDocument();
    // Apache ECharts SVG renderer mounted inside the bar chart container
    expect(container.querySelector("svg")).not.toBeNull();
    expect(queryCount).toBe(2);

    // Table pagination Next queries DuckDB with offset = 50
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Starter Deal")).toBeInTheDocument();
    expect(tableOffsets).toEqual([0, 50]);

    // Clicking a Table column header triggers sort save
    fireEvent.click(screen.getByRole("button", { name: /Amount/i }));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        config: expect.objectContaining({
          kind: "table",
          sortBy: "Amount",
          sortDirection: "asc",
        }),
      }),
    );

    // Resize width cycles 6/12 -> 8/12 and height toggles 1× -> 2×
    fireEvent.click(screen.getByLabelText("Resize Top Deals width"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        layout: { colSpan: 8, rowSpan: 1 },
      }),
    );
    fireEvent.click(screen.getByLabelText("Resize Top Deals height"));
    expect(onSaveVisual).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        layout: { colSpan: 6, rowSpan: 2 },
      }),
    );

    // Move first visual right reorders visuals
    fireEvent.click(screen.getByLabelText("Move Top Deals right"));
    expect(onReorder).toHaveBeenCalledWith("rep-1", "page-1", [
      "vis-bar",
      "vis-table",
    ]);

    // Dataset refresh increments dataVersion -> resets pagination offset to 0, re-queries visuals, and shows non-crashing schema-drift alert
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
      /column `Amount` is missing/i,
    );
    // Sibling Table Visual remains intact at page 1
    expect(screen.getByText("Enterprise Deal")).toBeInTheDocument();
  });

  it("resets VisualConfigForm state when switching modes or editing another Visual, and lets users repair schema-drifted Visuals", async () => {
    invokeMock.mockResolvedValue({
      kind: "table",
      columns: [],
      rows: [],
      totalRows: 0,
      offset: 0,
      limit: 50,
    });

    const onSaveVisual = vi.fn().mockResolvedValue(undefined);
    const noop = vi.fn().mockResolvedValue(undefined);

    const driftedReports: Report[] = [
      {
        id: "rep-1",
        name: "Pipeline Review",
        pages: [
          {
            id: "page-1",
            name: "Page 1",
            visuals: [
              {
                id: "vis-drifted-table",
                title: "Drifted Table",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "table",
                  datasetId: "ds-opp",
                  columns: ["Name", "RemovedCol__c"],
                  sortBy: "RemovedCol__c",
                  sortDirection: "desc",
                  pageSize: 50,
                },
              },
              {
                id: "vis-bar",
                title: "Revenue by Stage",
                layout: { colSpan: 6, rowSpan: 1 },
                config: {
                  kind: "barChart",
                  datasetId: "ds-opp",
                  dimension: "StageName",
                  measureColumn: "Amount",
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
        reports={driftedReports}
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

    // Switching from + Bar Chart Visual to + Table Visual resets the form type
    fireEvent.click(screen.getByRole("button", { name: "+ Bar Chart Visual" }));
    expect(screen.getByLabelText("Visual Type")).toHaveValue("barChart");
    fireEvent.click(screen.getByRole("button", { name: "+ Table Visual" }));
    expect(screen.getByLabelText("Visual Type")).toHaveValue("table");

    // Clicking Edit on Visual 1 then Edit on Visual 2 resets form state to Visual 2
    const editButtons = screen.getAllByRole("button", { name: "Edit" });
    fireEvent.click(editButtons[0]);
    expect(screen.getByLabelText("Visual Title")).toHaveValue("Drifted Table");
    fireEvent.click(editButtons[1]);
    expect(screen.getByLabelText("Visual Title")).toHaveValue(
      "Revenue by Stage",
    );

    // Rejects SUM on a non-numeric VARCHAR column inside the form
    fireEvent.change(screen.getByLabelText("Measure Field"), {
      target: { value: "Name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Visual" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /SUM requires a numeric column/i,
    );
    expect(onSaveVisual).not.toHaveBeenCalled();

    // Repair drifted Table Visual: uncheck missing column + clear missing Sort By -> saves cleanly
    fireEvent.click(editButtons[0]);
    expect(screen.getAllByText("RemovedCol__c (missing)")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText(/RemovedCol__c \(missing\)/i));
    fireEvent.change(screen.getByLabelText("Sort By"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Visual" }));

    await waitFor(() =>
      expect(onSaveVisual).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "vis-drifted-table",
          config: expect.objectContaining({
            kind: "table",
            columns: ["Name"],
            sortBy: null,
          }),
        }),
      ),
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
        onSaveVisual={noop}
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
        onSaveVisual={noop}
        onDeleteVisual={noop}
        onReorderVisuals={noop}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "+ Page" }));
    await waitFor(() =>
      expect(onCreatePage).toHaveBeenCalledWith("rep-new", "Page 2"),
    );
  });
});
