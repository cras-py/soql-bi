import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportView } from "./ReportView";
import type {
  DatasetSummary,
  DrillThroughFilter,
  FieldRef,
  Page,
  PageSlicer,
  Report,
  Visual,
} from "../lib/ipc";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

afterEach(() => {
  cleanup();
  invokeMock.mockReset();
});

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
    soql: "SELECT Id, AccountId, Name, StageName, Amount FROM Opportunity",
    maxRows: 150_000,
    rowCount: 5,
    columns: [
      { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
      { name: "AccountId", duckdbType: "VARCHAR", salesforceType: "reference" },
      { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
      { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
    ],
  },
];

function buildDrillThroughReports(): Report[] {
  const overviewTable: Visual = {
    id: "vis-overview-table",
    title: "Industries",
    layout: { colSpan: 12, rowSpan: 1 },
    config: {
      kind: "table",
      columns: [
        { datasetId: "ds-acc", column: "Industry" },
        { datasetId: "ds-acc", column: "Name" },
      ],
      sortBy: null,
      sortDirection: "desc",
      pageSize: 50,
    },
  };

  const industryAccountsTable: Visual = {
    id: "vis-industry-accounts",
    title: "Industry Accounts",
    layout: { colSpan: 12, rowSpan: 1 },
    config: {
      kind: "table",
      columns: [
        { datasetId: "ds-acc", column: "Name" },
        { datasetId: "ds-acc", column: "Region" },
      ],
      sortBy: null,
      sortDirection: "desc",
      pageSize: 50,
    },
  };

  const accountOppsTable: Visual = {
    id: "vis-account-opps",
    title: "Account Deals",
    layout: { colSpan: 12, rowSpan: 1 },
    config: {
      kind: "table",
      columns: [
        { datasetId: "ds-opp", column: "Name" },
        { datasetId: "ds-opp", column: "StageName" },
        { datasetId: "ds-opp", column: "Amount" },
      ],
      sortBy: null,
      sortDirection: "desc",
      pageSize: 50,
    },
  };

  const overviewRegionSlicer: PageSlicer = {
    id: "sl-region",
    title: "Region",
    field: { datasetId: "ds-acc", column: "Region" },
    mode: "categorical",
    selection: {
      kind: "categorical",
      values: ["West"],
      includeNull: false,
    },
  };

  const industryStageSlicer: PageSlicer = {
    id: "sl-stage",
    title: "Stage",
    field: { datasetId: "ds-opp", column: "StageName" },
    mode: "categorical",
    selection: null,
  };

  const pageA: Page = {
    id: "p-overview",
    name: "Overview",
    slicers: [overviewRegionSlicer],
    visuals: [overviewTable],
  };

  const pageB: Page = {
    id: "p-industry",
    name: "Industry Detail",
    slicers: [industryStageSlicer],
    visuals: [industryAccountsTable],
    drillThroughFields: [{ datasetId: "ds-acc", column: "Industry" }],
    drillThroughKeepFilters: true,
  };

  const pageC: Page = {
    id: "p-account",
    name: "Account Detail",
    slicers: [],
    visuals: [accountOppsTable],
    drillThroughFields: [
      { datasetId: "ds-acc", column: "Industry" },
      { datasetId: "ds-acc", column: "Name" },
    ],
    drillThroughKeepFilters: true,
  };

  return [
    {
      id: "rep-1",
      name: "Pipeline",
      pages: [pageA, pageB, pageC],
    },
  ];
}

function setupDefaultInvokeMock() {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];

  invokeMock.mockImplementation(
    async (cmd: string, args: Record<string, unknown> = {}) => {
      calls.push({ cmd, args });
      if (cmd === "query_visual") {
        if (args.visualId === "vis-overview-table") {
          return {
            kind: "table",
            columns: [
              {
                datasetId: "ds-acc",
                datasetName: "Accounts",
                column: "Industry",
                label: "Industry",
                duckdbType: "VARCHAR",
                salesforceType: "picklist",
              },
              {
                datasetId: "ds-acc",
                datasetName: "Accounts",
                column: "Name",
                label: "Name",
                duckdbType: "VARCHAR",
                salesforceType: "string",
              },
            ],
            rows: [
              ["Technology", "Acme Corp"],
              ["Healthcare", "CareHealth"],
            ],
            totalRows: 2,
            offset: 0,
            limit: 50,
            appliedFilterCount: 1,
          };
        }
        if (args.visualId === "vis-industry-accounts") {
          return {
            kind: "table",
            columns: [
              {
                datasetId: "ds-acc",
                datasetName: "Accounts",
                column: "Name",
                label: "Name",
                duckdbType: "VARCHAR",
                salesforceType: "string",
              },
              {
                datasetId: "ds-acc",
                datasetName: "Accounts",
                column: "Region",
                label: "Region",
                duckdbType: "VARCHAR",
                salesforceType: "picklist",
              },
            ],
            rows: [["Acme Corp", "West"]],
            totalRows: 1,
            offset: 0,
            limit: 50,
            appliedFilterCount: 2,
          };
        }
        return {
          kind: "table",
          columns: [
            {
              datasetId: "ds-opp",
              datasetName: "Opportunities",
              column: "Name",
              label: "Name",
              duckdbType: "VARCHAR",
              salesforceType: "string",
            },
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
          rows: [["Acme Platform", "Closed Won", "500.00"]],
          totalRows: 1,
          offset: 0,
          limit: 50,
          appliedFilterCount: 3,
        };
      }
      if (cmd === "query_slicer_options") {
        return {
          kind: "categorical",
          options: [{ value: "Closed Won", count: 1 }],
          hasNull: false,
          nullCount: 0,
          totalDistinct: 1,
          truncated: false,
        };
      }
      if (cmd === "pick_export_csv_path") return "/tmp/Industry_Accounts.csv";
      if (cmd === "pick_export_xlsx_path") return "/tmp/Industry_Detail.xlsx";
      if (
        cmd === "export_visual_csv" ||
        cmd === "export_visual_xlsx" ||
        cmd === "export_page_xlsx"
      ) {
        return {
          path: String(args.path ?? "/tmp/out"),
          rowsExported: 1,
          sheetCount: 1,
          truncated: false,
        };
      }
      return [];
    },
  );

  return calls;
}

describe("ReportView Cross-Page Drill-Through", () => {
  it("configures Page drillThroughFields and drillThroughKeepFilters via the toolbar popover", async () => {
    setupDefaultInvokeMock();
    const reports = buildDrillThroughReports();
    const onUpdatePageDrillThrough = vi.fn(
      async (
        _reportId: string,
        _pageId: string,
        _fields: FieldRef[],
        _keep: boolean,
      ) => {},
    );

    render(
      <ReportView
        reports={reports}
        datasets={DATASETS}
        dataVersion={1}
        warnings={[
          {
            targetKind: "page",
            targetId: "p-overview",
            datasetId: "ds-acc",
            datasetName: "Accounts",
            missingColumn: "OldCol",
            message:
              "Column `OldCol` used by Drill-Through on Page `Overview` is missing on Dataset `Accounts` after refresh",
          },
        ]}
        onCreateReport={vi.fn()}
        onDeleteReport={vi.fn()}
        onCreatePage={vi.fn()}
        onDeletePage={vi.fn()}
        onUpdatePageDrillThrough={onUpdatePageDrillThrough}
        onSaveVisual={vi.fn()}
        onDeleteVisual={vi.fn()}
        onReorderVisuals={vi.fn()}
      />,
    );

    // Schema-drift warning for Page drill-through surfaces cleanly in ReportView
    expect(
      screen.getByRole("status", { name: "Visual schema drift warnings" }),
    ).toHaveTextContent(/OldCol.*Overview/i);

    // Open Drill-Through configuration popover on active Page (Overview)
    fireEvent.click(
      screen.getByRole("button", {
        name: "Configure Drill-Through for Overview",
      }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Configure Page Drill-Through",
    });

    // Add Accounts.Industry
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Accounts.Industry" }),
    );
    await waitFor(() =>
      expect(onUpdatePageDrillThrough).toHaveBeenCalledWith(
        "rep-1",
        "p-overview",
        [{ datasetId: "ds-acc", column: "Industry" }],
        true,
      ),
    );

    // Toggle "Keep all filters" off
    fireEvent.click(within(dialog).getByLabelText("Keep all filters"));
    await waitFor(() =>
      expect(onUpdatePageDrillThrough).toHaveBeenCalledWith(
        "rep-1",
        "p-overview",
        [],
        false,
      ),
    );
  });

  it("supports right-click context menu, cross-filter bar trigger, multi-level Back stack, removable chips, Slicer cascading, exports, and tab reset", async () => {
    const calls = setupDefaultInvokeMock();
    const reports = buildDrillThroughReports();

    render(
      <ReportView
        reports={reports}
        datasets={DATASETS}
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

    // Wait for Overview table data
    const techCell = await screen.findByText("Technology");

    // 1. Trigger Surface A: Right-click context menu on "Technology" -> shows both matching target Pages
    fireEvent.contextMenu(techCell, { clientX: 200, clientY: 180 });
    const ctxMenu = screen.getByRole("menu", { name: "Drill-through actions" });
    expect(
      within(ctxMenu).getByRole("menuitem", {
        name: "Drill through → Industry Detail",
      }),
    ).toBeInTheDocument();
    expect(
      within(ctxMenu).getByRole("menuitem", {
        name: "Drill through → Account Detail",
      }),
    ).toBeInTheDocument();

    // Jump Page A (Overview) -> Page B (Industry Detail)
    fireEvent.click(
      within(ctxMenu).getByRole("menuitem", {
        name: "Drill through → Industry Detail",
      }),
    );

    // Top Drill-Through Banner appears with Back button & carried chips (Industry=Technology + Region: West)
    const bannerB = await screen.findByRole("region", {
      name: "Active drill-through",
    });
    expect(
      within(bannerB).getByRole("button", { name: "← Back to Overview" }),
    ).toBeInTheDocument();
    expect(bannerB).toHaveTextContent("Accounts.Industry = Technology");
    expect(bannerB).toHaveTextContent("Accounts.Region: West");

    // Target-Page Visual query received carried drillThroughFilters
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.cmd === "query_visual" &&
            c.args.pageId === "p-industry" &&
            Array.isArray(c.args.drillThroughFilters) &&
            (c.args.drillThroughFilters as DrillThroughFilter[]).length === 2,
        ),
      ).toBe(true),
    );

    // Target-Page Slicer cascades with carried drillThroughFilters when opened
    const slicerBar = screen.getByRole("region", { name: "Page Slicer Bar" });
    fireEvent.click(
      within(slicerBar).getByRole("button", { name: /^Stage Slicer/i }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.cmd === "query_slicer_options" &&
            c.args.pageId === "p-industry" &&
            c.args.slicerId === "sl-stage" &&
            Array.isArray(c.args.drillThroughFilters) &&
            (c.args.drillThroughFilters as DrillThroughFilter[]).length === 2,
        ),
      ).toBe(true),
    );
    fireEvent.keyDown(document, { key: "Escape" });

    // CSV & Page .xlsx exports on target Page forward active drillThroughFilters
    fireEvent.click(
      screen.getByRole("button", { name: "Export Industry Accounts to CSV" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.cmd === "export_visual_csv" &&
            c.args.visualId === "vis-industry-accounts" &&
            Array.isArray(c.args.drillThroughFilters) &&
            (c.args.drillThroughFilters as DrillThroughFilter[]).length === 2,
        ),
      ).toBe(true),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Export Page (.xlsx)" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.cmd === "export_page_xlsx" &&
            c.args.pageId === "p-industry" &&
            Array.isArray(c.args.drillThroughFilters) &&
            (c.args.drillThroughFilters as DrillThroughFilter[]).length === 2,
        ),
      ).toBe(true),
    );

    // 2. Trigger Surface B: Click "Acme Corp" on Page B to cross-filter, then click "Drill through ↗"
    //    in the active cross-filter banner to jump Page B -> Page C (Account Detail)!
    const acmeCell = await screen.findByText("Acme Corp");
    fireEvent.click(acmeCell);

    const cfBar = await screen.findByRole("region", {
      name: "Active cross-filters",
    });
    const drillBtn = within(cfBar).getByRole("button", {
      name: "Drill through to Account Detail",
    });
    fireEvent.click(drillBtn);

    // Now on Page C (depth 2): banner shows ← Back to Industry Detail + breadcrumb + all 3 carried chips
    const bannerC = await screen.findByRole("region", {
      name: "Active drill-through",
    });
    expect(
      within(bannerC).getByRole("button", {
        name: "← Back to Industry Detail",
      }),
    ).toBeInTheDocument();
    expect(
      within(bannerC).getByLabelText("Drill-through path"),
    ).toHaveTextContent("Overview › Industry Detail");
    expect(bannerC).toHaveTextContent("Accounts.Name = Acme Corp");
    expect(bannerC).toHaveTextContent("Accounts.Industry = Technology");
    expect(bannerC).toHaveTextContent("Accounts.Region: West");

    // 3. Remove a single drill-through filter chip -> banner drops chip & re-queries Visual with 2 filters
    const prevQueryCount = calls.filter(
      (c) => c.cmd === "query_visual" && c.args.pageId === "p-account",
    ).length;
    fireEvent.click(
      within(bannerC).getByRole("button", {
        name: "Remove drill-through filter Accounts.Region: West",
      }),
    );
    expect(bannerC).not.toHaveTextContent("Accounts.Region: West");
    await waitFor(() => {
      const accountQueries = calls.filter(
        (c) => c.cmd === "query_visual" && c.args.pageId === "p-account",
      );
      expect(accountQueries.length).toBeGreaterThan(prevQueryCount);
      const latest = accountQueries[accountQueries.length - 1];
      expect(latest.args.drillThroughFilters).toHaveLength(2);
    });

    // 4. Multi-level Back: Page C -> Page B (still has Page B's banner!), then Page B -> Page A
    fireEvent.click(
      within(bannerC).getByRole("button", {
        name: "← Back to Industry Detail",
      }),
    );
    const returnedBannerB = await screen.findByRole("region", {
      name: "Active drill-through",
    });
    expect(
      within(returnedBannerB).getByRole("button", {
        name: "← Back to Overview",
      }),
    ).toBeInTheDocument();
    expect(returnedBannerB).toHaveTextContent("Accounts.Region: West");

    fireEvent.click(
      within(returnedBannerB).getByRole("button", {
        name: "← Back to Overview",
      }),
    );
    expect(
      screen.queryByRole("region", { name: "Active drill-through" }),
    ).not.toBeInTheDocument();

    // 5. Trigger Surface B with multiple targets: click "Technology" on Overview -> cross-filter bar
    //    shows a "Drill through ↗" dropdown menu listing both matching target Pages, then "Clear drill-through" clears it.
    const techCellAgain = await screen.findByText("Technology");
    fireEvent.click(techCellAgain);
    const overviewCfBar = await screen.findByRole("region", {
      name: "Active cross-filters",
    });
    fireEvent.click(
      within(overviewCfBar).getByRole("button", {
        name: /Drill through options for Accounts\.Industry = Technology/i,
      }),
    );
    const multiMenu = screen.getByRole("menu", {
      name: "Drill-through target Pages",
    });
    expect(
      within(multiMenu).getByRole("menuitem", {
        name: "Drill through → Industry Detail",
      }),
    ).toBeInTheDocument();
    expect(
      within(multiMenu).getByRole("menuitem", {
        name: "Drill through → Account Detail",
      }),
    ).toBeInTheDocument();

    // Escape dismisses the multi-target dropdown cleanly; reopening works immediately.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("menu", { name: "Drill-through target Pages" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      within(overviewCfBar).getByRole("button", {
        name: /Drill through options for Accounts\.Industry = Technology/i,
      }),
    );
    const reopenedMultiMenu = screen.getByRole("menu", {
      name: "Drill-through target Pages",
    });

    fireEvent.click(
      within(reopenedMultiMenu).getByRole("menuitem", {
        name: "Drill through → Industry Detail",
      }),
    );
    const bannerForClear = await screen.findByRole("region", {
      name: "Active drill-through",
    });
    fireEvent.click(
      within(bannerForClear).getByRole("button", {
        name: "Clear drill-through",
      }),
    );
    expect(
      screen.queryByRole("region", { name: "Active drill-through" }),
    ).not.toBeInTheDocument();

    // 6. Manual Page-tab click clears any active drill-through stack cleanly
    fireEvent.click(screen.getByRole("button", { name: /^Overview$/i }));
    const overviewGrid = await screen.findByTestId("page-grid");
    const techCellThird = await within(overviewGrid).findByText("Technology");
    fireEvent.contextMenu(techCellThird, { clientX: 120, clientY: 120 });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Drill through → Industry Detail" }),
    );
    expect(
      await screen.findByRole("region", { name: "Active drill-through" }),
    ).toBeInTheDocument();

    // Clicking "Account Detail" Page tab directly resets drill-through state
    fireEvent.click(screen.getByRole("button", { name: /^Account Detail/i }));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Active drill-through" }),
      ).not.toBeInTheDocument(),
    );
  });
});
