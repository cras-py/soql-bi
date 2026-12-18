import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ReportView } from "./ReportView";
import type { DatasetSummary, Report, Visual } from "../lib/ipc";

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

    const onSaveVisual = vi.fn().mockImplementation(
      async (_r, _p, input): Promise<Visual> => ({
        id: input.id ?? "vis-created",
        title: input.title,
        layout: input.layout,
        config: input.config,
      }),
    );
    const noop = vi.fn().mockResolvedValue(undefined);

    const reportsWithDraftBar: Report[] = [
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

    render(
      <ReportView
        reports={reportsWithDraftBar}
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
            { datasetId: "ds-acc", column: "RemovedField__c" },
            { datasetId: "ds-lines", column: "New_ARR__c" },
          ],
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
});
