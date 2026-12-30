import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { CalculatedColumnModal } from "./CalculatedColumnModal";
import { DataFieldsPane } from "./DataFieldsPane";
import { DataModelView } from "./DataModelView";
import { DatasetPreviewTable } from "./DatasetPreviewTable";
import type {
  CalculatedColumn,
  DatasetSummary,
  SchemaDriftWarning,
} from "../lib/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "org-1",
    soql: "SELECT Id, StageName, Amount FROM Opportunity",
    maxRows: 150000,
    rowCount: 3,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      {
        name: "Amount",
        duckdbType: "DECIMAL(18,2)",
        salesforceType: "currency",
      },
      {
        name: "DealTier",
        duckdbType: "VARCHAR",
        salesforceType: null,
        isCalculated: true,
      },
    ],
  },
  {
    id: "dt-won",
    name: "WonDeals",
    orgConnectionId: "",
    soql: "",
    maxRows: 0,
    rowCount: 1,
    isDerived: true,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: null },
      { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: null },
    ],
  },
];

const CALC_COLS: CalculatedColumn[] = [
  {
    id: "cc-tier",
    datasetId: "ds-opp",
    name: "DealTier",
    expression: "CASE WHEN Amount >= 500 THEN 'Enterprise' ELSE 'SMB' END",
  },
  {
    id: "cc-broken",
    datasetId: "ds-opp",
    name: "NetAmount",
    expression: "Amount * (1 - DiscountPct / 100.0)",
    lastError: "Column `DiscountPct` not found",
  },
];

describe("Calculated Columns UI (Modal, DataModelView, DataFieldsPane, DatasetPreviewTable)", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("validates with inferred type, saves new Calculated Columns on raw Datasets only, and edits/deletes existing ones", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "validate_calculated_column") {
        return { valid: true, duckdbType: "DOUBLE", error: null };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const onSave = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { rerender } = render(
      <CalculatedColumnModal
        open={true}
        editingColumn={null}
        datasets={DATASETS}
        onClose={onClose}
        onSave={onSave}
        onDelete={onDelete}
      />,
    );

    // Derived Table `WonDeals` must NOT appear as a target Dataset
    const dsSelect = screen.getByLabelText("Target Dataset") as HTMLSelectElement;
    const optionTexts = Array.from(dsSelect.options).map((o) => o.textContent);
    expect(optionTexts).toEqual(["Opportunities"]);

    fireEvent.change(screen.getByLabelText("Calculated Column Name"), {
      target: { value: "DoubleAmount" },
    });
    // Insert column snippet via quick-insert button (tests appendSnippet + CodeMirror value update)
    fireEvent.click(screen.getByRole("button", { name: "Amount" }));

    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    expect(await screen.findByRole("status")).toHaveTextContent("DOUBLE");

    fireEvent.click(screen.getByRole("button", { name: "Save Column" }));
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        id: null,
        datasetId: "ds-opp",
        name: "DoubleAmount",
        expression: "Amount",
      });
    });

    // Re-open in Edit mode for an existing Calculated Column with a drift error
    rerender(
      <CalculatedColumnModal
        open={true}
        editingColumn={CALC_COLS[1]}
        datasets={DATASETS}
        onClose={onClose}
        onSave={onSave}
        onDelete={onDelete}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Column `DiscountPct` not found",
    );
    expect(screen.getByLabelText("Target Dataset")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Delete Column" }));
    await waitFor(() => {
      expect(onDelete).toHaveBeenCalledWith("cc-broken");
    });
  });

  it("renders fx badges, create/edit/delete controls on raw Datasets, and drift warnings across DataModelView, DataFieldsPane, and DatasetPreviewTable", () => {
    const warnings: SchemaDriftWarning[] = [
      {
        targetKind: "calculatedColumn",
        targetId: "cc-broken",
        datasetId: "ds-opp",
        datasetName: "Opportunities",
        missingColumn: "",
        message:
          "Calculated Column `NetAmount` on Dataset `Opportunities` failed to materialize: Column `DiscountPct` not found",
      },
    ];
    const onNewCalc = vi.fn();
    const onEditCalc = vi.fn();
    const onDeleteCalc = vi.fn().mockResolvedValue(undefined);

    render(
      <div>
        <DataModelView
          datasets={DATASETS}
          calculatedColumns={CALC_COLS}
          relationships={[]}
          warnings={warnings}
          onCreateRelationship={vi.fn()}
          onUpdateRelationship={vi.fn()}
          onDeleteRelationship={vi.fn()}
          onNewCalculatedColumn={onNewCalc}
          onEditCalculatedColumn={onEditCalc}
          onDeleteCalculatedColumn={onDeleteCalc}
        />
        <DataFieldsPane
          datasets={DATASETS}
          selectedVisual={null}
          onQuickAssignField={vi.fn()}
          onAssignWell={vi.fn()}
          onToggleTableColumn={vi.fn()}
        />
        <DatasetPreviewTable
          preview={{
            dataset: DATASETS[0],
            offset: 0,
            limit: 100,
            rows: [["O1", "Closed Won", "1000.00", "Enterprise"]],
          }}
          loading={false}
          onPageChange={vi.fn()}
        />
      </div>,
    );

    // Distinct `fx` badges appear in DataModelView, DataFieldsPane, and DatasetPreviewTable
    expect(screen.getAllByText("fx").length).toBeGreaterThanOrEqual(4);

    // Raw Dataset card has `+ fx` button, Derived Table card does not
    expect(
      screen.getByRole("button", {
        name: "Add Calculated Column on Opportunities",
      }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: "Add Calculated Column on WonDeals",
      }),
    ).toBeNull();

    // Drift warning renders cleanly in DataModelView
    expect(
      screen.getAllByText(/Calculated Column `NetAmount` on Dataset `Opportunities`/i)
        .length,
    ).toBeGreaterThanOrEqual(1);

    // Edit & Delete callbacks fire properly
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Calculated Column DealTier" }),
    );
    expect(onEditCalc).toHaveBeenCalledWith(CALC_COLS[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "Delete Calculated Column NetAmount" }),
    );
    expect(onDeleteCalc).toHaveBeenCalledWith("cc-broken");
  });
});
