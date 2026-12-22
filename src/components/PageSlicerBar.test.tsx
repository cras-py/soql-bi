import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ReportView } from "./ReportView";
import type {
  DatasetSummary,
  PageSlicer,
  Report,
  SchemaDriftWarning,
  SlicerInput,
} from "../lib/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "org-1",
    soql: "SELECT Id, Industry FROM Account",
    maxRows: 50000,
    rowCount: 4,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Industry", duckdbType: "VARCHAR", salesforceType: "picklist" },
    ],
  },
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "org-1",
    soql: "SELECT Id, AccountId, Amount, CloseDate FROM Opportunity",
    maxRows: 50000,
    rowCount: 6,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
      { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
    ],
  },
  {
    id: "dt-targets",
    name: "AccountTargets",
    orgConnectionId: "",
    soql: "SELECT AccountId, Target FROM Accounts",
    maxRows: 0,
    rowCount: 4,
    isDerived: true,
    columns: [
      { name: "AccountId", duckdbType: "VARCHAR", salesforceType: null },
      { name: "Target", duckdbType: "BIGINT", salesforceType: null },
    ],
  },
];

function makeReport(slicers: PageSlicer[] = []): Report {
  return {
    id: "rep-1",
    name: "Sales Report",
    pages: [
      {
        id: "page-1",
        name: "Page 1",
        slicers,
        visuals: [
          {
            id: "vis-1",
            title: "Total Pipeline",
            layout: { colSpan: 6, rowSpan: 1 },
            config: {
              kind: "kpiCard",
              valueField: { datasetId: "ds-opp", column: "Amount" },
              aggregation: "sum",
              format: "currency",
              decimals: 0,
              prefix: null,
              suffix: null,
            },
          },
        ],
      },
      {
        id: "page-2",
        name: "Page 2",
        slicers: [],
        visuals: [],
      },
    ],
  };
}

describe("Page Slicer Bar and SlicerControl UI", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("adds Categorical, Numeric Range, and Date Range Slicers auto-typed by DuckDB column type", async () => {
    invokeMock.mockResolvedValue({
      kind: "kpiCard",
      valueLabel: "SUM(Amount)",
      value: 1275,
      recordCount: 6,
      format: "currency",
      decimals: 0,
      prefix: null,
      suffix: null,
      appliedFilterCount: 0,
    });

    const savedInputs: SlicerInput[] = [];
    const onSaveSlicer = vi.fn(
      async (_repId: string, _pageId: string, input: SlicerInput) => {
        savedInputs.push(input);
        return {
          id: `s-${savedInputs.length}`,
          title: input.title,
          field: input.field,
          mode: input.mode,
          selection: input.selection ?? null,
        };
      },
    );

    render(
      <ReportView
        reports={[makeReport()]}
        datasets={DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={vi.fn()}
        onClearPageSlicers={vi.fn()}
      />,
    );

    // 1. Add Categorical Slicer (Industry -> categorical)
    fireEvent.click(screen.getByRole("button", { name: "+ Add Slicer" }));
    const picker1 = screen.getByRole("dialog", { name: "Add Slicer" });
    expect(within(picker1).getByText(/AccountTargets \(Derived\)/i)).toBeInTheDocument();
    fireEvent.click(within(picker1).getByRole("button", { name: /^Industry\b/i }));
    await waitFor(() => expect(onSaveSlicer).toHaveBeenCalledTimes(1));
    expect(savedInputs[0]).toMatchObject({
      title: "Industry",
      field: { datasetId: "ds-acc", column: "Industry" },
      mode: "categorical",
      selection: null,
    });

    // 2. Add Numeric Range Slicer (Amount -> numericRange)
    fireEvent.click(screen.getByRole("button", { name: "+ Add Slicer" }));
    const picker2 = screen.getByRole("dialog", { name: "Add Slicer" });
    fireEvent.click(within(picker2).getByRole("button", { name: /^Amount\b/i }));
    await waitFor(() => expect(onSaveSlicer).toHaveBeenCalledTimes(2));
    expect(savedInputs[1]).toMatchObject({
      title: "Amount",
      field: { datasetId: "ds-opp", column: "Amount" },
      mode: "numericRange",
    });

    // 3. Add Date Range Slicer (CloseDate -> dateRange)
    fireEvent.click(screen.getByRole("button", { name: "+ Add Slicer" }));
    const picker3 = screen.getByRole("dialog", { name: "Add Slicer" });
    fireEvent.click(within(picker3).getByRole("button", { name: /^CloseDate\b/i }));
    await waitFor(() => expect(onSaveSlicer).toHaveBeenCalledTimes(3));
    expect(savedInputs[2]).toMatchObject({
      title: "CloseDate",
      field: { datasetId: "ds-opp", column: "CloseDate" },
      mode: "dateRange",
    });
  });

  it("supports categorical search + multi-select + (Blank), numeric range validation/apply, date presets, clear, and remove", async () => {
    const slicers: PageSlicer[] = [
      {
        id: "s-ind",
        title: "Industry",
        field: { datasetId: "ds-acc", column: "Industry" },
        mode: "categorical",
        selection: {
          kind: "categorical",
          values: ["Technology"],
          includeNull: false,
        },
      },
      {
        id: "s-amt",
        title: "Amount",
        field: { datasetId: "ds-opp", column: "Amount" },
        mode: "numericRange",
        selection: null,
      },
      {
        id: "s-date",
        title: "CloseDate",
        field: { datasetId: "ds-opp", column: "CloseDate" },
        mode: "dateRange",
        selection: null,
      },
    ];

    const optionQueries: Array<Record<string, unknown>> = [];
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "query_visual") {
        return {
          kind: "kpiCard",
          valueLabel: "SUM(Amount)",
          value: 350,
          recordCount: 2,
          format: "currency",
          decimals: 0,
          prefix: null,
          suffix: null,
          appliedFilterCount: 1,
        };
      }
      if (cmd === "query_slicer_options") {
        const payload = args as Record<string, unknown>;
        optionQueries.push(payload);
        if (payload.slicerId === "s-ind") {
          return {
            kind: "categorical",
            options: [
              { value: "Technology", count: 2 },
              { value: "Finance", count: 1 },
            ],
            hasNull: true,
            nullCount: 1,
            totalDistinct: 2,
            truncated: false,
          };
        }
        if (payload.slicerId === "s-amt") {
          return { kind: "numericRange", min: 50, max: 500 };
        }
        if (payload.slicerId === "s-date") {
          return {
            kind: "dateRange",
            min: "2025-01-15",
            max: "2025-04-01",
          };
        }
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const onSaveSlicer = vi.fn(
      async (_repId: string, _pageId: string, input: SlicerInput) => ({
        id: input.id ?? "s-new",
        title: input.title,
        field: input.field,
        mode: input.mode,
        selection: input.selection ?? null,
      }),
    );
    const onDeleteSlicer = vi.fn(async () => {});
    const onClearPageSlicers = vi.fn(async () => {});

    const { rerender } = render(
      <ReportView
        reports={[makeReport(slicers)]}
        datasets={DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={onDeleteSlicer}
        onClearPageSlicers={onClearPageSlicers}
      />,
    );

    const slicerBar = screen.getByRole("region", { name: "Page Slicer Bar" });

    // 1. Open Categorical Slicer, toggle (Blank), and search
    fireEvent.click(within(slicerBar).getByRole("button", { name: /^Industry\b/i }));
    expect(await screen.findByLabelText(/\(Blank\)/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/\(Blank\)/i));
    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "s-ind",
          selection: {
            kind: "categorical",
            values: ["Technology"],
            includeNull: true,
          },
        }),
      ),
    );

    fireEvent.change(screen.getByLabelText("Search Industry values"), {
      target: { value: "fin" },
    });
    await waitFor(() =>
      expect(
        optionQueries.some((q) => q.slicerId === "s-ind" && q.search === "fin"),
      ).toBe(true),
    );

    // 2. Open Numeric Range Slicer -> reject inverted range, then apply valid range
    fireEvent.click(within(slicerBar).getByRole("button", { name: /^Amount\b/i }));
    expect(await screen.findByText(/Available: 50 – 500/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Amount minimum"), {
      target: { value: "400" },
    });
    fireEvent.change(screen.getByLabelText("Amount maximum"), {
      target: { value: "100" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /minimum cannot exceed maximum/i,
    );

    fireEvent.change(screen.getByLabelText("Amount minimum"), {
      target: { value: "100" },
    });
    fireEvent.change(screen.getByLabelText("Amount maximum"), {
      target: { value: "400" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "s-amt",
          selection: { kind: "numericRange", min: 100, max: 400 },
        }),
      ),
    );

    // Sibling cascading: updating Industry selection triggers Amount options re-query!
    const amtQueriesBefore = optionQueries.filter(
      (q) => q.slicerId === "s-amt",
    ).length;
    const updatedSlicers: PageSlicer[] = [
      {
        ...slicers[0],
        selection: {
          kind: "categorical",
          values: ["Finance"],
          includeNull: false,
        },
      },
      slicers[1],
      slicers[2],
    ];
    rerender(
      <ReportView
        reports={[makeReport(updatedSlicers)]}
        datasets={DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={onDeleteSlicer}
        onClearPageSlicers={onClearPageSlicers}
      />,
    );
    await waitFor(() => {
      const amtQueriesAfter = optionQueries.filter(
        (q) => q.slicerId === "s-amt",
      ).length;
      expect(amtQueriesAfter).toBeGreaterThan(amtQueriesBefore);
    });

    // Cross-filter independence: adding an ephemeral click CrossFilter on the Page must NOT re-query open Slicer options!
    const amtQueriesBeforeCf = optionQueries.filter(
      (q) => q.slicerId === "s-amt",
    ).length;
    rerender(
      <ReportView
        reports={[makeReport(updatedSlicers)]}
        datasets={DATASETS}
        dataVersion={1}
        pageFiltersByKey={{
          "rep-1:page-1": [
            {
              sourceVisualId: "vis-1",
              field: { datasetId: "ds-opp", column: "Amount" },
              value: "100",
            },
          ],
        }}
        onChangePageFilters={vi.fn()}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={onDeleteSlicer}
        onClearPageSlicers={onClearPageSlicers}
      />,
    );
    expect(
      optionQueries.filter((q) => q.slicerId === "s-amt").length,
    ).toBe(amtQueriesBeforeCf);

    // 3. Date Range Slicer relative preset (YTD)
    fireEvent.click(within(slicerBar).getByRole("button", { name: /^CloseDate\b/i }));
    fireEvent.click(await screen.findByRole("button", { name: "YTD" }));
    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "s-date",
          selection: expect.objectContaining({
            kind: "dateRange",
            start: expect.stringMatching(/^\d{4}-01-01$/),
            end: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          }),
        }),
      ),
    );

    // 4. Per-slicer Clear, Page-level Clear Slicers, and Remove
    fireEvent.click(
      screen.getByRole("button", { name: "Clear Industry Slicer" }),
    );
    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({ id: "s-ind", selection: null }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Clear Slicers" }));
    await waitFor(() =>
      expect(onClearPageSlicers).toHaveBeenCalledWith("rep-1", "page-1"),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Remove Industry Slicer" }),
    );
    await waitFor(() =>
      expect(onDeleteSlicer).toHaveBeenCalledWith("rep-1", "page-1", "s-ind"),
    );
  });

  it("displays Broken badge and schema drift warning for drifted Slicers", async () => {
    invokeMock.mockResolvedValue({
      kind: "kpiCard",
      valueLabel: "SUM(Amount)",
      value: 1275,
      recordCount: 6,
      format: "currency",
      decimals: 0,
      prefix: null,
      suffix: null,
      appliedFilterCount: 0,
    });

    const brokenSlicer: PageSlicer = {
      id: "s-broken",
      title: "LegacyIndustry",
      field: { datasetId: "ds-acc", column: "LegacyIndustry" },
      mode: "categorical",
      selection: null,
    };
    const warnings: SchemaDriftWarning[] = [
      {
        targetKind: "slicer",
        targetId: "s-broken",
        datasetId: "ds-acc",
        datasetName: "Accounts",
        missingColumn: "LegacyIndustry",
        message:
          "Column `LegacyIndustry` used by Slicer `LegacyIndustry` is missing on Dataset `Accounts` after refresh",
      },
    ];

    render(
      <ReportView
        reports={[makeReport([brokenSlicer])]}
        datasets={DATASETS}
        warnings={warnings}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={vi.fn()}
        onDeleteSlicer={vi.fn()}
        onClearPageSlicers={vi.fn()}
      />,
    );

    expect(screen.getByText("Broken")).toBeInTheDocument();
    expect(
      screen.getByRole("status", { name: "Visual schema drift warnings" }),
    ).toHaveTextContent(/LegacyIndustry/);
  });

  it("supports renaming a Slicer and switching its mode between Range and Category", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "query_visual") {
        return { kind: "incomplete", message: "Empty" };
      }
      if (cmd === "query_slicer_options") {
        return { kind: "numericRange", min: 50, max: 500, hasNull: false };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    const onSaveSlicer = vi.fn().mockResolvedValue(undefined);
    const amountSlicer: PageSlicer = {
      id: "s-amt",
      title: "Amount",
      field: { datasetId: "ds-opp", column: "Amount" },
      mode: "numericRange",
      selection: { kind: "numericRange", min: 100, max: 400 },
    };

    render(
      <ReportView
        reports={[makeReport([amountSlicer])]}
        datasets={DATASETS}
        dataVersion={1}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
        onSaveSlicer={onSaveSlicer}
        onDeleteSlicer={vi.fn()}
        onClearPageSlicers={vi.fn()}
      />,
    );

    // Open Amount Slicer popover
    fireEvent.click(
      screen.getByRole("button", { name: /Amount Slicer: 100/i }),
    );
    const titleInput = await screen.findByLabelText("Slicer title");
    fireEvent.change(titleInput, { target: { value: "Deal Size" } });
    fireEvent.keyDown(titleInput, { key: "Enter" });

    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "s-amt",
          title: "Deal Size",
          mode: "numericRange",
          selection: { kind: "numericRange", min: 100, max: 400 },
        }),
      ),
    );

    // Switch mode from Range to Category (clears incompatible numeric selection)
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    await waitFor(() =>
      expect(onSaveSlicer).toHaveBeenCalledWith(
        "rep-1",
        "page-1",
        expect.objectContaining({
          id: "s-amt",
          mode: "categorical",
          selection: null,
        }),
      ),
    );
  });
});
