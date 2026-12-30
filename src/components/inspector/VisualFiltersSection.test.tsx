import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { DatasetSummary, Measure, VisualFilter } from "../../lib/ipc";
import { VisualFiltersSection } from "./VisualFiltersSection";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "conn-1",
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
    orgConnectionId: "conn-1",
    soql: "SELECT Id, StageName, CloseDate, Amount FROM Opportunity",
    maxRows: 150000,
    rowCount: 25,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
      {
        name: "Amount",
        duckdbType: "DECIMAL(18,2)",
        salesforceType: "currency",
      },
    ],
  },
];

const MEASURES: Measure[] = [
  {
    id: "m-win-rate",
    name: "Win Rate",
    datasetId: "ds-opp",
    expression: '100.0 * SUM("Amount") / NULLIF(COUNT(*), 0)',
    numberFormat: "percent",
    decimals: 1,
  },
];

function Harness({
  initialFilters = [],
  onSpyChange,
  brokenMeasureIds,
}: {
  initialFilters?: VisualFilter[];
  onSpyChange?: (next: VisualFilter[]) => void;
  brokenMeasureIds?: ReadonlySet<string>;
}) {
  const [filters, setFilters] = useState<VisualFilter[]>(initialFilters);
  return (
    <VisualFiltersSection
      visualId="vis-1"
      filters={filters}
      datasets={DATASETS}
      measures={MEASURES}
      brokenMeasureIds={brokenMeasureIds}
      dataVersion={1}
      onChange={(next) => {
        setFilters(next);
        onSpyChange?.(next);
      }}
    />
  );
}

describe("VisualFiltersSection Top-N / Bottom-N editor", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("adds, edits (Bottom N by Measure and column aggregation), validates N, summarizes, and removes Top-N Visual Filters", () => {
    const onChange = vi.fn();
    render(<Harness onSpyChange={onChange} />);

    // Open Add Filter form and add a Top N filter on Accounts.Name
    fireEvent.click(screen.getByRole("button", { name: "+ Add Filter" }));
    fireEvent.change(screen.getByLabelText("Visual Filter Field"), {
      target: { value: "ds-acc::Name" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Top N" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Visual Filter" }));

    // Top N must not call query_field_options over IPC
    expect(invokeMock).not.toHaveBeenCalled();

    // Default active summary uses first numeric column (SUM(Amount)) and count badge shows 1
    expect(screen.getByText("Top 10 by SUM(Amount)")).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        field: { datasetId: "ds-acc", column: "Name" },
        condition: {
          kind: "topN",
          direction: "top",
          count: 10,
          by: {
            field: { datasetId: "ds-opp", column: "Amount" },
            aggregation: "sum",
          },
        },
      }),
    ]);

    // Invalid count (0 or 501) is rejected with an inline alert and does not emit onChange
    const countInput = screen.getByLabelText("Count for Accounts.Name");
    fireEvent.change(countInput, { target: { value: "501" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/1 and 500/i);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Switch to Bottom 3 by Measure "Win Rate" and apply
    fireEvent.click(screen.getByRole("button", { name: "Bottom" }));
    fireEvent.change(countInput, { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Rank by for Accounts.Name"), {
      target: { value: "measure::m-win-rate" },
    });
    // Aggregation selector hides when ranking by a Measure
    expect(screen.queryByLabelText("Aggregation for Accounts.Name")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(screen.getByText("Bottom 3 by Win Rate")).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        field: { datasetId: "ds-acc", column: "Name" },
        condition: {
          kind: "topN",
          direction: "bottom",
          count: 3,
          by: {
            field: { datasetId: "", column: "" },
            aggregation: "sum",
            measureId: "m-win-rate",
          },
        },
      }),
    ]);

    // Switch back to a non-numeric column -> aggregation automatically switches to COUNT
    fireEvent.change(screen.getByLabelText("Rank by for Accounts.Name"), {
      target: { value: "col::ds-opp::Id" },
    });
    const aggSelect = screen.getByLabelText(
      "Aggregation for Accounts.Name",
    ) as HTMLSelectElement;
    expect(aggSelect.value).toBe("count");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Bottom 3 by COUNT(Id)")).toBeInTheDocument();

    // Remove the Top N filter
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Visual Filter Accounts.Name",
      }),
    );
    expect(
      screen.getByText("No Visual Filters. Add one to narrow only this Visual."),
    ).toBeInTheDocument();
  });

  it("supports optional date granularity on Date fields and prevents duplicate active Top-N rules on the same target", () => {
    const onChange = vi.fn();
    render(<Harness onSpyChange={onChange} />);

    // Add Top N on Opportunities.CloseDate with Fiscal Quarter grouping
    fireEvent.click(screen.getByRole("button", { name: "+ Add Filter" }));
    fireEvent.change(screen.getByLabelText("Visual Filter Field"), {
      target: { value: "ds-opp::CloseDate" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Top N" }));
    fireEvent.change(screen.getByLabelText("Visual Filter Date Grouping"), {
      target: { value: "fiscalQuarter" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Visual Filter" }));

    expect(screen.getByText("(Fiscal Quarter)")).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith([
      expect.objectContaining({
        field: {
          datasetId: "ds-opp",
          column: "CloseDate",
          dateGranularity: "fiscalQuarter",
        },
      }),
    ]);

    // Attempting to add another Top N on CloseDate (Fiscal Quarter) is blocked with warning
    fireEvent.click(screen.getByRole("button", { name: "+ Add Filter" }));
    fireEvent.change(screen.getByLabelText("Visual Filter Field"), {
      target: { value: "ds-opp::CloseDate" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Top N" }));
    fireEvent.change(screen.getByLabelText("Visual Filter Date Grouping"), {
      target: { value: "fiscalQuarter" },
    });
    expect(
      screen.getByRole("button", { name: "Add Visual Filter" }),
    ).toBeDisabled();

    // Switching grouping to Fiscal Year unblocks adding a second distinct Top N rule
    fireEvent.change(screen.getByLabelText("Visual Filter Date Grouping"), {
      target: { value: "fiscalYear" },
    });
    const addBtn = screen.getByRole("button", { name: "Add Visual Filter" });
    expect(addBtn).not.toBeDisabled();
    fireEvent.click(addBtn);

    expect(screen.getByText("(Fiscal Year)")).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          field: expect.objectContaining({ dateGranularity: "fiscalQuarter" }),
        }),
        expect.objectContaining({
          field: expect.objectContaining({ dateGranularity: "fiscalYear" }),
        }),
      ]),
    );
  });

  it("highlights a drifted Top-N ranking Measure and allows repairing it to the first valid option", () => {
    const onChange = vi.fn();
    render(
      <Harness
        onSpyChange={onChange}
        initialFilters={[
          {
            id: "vf-drifted",
            field: { datasetId: "ds-acc", column: "Name" },
            condition: {
              kind: "topN",
              direction: "top",
              count: 5,
              by: {
                field: { datasetId: "", column: "" },
                aggregation: "sum",
                measureId: "m-deleted",
              },
            },
          },
        ]}
      />,
    );

    expect(screen.getByText("(missing)")).toBeInTheDocument();
    // Expand card -> shows missing Measure fallback option and drift notice
    fireEvent.click(
      screen.getByRole("button", { name: /Accounts\.Name/i, expanded: false }),
    );
    expect(
      screen.getByText(/Measure `m-deleted` used by this Top-N Visual Filter is missing/i),
    ).toBeInTheDocument();
    const rankSelect = screen.getByLabelText(
      "Rank by for Accounts.Name",
    ) as HTMLSelectElement;
    expect(rankSelect.value).toBe("measure::m-deleted");

    // Selecting the first valid Measure (`m-win-rate`) fires change and repairs the filter
    fireEvent.change(rankSelect, { target: { value: "measure::m-win-rate" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByText("(missing)")).toBeNull();
    expect(screen.getByText("Top 5 by Win Rate")).toBeInTheDocument();
  });
});
