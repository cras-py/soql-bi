import { describe, expect, it } from "vitest";
import type {
  CrossFilter,
  DatasetSummary,
  DrillThroughFilter,
  Page,
  PageSlicer,
  Report,
} from "./ipc";
import {
  buildDrillThroughFilters,
  findEligibleDrillThroughTargets,
  formatDrillThroughFilterLabel,
  popDrillThroughStack,
  pushDrillThroughStack,
  reconcileDrillThroughStack,
  removeDrillThroughFilter,
  type DrillThroughStackEntry,
} from "./drillThrough";

const DATASETS: DatasetSummary[] = [
  {
    id: "ds-acc",
    name: "Accounts",
    orgConnectionId: "org-1",
    soql: "SELECT Id, Name, Industry, Region FROM Account",
    maxRows: 150_000,
    rowCount: 4,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      { name: "Industry", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "Region", duckdbType: "VARCHAR", salesforceType: "picklist" },
    ],
  },
  {
    id: "ds-opp",
    name: "Opportunities",
    orgConnectionId: "org-1",
    soql: "SELECT Id, AccountId, StageName, CloseDate, Amount FROM Opportunity",
    maxRows: 150_000,
    rowCount: 5,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "AccountId", duckdbType: "VARCHAR", salesforceType: "reference" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "CloseDate", duckdbType: "DATE", salesforceType: "date" },
      { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
    ],
  },
];

function makeReport(): Report {
  const overview: Page = {
    id: "p-overview",
    name: "Overview",
    visuals: [],
    slicers: [],
    drillThroughFields: [{ datasetId: "ds-acc", column: "Industry" }],
    drillThroughKeepFilters: true,
  };
  const industryDetail: Page = {
    id: "p-industry",
    name: "Industry Detail",
    visuals: [],
    slicers: [],
    drillThroughFields: [
      { datasetId: "ds-acc", column: "industry" },
      { datasetId: "ds-opp", column: "CloseDate" },
    ],
    drillThroughKeepFilters: true,
  };
  const accountDetail: Page = {
    id: "p-account",
    name: "Account Detail",
    visuals: [],
    slicers: [],
    drillThroughFields: [
      { datasetId: "ds-acc", column: "Industry" },
      { datasetId: "ds-acc", column: "Name" },
    ],
    drillThroughKeepFilters: false,
  };
  return {
    id: "rep-1",
    name: "Pipeline",
    pages: [overview, industryDetail, accountDetail],
  };
}

describe("drillThrough", () => {
  it("matches eligible target Pages across case-insensitive columns and date granularities while excluding current Page", () => {
    const report = makeReport();

    // From Overview, Industry matches Industry Detail and Account Detail (not Overview itself)
    const industryTargets = findEligibleDrillThroughTargets(
      report,
      "p-overview",
      { datasetId: "ds-acc", column: "Industry" },
    );
    expect(industryTargets.map((p) => p.id)).toEqual([
      "p-industry",
      "p-account",
    ]);

    // Fiscal-bucketed CloseDate matches target configured on raw CloseDate
    const dateTargets = findEligibleDrillThroughTargets(report, "p-overview", {
      datasetId: "ds-opp",
      column: "CloseDate",
      dateGranularity: "fiscalQuarter",
    });
    expect(dateTargets.map((p) => p.id)).toEqual(["p-industry"]);

    // Unconfigured column returns empty
    expect(
      findEligibleDrillThroughTargets(report, "p-overview", {
        datasetId: "ds-opp",
        column: "StageName",
      }),
    ).toEqual([]);
  });

  it("carries active source Slicers, cross-filters, and prior drill-through filters only when drillThroughKeepFilters is true", () => {
    const report = makeReport();
    const keepPage = report.pages[1]; // drillThroughKeepFilters: true
    const isolatedPage = report.pages[2]; // drillThroughKeepFilters: false

    const sourceSlicers: PageSlicer[] = [
      {
        id: "sl-region",
        title: "Region",
        field: { datasetId: "ds-acc", column: "Region" },
        mode: "categorical",
        selection: {
          kind: "categorical",
          values: ["West", "East"],
          includeNull: false,
        },
      },
      {
        id: "sl-empty",
        title: "Amount",
        field: { datasetId: "ds-opp", column: "Amount" },
        mode: "numericRange",
        selection: null,
      },
    ];
    const sourceCrossFilters: CrossFilter[] = [
      {
        sourceVisualId: "v-stage",
        field: { datasetId: "ds-opp", column: "StageName" },
        value: "Closed Won",
      },
      // Duplicate of the drilled datum itself should not be emitted twice
      {
        sourceVisualId: "v-ind",
        field: { datasetId: "ds-acc", column: "Industry" },
        value: "Technology",
      },
    ];
    const priorDrillThrough: DrillThroughFilter[] = [
      {
        field: {
          datasetId: "ds-opp",
          column: "CloseDate",
          dateGranularity: "fiscalQuarter",
        },
        condition: { kind: "datum", value: "FY2027-Q1" },
      },
    ];

    const kept = buildDrillThroughFilters({
      datum: {
        sourceVisualId: "v-ind",
        field: { datasetId: "ds-acc", column: "Industry" },
        value: "Technology",
      },
      targetPage: keepPage,
      sourcePageSlicers: sourceSlicers,
      sourceCrossFilters,
      sourceDrillThroughFilters: priorDrillThrough,
      datasets: DATASETS,
    });
    expect(kept.map((e) => e.label)).toEqual([
      "Accounts.Industry = Technology",
      "Opportunities.CloseDate (Fiscal Quarter) = FY2027-Q1",
      "Accounts.Region: West, East",
      "Opportunities.StageName = Closed Won",
    ]);
    expect(kept[0].isPrimary).toBe(true);
    expect(kept[1].isPrimary).toBe(false);

    const isolated = buildDrillThroughFilters({
      datum: {
        sourceVisualId: "v-ind",
        field: { datasetId: "ds-acc", column: "Industry" },
        value: "Technology",
      },
      targetPage: isolatedPage,
      sourcePageSlicers: sourceSlicers,
      sourceCrossFilters,
      sourceDrillThroughFilters: priorDrillThrough,
      datasets: DATASETS,
    });
    expect(isolated.map((e) => e.label)).toEqual([
      "Accounts.Industry = Technology",
    ]);

    // Right-clicking a DIFFERENT datum on a Visual that already has its own cross-filter
    // must NOT carry that same Visual's contradictory cross-filter alongside the drilled datum.
    const differentDatumOnSameVisual = buildDrillThroughFilters({
      datum: {
        sourceVisualId: "v-ind",
        field: { datasetId: "ds-acc", column: "Industry" },
        value: "Healthcare",
      },
      targetPage: keepPage,
      sourcePageSlicers: [],
      sourceCrossFilters,
      sourceDrillThroughFilters: [],
      datasets: DATASETS,
    });
    expect(differentDatumOnSameVisual.map((e) => e.label)).toEqual([
      "Accounts.Industry = Healthcare",
      "Opportunities.StageName = Closed Won",
    ]);

    // Null datum and literal "__NULL__" value must not collide during deduplication.
    const nullAndSentinel = buildDrillThroughFilters({
      datum: {
        sourceVisualId: "v-1",
        field: { datasetId: "ds-acc", column: "Industry" },
        value: null,
      },
      targetPage: keepPage,
      sourcePageSlicers: [],
      sourceCrossFilters: [
        {
          sourceVisualId: "v-2",
          field: { datasetId: "ds-acc", column: "Industry" },
          value: "__NULL__",
        },
      ],
      sourceDrillThroughFilters: [],
      datasets: DATASETS,
    });
    expect(nullAndSentinel.map((e) => e.label)).toEqual([
      "Accounts.Industry = (Blank)",
      "Accounts.Industry = __NULL__",
    ]);
  });

  it("manages multi-level navigation stack push, chip removal, pop, and Page reconciliation", () => {
    const report = makeReport();
    const step1: DrillThroughStackEntry = {
      sourceReportId: report.id,
      sourcePageId: "p-overview",
      sourcePageName: "Overview",
      targetPageId: "p-industry",
      targetPageName: "Industry Detail",
      filters: [
        {
          id: "dt-1",
          filter: {
            field: { datasetId: "ds-acc", column: "Industry" },
            condition: { kind: "datum", value: "Technology" },
          },
          label: "Accounts.Industry = Technology",
          isPrimary: true,
        },
        {
          id: "dt-2",
          filter: {
            field: { datasetId: "ds-opp", column: "StageName" },
            condition: { kind: "datum", value: "Closed Won" },
          },
          label: "Opportunities.StageName = Closed Won",
          isPrimary: false,
        },
      ],
    };
    const step2: DrillThroughStackEntry = {
      sourceReportId: report.id,
      sourcePageId: "p-industry",
      sourcePageName: "Industry Detail",
      targetPageId: "p-account",
      targetPageName: "Account Detail",
      filters: [
        {
          id: "dt-3",
          filter: {
            field: { datasetId: "ds-acc", column: "Name" },
            condition: { kind: "datum", value: "Acme Corp" },
          },
          label: "Accounts.Name = Acme Corp",
          isPrimary: true,
        },
      ],
    };

    let stack = pushDrillThroughStack([], step1);
    stack = pushDrillThroughStack(stack, step2);
    expect(stack).toHaveLength(2);

    // Popping from Page C returns to Page B with Page B's filters intact
    const popped1 = popDrillThroughStack(stack);
    expect(popped1.returnPageId).toBe("p-industry");
    expect(popped1.nextStack).toHaveLength(1);
    expect(popped1.nextStack[0].filters).toHaveLength(2);

    // Removing a chip removes only that filter from the top stack entry
    const trimmed = removeDrillThroughFilter(popped1.nextStack, "dt-2");
    expect(trimmed[0].filters.map((f) => f.id)).toEqual(["dt-1"]);

    // Reconcile refreshes renamed Page names and drops stack when active page doesn't match
    const renamedReport: Report = {
      ...report,
      pages: report.pages.map((p) =>
        p.id === "p-overview" ? { ...p, name: "Exec Overview" } : p,
      ),
    };
    const reconciled = reconcileDrillThroughStack(
      trimmed,
      renamedReport,
      "p-industry",
    );
    expect(reconciled[0].sourcePageName).toBe("Exec Overview");
    expect(
      reconcileDrillThroughStack(trimmed, renamedReport, "p-overview"),
    ).toEqual([]);
  });

  it("formats blank datum and numeric/date slicer drill-through filters cleanly", () => {
    expect(
      formatDrillThroughFilterLabel(
        {
          field: { datasetId: "ds-acc", column: "Industry" },
          condition: { kind: "datum", value: null },
        },
        DATASETS,
      ),
    ).toBe("Accounts.Industry = (Blank)");

    expect(
      formatDrillThroughFilterLabel(
        {
          field: { datasetId: "ds-opp", column: "Amount" },
          condition: {
            kind: "slicer",
            selection: { kind: "numericRange", min: 100, max: 500 },
          },
        },
        DATASETS,
      ),
    ).toBe("Opportunities.Amount: 100 – 500");

    expect(
      formatDrillThroughFilterLabel(
        {
          field: { datasetId: "ds-opp", column: "CloseDate" },
          condition: {
            kind: "slicer",
            selection: {
              kind: "dateRange",
              start: "2026-02-01",
              end: "2026-04-30",
            },
          },
        },
        DATASETS,
      ),
    ).toBe("Opportunities.CloseDate: 2026-02-01 – 2026-04-30");
  });
});
