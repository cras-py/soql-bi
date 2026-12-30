import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataModelView } from "./DataModelView";
import type {
  CalculatedColumn,
  DatasetSummary,
  Measure,
  NodePosition,
  Relationship,
  SchemaDriftWarning,
} from "../lib/ipc";

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "org-1",
    soql: "SELECT Id, Name, Industry FROM Account",
    maxRows: 150_000,
    rowCount: 42,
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
    soql: "SELECT Id, AccountId, Amount FROM Opportunity",
    maxRows: 150_000,
    rowCount: 120,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      {
        name: "AccountId",
        duckdbType: "VARCHAR",
        salesforceType: "reference",
      },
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
    name: "WonSummary",
    orgConnectionId: "",
    soql: "",
    maxRows: 0,
    rowCount: 15,
    isDerived: true,
    columns: [
      { name: "AccountId", duckdbType: "VARCHAR", salesforceType: null },
      { name: "WonTotal", duckdbType: "DOUBLE", salesforceType: null },
    ],
  },
];

const CALC_COLS: CalculatedColumn[] = [
  {
    id: "cc-tier",
    datasetId: "ds-opp",
    name: "DealTier",
    expression: "CASE WHEN Amount >= 1000 THEN 'Enterprise' ELSE 'SMB' END",
  },
];

const MEASURES: Measure[] = [
  {
    id: "m-total",
    name: "Total Pipeline",
    datasetId: "ds-opp",
    expression: "SUM(Amount)",
    numberFormat: "currency",
    decimals: 0,
  },
];

const RELATIONSHIPS: Relationship[] = [
  {
    id: "rel-acc-opp",
    fromDatasetId: "ds-acc",
    fromColumn: "Id",
    toDatasetId: "ds-opp",
    toColumn: "AccountId",
    filterDirection: "single",
  },
];

describe("DataModelView and DataModelCanvas", () => {
  it("defaults to Diagram view, renders table cards with fx Calculated Columns & Measures, and toggles cleanly to List view", () => {
    const onNewCalc = vi.fn();
    const onEditCalc = vi.fn();
    const onNewMeasure = vi.fn();
    const onEditMeasure = vi.fn();
    const onEditDerived = vi.fn();

    render(
      <DataModelView
        datasets={DATASETS}
        measures={MEASURES}
        calculatedColumns={CALC_COLS}
        relationships={RELATIONSHIPS}
        warnings={[]}
        onCreateRelationship={vi.fn()}
        onUpdateRelationship={vi.fn()}
        onDeleteRelationship={vi.fn()}
        onNewCalculatedColumn={onNewCalc}
        onEditCalculatedColumn={onEditCalc}
        onNewMeasure={onNewMeasure}
        onEditMeasure={onEditMeasure}
        onEditDerivedTable={onEditDerived}
      />,
    );

    const diagramBtn = screen.getByRole("button", { name: "Diagram" });
    const listBtn = screen.getByRole("button", { name: "List" });
    expect(diagramBtn).toHaveAttribute("aria-pressed", "true");
    expect(listBtn).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("data-model-canvas")).toBeInTheDocument();

    // Table cards render badges, row counts, Calculated Columns (fx), and Measures (click-to-edit)
    expect(screen.getByText("Accounts")).toBeInTheDocument();
    expect(screen.getByText("Opportunities")).toBeInTheDocument();
    expect(screen.getByText("WonSummary")).toBeInTheDocument();
    expect(screen.getByText("fx")).toBeInTheDocument();
    expect(screen.getByText("DealTier")).toBeInTheDocument();
    expect(screen.getByText("Total Pipeline")).toBeInTheDocument();

    // Quick actions work on cards
    fireEvent.click(
      screen.getByRole("button", {
        name: "Add Calculated Column on Opportunities",
      }),
    );
    expect(onNewCalc).toHaveBeenCalledWith("ds-opp");
    expect(
      screen.queryByRole("button", {
        name: "Add Calculated Column on WonSummary",
      }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Edit Calculated Column DealTier" }),
    );
    expect(onEditCalc).toHaveBeenCalledWith(CALC_COLS[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "Edit Measure Total Pipeline" }),
    );
    expect(onEditMeasure).toHaveBeenCalledWith(MEASURES[0]);

    fireEvent.click(
      screen.getByRole("button", { name: "Edit Derived Table WonSummary" }),
    );
    expect(onEditDerived).toHaveBeenCalledWith("dt-won");

    // Toggle to List view renders the form/list UI and hides canvas
    fireEvent.click(listBtn);
    expect(listBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("data-model-canvas")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Add Relationship" }),
    ).toBeInTheDocument();

    // Toggle back to Diagram view
    fireEvent.click(diagramBtn);
    expect(screen.getByTestId("data-model-canvas")).toBeInTheDocument();
  });

  it("selects a Relationship edge to edit filter direction or delete via the compact side inspector drawer", async () => {
    const onUpdateRelationship = vi.fn().mockResolvedValue(undefined);
    const onDeleteRelationship = vi.fn().mockResolvedValue(undefined);
    const driftWarnings: SchemaDriftWarning[] = [
      {
        targetKind: "relationship",
        targetId: "rel-acc-opp",
        datasetId: "ds-opp",
        datasetName: "Opportunities",
        missingColumn: "AccountId",
        message: "Column `AccountId` is missing on Dataset `Opportunities`",
      },
    ];

    render(
      <DataModelView
        datasets={DATASETS}
        relationships={RELATIONSHIPS}
        warnings={driftWarnings}
        onCreateRelationship={vi.fn()}
        onUpdateRelationship={onUpdateRelationship}
        onDeleteRelationship={onDeleteRelationship}
      />,
    );

    const edge = screen.getByRole("button", {
      name: /Relationship Accounts\.Id → Opportunities\.AccountId/i,
    });
    fireEvent.mouseEnter(edge);
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "Accounts.Id → Opportunities.AccountId",
    );

    // Click edge to open compact inspector drawer
    fireEvent.click(edge);
    expect(
      screen.getByRole("complementary", { name: "Relationship Inspector" }),
    ).toBeInTheDocument();

    // Change filter direction to bidirectional and submit update
    fireEvent.change(screen.getByLabelText("Inspector Filter Direction"), {
      target: { value: "bidirectional" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Update Relationship" }),
    );

    await waitFor(() => {
      expect(onUpdateRelationship).toHaveBeenCalledWith("rel-acc-opp", {
        fromDatasetId: "ds-acc",
        fromColumn: "Id",
        toDatasetId: "ds-opp",
        toColumn: "AccountId",
        filterDirection: "bidirectional",
      });
    });

    // Re-open edge and delete it
    fireEvent.click(edge);
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Relationship" }),
    );
    await waitFor(() => {
      expect(onDeleteRelationship).toHaveBeenCalledWith("rel-acc-opp");
    });
  });

  it("supports creating a Relationship by dragging from one column port to another and rejects self-links", async () => {
    const onCreateRelationship = vi.fn().mockResolvedValue(undefined);

    render(
      <DataModelView
        datasets={DATASETS}
        relationships={[]}
        warnings={[]}
        onCreateRelationship={onCreateRelationship}
        onUpdateRelationship={vi.fn()}
        onDeleteRelationship={vi.fn()}
      />,
    );

    const sourcePort = screen.getByRole("button", {
      name: "Connect from Accounts.Id",
    });
    const targetRow = screen
      .getByRole("button", { name: "Connect from Opportunities.AccountId" })
      .closest("[data-column-drop='true']") as HTMLElement;
    expect(targetRow).toBeTruthy();

    fireEvent.mouseDown(sourcePort, { button: 0, clientX: 280, clientY: 120 });
    expect(screen.getByTestId("connection-preview-edge")).toBeInTheDocument();

    fireEvent.mouseMove(targetRow, { clientX: 460, clientY: 140 });
    fireEvent.mouseUp(targetRow, { clientX: 460, clientY: 140 });

    await waitFor(() => {
      expect(onCreateRelationship).toHaveBeenCalledWith({
        fromDatasetId: "ds-acc",
        fromColumn: "Id",
        toDatasetId: "ds-opp",
        toColumn: "AccountId",
        filterDirection: "single",
      });
    });

    // Dragging onto same table surfaces clear error without calling create
    const sameTableRow = screen
      .getByText("Industry", { selector: "span" })
      .closest("[data-column-drop='true']") as HTMLElement;
    fireEvent.mouseDown(sourcePort, { button: 0, clientX: 280, clientY: 120 });
    fireEvent.mouseUp(sameTableRow, { clientX: 200, clientY: 160 });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /cannot link a Dataset or Derived Table to itself/i,
    );
    expect(onCreateRelationship).toHaveBeenCalledTimes(1);
  });

  it("persists node positions via onSaveModelLayout on card drag and Auto-Arrange, and supports zoom controls", async () => {
    const onSaveModelLayout = vi
      .fn<(layout: Record<string, NodePosition>) => Promise<void>>()
      .mockResolvedValue(undefined);

    render(
      <DataModelView
        datasets={DATASETS.slice(0, 2)}
        relationships={RELATIONSHIPS}
        warnings={[]}
        modelLayout={{
          "ds-acc": { x: 60, y: 80 },
          "ds-opp": { x: 460, y: 80 },
        }}
        onSaveModelLayout={onSaveModelLayout}
        onCreateRelationship={vi.fn()}
        onUpdateRelationship={vi.fn()}
        onDeleteRelationship={vi.fn()}
      />,
    );

    // Drag Accounts card header by (+100, +50)
    const accHeader = screen.getByTestId("card-header-ds-acc");
    fireEvent.mouseDown(accHeader, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: 150 });
    fireEvent.mouseUp(window, { clientX: 200, clientY: 150 });

    await waitFor(() => {
      expect(onSaveModelLayout).toHaveBeenCalledTimes(1);
    });
    const draggedLayout = onSaveModelLayout.mock.calls[0][0];
    expect(draggedLayout["ds-acc"].x).toBeGreaterThan(60);
    expect(draggedLayout["ds-acc"].y).toBeGreaterThan(80);
    expect(draggedLayout["ds-opp"]).toEqual({ x: 460, y: 80 });

    // Click Auto-Arrange -> recomputes deterministic layout and persists
    fireEvent.click(screen.getByRole("button", { name: "Auto-Arrange" }));
    await waitFor(() => {
      expect(onSaveModelLayout).toHaveBeenCalledTimes(2);
    });
    const arranged = onSaveModelLayout.mock.calls[1][0];
    expect(arranged["ds-acc"].x).toBeLessThan(arranged["ds-opp"].x);

    // Zoom controls update zoom percentage and reset to 100%
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const zoomReadout = screen.getByRole("button", {
      name: "Reset zoom to 100%",
    });
    expect(zoomReadout.textContent).not.toBe("100%");
    fireEvent.click(zoomReadout);
    expect(zoomReadout.textContent).toBe("100%");
  });

  it("attaches wheel zoom and runs auto-fit when Datasets load after mounting empty, and surfaces card delete errors", async () => {
    const onDeleteMeasure = vi
      .fn()
      .mockRejectedValue(new Error("Measure is locked"));

    const { rerender } = render(
      <DataModelView
        datasets={[]}
        measures={[]}
        relationships={[]}
        warnings={[]}
        onCreateRelationship={vi.fn()}
        onUpdateRelationship={vi.fn()}
        onDeleteRelationship={vi.fn()}
        onDeleteMeasure={onDeleteMeasure}
      />,
    );

    expect(
      screen.getByText(/No Datasets in the Data Model yet/i),
    ).toBeInTheDocument();

    // Load Datasets dynamically after mounting empty
    rerender(
      <DataModelView
        datasets={DATASETS}
        measures={MEASURES}
        relationships={RELATIONSHIPS}
        warnings={[]}
        onCreateRelationship={vi.fn()}
        onUpdateRelationship={vi.fn()}
        onDeleteRelationship={vi.fn()}
        onDeleteMeasure={onDeleteMeasure}
      />,
    );

    const canvas = screen.getByTestId("data-model-canvas");
    const zoomReadout = screen.getByRole("button", {
      name: "Reset zoom to 100%",
    });
    const zoomBefore = zoomReadout.textContent;
    fireEvent.wheel(canvas, { deltaY: -100, clientX: 200, clientY: 200 });
    expect(zoomReadout.textContent).not.toBe(zoomBefore);

    // Card delete failure surfaces cleanly in canvas error alert instead of unhandled rejection
    fireEvent.click(
      screen.getByRole("button", { name: "Delete Measure Total Pipeline" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Measure is locked/i,
    );
  });
});
