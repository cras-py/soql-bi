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

    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd !== "query_visual") throw new Error(`unexpected: ${cmd}`);
      queryCount++;
      const { visualId } = args as { visualId: string };
      if (visualId === "vis-table") {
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
          rows: [
            ["Enterprise Deal", "25000.00"],
            ["Expansion", "12000.00"],
          ],
          totalRows: 2,
          offset: 0,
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

    const onResize = vi.fn().mockResolvedValue(undefined);
    const onReorder = vi.fn().mockResolvedValue(undefined);
    const noop = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <ReportView
        reports={SAMPLE_REPORTS}
        datasets={SAMPLE_DATASETS}
        dataVersion={0}
        onCreateReport={vi.fn()}
        onDeleteReport={noop}
        onCreatePage={vi.fn()}
        onDeletePage={noop}
        onSaveVisual={onResize}
        onDeleteVisual={noop}
        onReorderVisuals={onReorder}
      />,
    );

    expect(await screen.findByText("Enterprise Deal")).toBeInTheDocument();
    expect(screen.getByText("25000.00")).toBeInTheDocument();
    expect(screen.getByText("SUM(Amount) by StageName")).toBeInTheDocument();
    expect(queryCount).toBe(2);

    // Resize width cycles 6/12 -> 8/12
    fireEvent.click(screen.getByLabelText("Resize Top Deals width"));
    expect(onResize).toHaveBeenCalledWith(
      "rep-1",
      "page-1",
      expect.objectContaining({
        id: "vis-table",
        layout: { colSpan: 8, rowSpan: 1 },
      }),
    );

    // Move first visual right reorders visuals
    fireEvent.click(screen.getByLabelText("Move Top Deals right"));
    expect(onReorder).toHaveBeenCalledWith("rep-1", "page-1", [
      "vis-bar",
      "vis-table",
    ]);

    // Dataset refresh increments dataVersion -> re-queries visuals and shows non-crashing schema-drift alert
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
        onSaveVisual={onResize}
        onDeleteVisual={noop}
        onReorderVisuals={onReorder}
      />,
    );

    await waitFor(() => expect(queryCount).toBe(4));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /column `Amount` is missing/i,
    );
    // Sibling Table Visual remains intact
    expect(screen.getByText("Enterprise Deal")).toBeInTheDocument();
  });
});
