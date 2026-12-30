import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { App } from "./App";
import type { DataModelSnapshot } from "./lib/ipc";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);

type IpcHandler = (args?: Record<string, unknown>) => unknown | Promise<unknown>;

const EMPTY_SNAPSHOT: DataModelSnapshot = {
  queries: [],
  datasets: [],
  relationships: [],
  warnings: [],
  queryLimitWarning: null,
};

function mockIpc(overrides: Record<string, IpcHandler> = {}) {
  const defaults: Record<string, IpcHandler> = {
    get_engine_health: () => ({ duckdbVersion: "v1.2.1" }),
    list_org_connections: () => [],
    get_data_model_snapshot: () => EMPTY_SNAPSHOT,
    list_reports: () => [],
    get_workbook_status: () => ({ path: null, name: "Untitled Workbook" }),
    list_org_sobjects: () => [],
    describe_org_sobject: () => ({ name: "Account", fields: [] }),
  };
  const handlers = { ...defaults, ...overrides };
  invokeMock.mockImplementation(async (cmd, args) => {
    const handler = handlers[cmd];
    if (!handler) throw new Error(`unexpected command: ${cmd}`);
    return handler(args as Record<string, unknown> | undefined);
  });
}

const LAZY_PANEL_TIMEOUT = { timeout: 5000 };

describe("App shell, SOQL query workflow, and Data Model", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    listenMock.mockResolvedValue(() => {});
  });

  it("displays the embedded DuckDB engine version returned over Tauri IPC", async () => {
    mockIpc();
    render(<App />);

    expect(await screen.findByText(/v1\.2\.1/)).toBeInTheDocument();
    expect(screen.getByText(/ready/i)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_engine_health");
  });

  it("displays an error message when the analytical engine health check fails", async () => {
    mockIpc({
      get_engine_health: () => {
        throw new Error("engine offline");
      },
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /engine offline/i,
    );
  });

  it("discovers an sf CLI org, imports it with a custom name, runs a SOQL query, and previews the DuckDB dataset", async () => {
    const discoveredOrg = {
      alias: "my-dev",
      username: "analyst@example.com",
      orgId: "00D000000000001AAA",
      instanceUrl: "https://acme-dev.my.salesforce.com",
      apiVersion: "68.0",
      isSandbox: false,
      connectedStatus: "Connected",
    };

    const datasetSummary = {
      id: "ds-1",
      name: "Opportunities",
      orgConnectionId: "conn-1",
      soql: "SELECT Id, Amount, Account.Name FROM Opportunity",
      maxRows: 50000,
      rowCount: 2,
      columns: [
        { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
        {
          name: "Amount",
          duckdbType: "DECIMAL(18,2)",
          salesforceType: "currency",
        },
        {
          name: "Account.Name",
          duckdbType: "VARCHAR",
          salesforceType: "string",
        },
      ],
    };

    let currentSnapshot: DataModelSnapshot = EMPTY_SNAPSHOT;

    mockIpc({
      discover_sf_orgs: () => [discoveredOrg],
      import_org_connection: (args) => ({
        id: "conn-1",
        name: (args?.name as string) || discoveredOrg.alias,
        orgId: discoveredOrg.orgId,
        instanceUrl: discoveredOrg.instanceUrl,
        username: discoveredOrg.username,
        apiVersion: discoveredOrg.apiVersion,
        isSandbox: false,
      }),
      get_data_model_snapshot: () => currentSnapshot,
      execute_query: () => {
        currentSnapshot = {
          queries: [
            {
              id: "ds-1",
              name: "Opportunities",
              orgConnectionId: "conn-1",
              soql: datasetSummary.soql,
              maxRows: 50000,
            },
          ],
          datasets: [datasetSummary],
          relationships: [],
          warnings: [],
          queryLimitWarning: null,
        };
        return datasetSummary;
      },
      preview_dataset: () => ({
        dataset: datasetSummary,
        offset: 0,
        limit: 100,
        rows: [
          ["0061", "12500.50", "Acme Corp"],
          ["0062", "4000.00", "Globex"],
        ],
      }),
    });

    render(<App />);

    fireEvent.click(
      await screen.findByRole("button", { name: /discover sf orgs/i }),
    );

    const nameInput = await screen.findByLabelText(
      /connection name for my-dev/i,
    );
    fireEvent.change(nameInput, { target: { value: "Prod Sales" } });
    fireEvent.click(screen.getByRole("button", { name: /^import$/i }));

    expect(await screen.findByText("Prod Sales")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith(
      "import_org_connection",
      expect.objectContaining({ name: "Prod Sales" }),
    );

    fireEvent.change(screen.getByLabelText(/dataset name/i), {
      target: { value: "Opportunities" },
    });
    fireEvent.change(screen.getByLabelText(/row cap/i), {
      target: { value: "50000" },
    });
    fireEvent.click(screen.getByRole("button", { name: /run query/i }));

    expect(await screen.findByText("Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("12500.50")).toBeInTheDocument();
    expect(screen.getByText("DECIMAL(18,2)")).toBeInTheDocument();
    expect(screen.getByText("Account.Name")).toBeInTheDocument();
  });

  it("cancels an in-flight query when the user clicks Cancel", async () => {
    let rejectQuery!: (err: Error) => void;
    const pendingQuery = new Promise((_, reject) => {
      rejectQuery = reject;
    });

    mockIpc({
      list_org_connections: () => [
        {
          id: "conn-1",
          name: "my-dev",
          orgId: "00D1",
          instanceUrl: "https://acme.my.salesforce.com",
          username: "analyst@example.com",
          apiVersion: "68.0",
          isSandbox: false,
        },
      ],
      execute_query: () => pendingQuery,
      cancel_query: () => {
        rejectQuery(new Error("query cancelled"));
        return true;
      },
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /run query/i }));
    fireEvent.click(await screen.findByRole("button", { name: /cancel/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /query cancelled/i,
    );
    expect(invokeMock).toHaveBeenCalledWith(
      "cancel_query",
      expect.objectContaining({ runId: expect.any(String) }),
    );
  });

  it("executes the active query when F5 is pressed", async () => {
    const datasetSummary = {
      id: "ds-f5",
      name: "Accounts",
      orgConnectionId: "conn-1",
      soql: "SELECT Id, Name FROM Account LIMIT 50",
      maxRows: 150000,
      rowCount: 1,
      columns: [{ name: "Id", duckdbType: "VARCHAR", salesforceType: "id" }],
    };

    mockIpc({
      list_org_connections: () => [
        {
          id: "conn-1",
          name: "my-dev",
          orgId: "00D1",
          instanceUrl: "https://acme.my.salesforce.com",
          username: "analyst@example.com",
          apiVersion: "68.0",
          isSandbox: false,
        },
      ],
      execute_query: () => datasetSummary,
      preview_dataset: () => ({
        dataset: datasetSummary,
        offset: 0,
        limit: 100,
        rows: [["001F5"]],
      }),
    });

    render(<App />);
    await screen.findByText("my-dev");

    fireEvent.keyDown(window, { key: "F5" });

    expect(await screen.findByText("001F5")).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith(
      "execute_query",
      expect.objectContaining({ runId: expect.any(String) }),
    );
  });

  it("shows soft query limit warning, supports Refresh All, and manages Relationships + schema drift in the Data Model view", async () => {
    let snapshot: DataModelSnapshot = {
      queries: [
        {
          id: "ds-acc",
          name: "Accounts",
          orgConnectionId: "conn-1",
          soql: "SELECT Id, Name FROM Account",
          maxRows: 150000,
        },
        {
          id: "ds-opp",
          name: "Opportunities",
          orgConnectionId: "conn-1",
          soql: "SELECT Id, AccountId, Amount FROM Opportunity",
          maxRows: 150000,
        },
      ],
      datasets: [
        {
          id: "ds-acc",
          name: "Accounts",
          orgConnectionId: "conn-1",
          soql: "SELECT Id, Name FROM Account",
          maxRows: 150000,
          rowCount: 10,
          columns: [
            { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
            { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
          ],
        },
        {
          id: "ds-opp",
          name: "Opportunities",
          orgConnectionId: "conn-1",
          soql: "SELECT Id, AccountId, Amount FROM Opportunity",
          maxRows: 150000,
          rowCount: 25,
          columns: [
            { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
            {
              name: "AccountId",
              duckdbType: "VARCHAR",
              salesforceType: "reference",
            },
          ],
        },
      ],
      relationships: [],
      warnings: [
        {
          targetKind: "relationship",
          targetId: "rel-old",
          datasetId: "ds-opp",
          datasetName: "Opportunities",
          missingColumn: "LegacyAccount__c",
          message:
            "Column `LegacyAccount__c` is missing on Dataset `Opportunities` after refresh",
        },
      ],
      queryLimitWarning:
        "This Workbook has 21 Queries (recommended soft limit is 20).",
    };

    mockIpc({
      list_org_connections: () => [
        {
          id: "conn-1",
          name: "my-dev",
          orgId: "00D1",
          instanceUrl: "https://acme.my.salesforce.com",
          username: "analyst@example.com",
          apiVersion: "68.0",
          isSandbox: false,
        },
      ],
      get_data_model_snapshot: () => snapshot,
      refresh_all_datasets: () => ({
        refreshed: snapshot.datasets,
        failures: [],
        warnings: snapshot.warnings,
      }),
      create_relationship: (args) => {
        const input = args?.input as {
          fromDatasetId: string;
          fromColumn: string;
          toDatasetId: string;
          toColumn: string;
          filterDirection: "single" | "bidirectional";
        };
        const created = { id: "rel-1", ...input };
        snapshot = {
          ...snapshot,
          relationships: [...snapshot.relationships, created],
        };
        return created;
      },
      save_model_layout: (args) => {
        const layout = (args?.layout ?? {}) as Record<
          string,
          { x: number; y: number }
        >;
        snapshot = { ...snapshot, modelLayout: layout };
        return layout;
      },
    });

    render(<App />);

    // Soft 20-query warning banner is visible in sidebar
    expect(
      await screen.findByText(/recommended soft limit is 20/i),
    ).toBeInTheDocument();

    // Trigger Refresh All
    fireEvent.click(screen.getByRole("button", { name: /refresh all/i }));
    expect(invokeMock).toHaveBeenCalledWith(
      "refresh_all_datasets",
      expect.objectContaining({ runId: expect.any(String) }),
    );

    // Switch to Data Model tab (defaults to interactive ER Diagram view)
    fireEvent.click(screen.getByRole("button", { name: /data model/i }));
    expect(
      await screen.findByText(/schema drift detected/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/LegacyAccount__c.*missing on Dataset `Opportunities`/i),
    ).toBeInTheDocument();

    // Switch to List view and add a Relationship (Accounts.Id -> Opportunities.AccountId)
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.change(screen.getByLabelText(/^to column$/i), {
      target: { value: "AccountId" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add relationship/i }));

    expect(await screen.findByText("Accounts.Id")).toBeInTheDocument();
    expect(screen.getByText("Opportunities.AccountId")).toBeInTheDocument();
    expect(screen.getByText("1 → many")).toBeInTheDocument();

    // Switch back to Diagram view, verify Relationship edge is rendered, and persist layout via Auto-Arrange
    fireEvent.click(screen.getByRole("button", { name: "Diagram" }));
    expect(
      screen.getByRole("button", {
        name: /Relationship Accounts\.Id → Opportunities\.AccountId/i,
      }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Auto-Arrange" }));
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        "save_model_layout",
        expect.objectContaining({
          layout: expect.objectContaining({
            "ds-acc": expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
            "ds-opp": expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
          }),
        }),
      );
    });
  });

  it("re-queries Report Visuals when a Dataset is refreshed or deleted from the sidebar", async () => {
    let visualQueryCalls = 0;
    const datasetSummary = {
      id: "ds-opp",
      name: "Opportunities",
      orgConnectionId: "conn-1",
      soql: "SELECT Id, StageName, Amount FROM Opportunity",
      maxRows: 150000,
      rowCount: 2,
      columns: [
        { name: "StageName", duckdbType: "VARCHAR", salesforceType: "picklist" },
        { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
      ],
    };

    let snapshot: DataModelSnapshot = {
      queries: [
        {
          id: "ds-opp",
          name: "Opportunities",
          orgConnectionId: "conn-1",
          soql: datasetSummary.soql,
          maxRows: 150000,
        },
      ],
      datasets: [datasetSummary],
      relationships: [],
      warnings: [],
      queryLimitWarning: null,
    };

    mockIpc({
      get_data_model_snapshot: () => snapshot,
      list_reports: () => [
        {
          id: "rep-1",
          name: "Pipeline",
          pages: [
            {
              id: "p-1",
              name: "Page 1",
              visuals: [
                {
                  id: "v-1",
                  title: "Stage Revenue",
                  layout: { colSpan: 6, rowSpan: 1 },
                  config: {
                    kind: "barChart",
                    dimension: { datasetId: "ds-opp", column: "StageName" },
                    valueField: { datasetId: "ds-opp", column: "Amount" },
                    aggregation: "sum",
                    sortDirection: "desc",
                    limit: 25,
                  },
                },
              ],
            },
          ],
        },
      ],
      refresh_dataset: () => datasetSummary,
      delete_query: () => {
        snapshot = { ...snapshot, queries: [], datasets: [] };
      },
      query_visual: () => {
        visualQueryCalls++;
        if (snapshot.datasets.length === 0) {
          throw new Error("dataset not found: ds-opp");
        }
        return {
          kind: "barChart",
          dimensionLabel: "StageName",
          valueLabel: "SUM(Amount)",
          categories: ["Closed Won"],
          values: [5000],
        };
      },
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /reports \(1\)/i }));

    expect(
      await screen.findByText(
        "SUM(Amount) by StageName",
        {},
        LAZY_PANEL_TIMEOUT,
      ),
    ).toBeInTheDocument();
    expect(visualQueryCalls).toBe(1);

    // Refreshing the Dataset in the sidebar triggers Visual re-query
    fireEvent.click(screen.getByLabelText("Refresh Opportunities"));
    await waitFor(() => expect(visualQueryCalls).toBe(2));

    // Deleting the Dataset in the sidebar triggers Visual re-query and shows non-crashing error
    fireEvent.click(screen.getByLabelText("Delete Opportunities"));
    await waitFor(() => expect(visualQueryCalls).toBe(3));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /dataset not found/i,
    );
  }, 15_000);

  it("saves and reopens a .soqlbi Workbook offline and lets users remap unauthenticated Org Connections", async () => {
    let orgConns = [
      {
        id: "conn-prod",
        name: "Prod Org",
        orgId: "00D2",
        instanceUrl: "https://prod.my.salesforce.com",
        username: "prod@example.com",
        apiVersion: "64.0",
        isSandbox: false,
        authStatus: "unauthenticated" as "authenticated" | "unauthenticated",
      },
    ];
    const cachedDataset = {
      id: "ds-opp",
      name: "Opportunities",
      orgConnectionId: "conn-prod",
      soql: "SELECT Id, Name FROM Opportunity",
      maxRows: 150000,
      rowCount: 1,
      columns: [
        { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
        { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
      ],
    };
    const openedSnapshot: DataModelSnapshot = {
      queries: [
        {
          id: "ds-opp",
          name: "Opportunities",
          orgConnectionId: "conn-prod",
          soql: cachedDataset.soql,
          maxRows: 150000,
        },
      ],
      datasets: [cachedDataset],
      relationships: [],
      warnings: [],
      queryLimitWarning: null,
    };
    let isOpened = false;

    mockIpc({
      list_org_connections: () => (isOpened ? orgConns : []),
      get_data_model_snapshot: () => (isOpened ? openedSnapshot : EMPTY_SNAPSHOT),
      pick_save_workbook_path: () => "/tmp/Pipeline.soqlbi",
      save_workbook: () => ({
        path: "/tmp/Pipeline.soqlbi",
        name: "Pipeline.soqlbi",
      }),
      pick_open_workbook_path: () => "/tmp/Shared.soqlbi",
      open_workbook: () => {
        isOpened = true;
        return {
          status: { path: "/tmp/Shared.soqlbi", name: "Shared.soqlbi" },
          matchedOrgCount: 0,
          unauthenticatedOrgCount: 1,
        };
      },
      preview_dataset: () => ({
        dataset: cachedDataset,
        offset: 0,
        limit: 100,
        rows: [["0061", "Offline Cached Deal"]],
      }),
      discover_sf_orgs: () => [
        {
          alias: "local-dev",
          username: "me@example.com",
          orgId: "00D9",
          instanceUrl: "https://dev.my.salesforce.com",
          apiVersion: "68.0",
          isSandbox: true,
          connectedStatus: "Connected",
        },
      ],
      remap_org_connection: () => {
        orgConns = [
          {
            ...orgConns[0],
            orgId: "00D9",
            username: "me@example.com",
            authStatus: "authenticated",
          },
        ];
        return orgConns[0];
      },
      refresh_dataset: () => {
        if (orgConns[0].authStatus === "unauthenticated") {
          throw new Error(
            "Org Connection `Prod Org` (00D2) is not authenticated on this machine; remap it to a local sf CLI org before refreshing",
          );
        }
        return cachedDataset;
      },
    });

    render(<App />);
    await screen.findByText(/DuckDB v1\.2\.1/i);

    // Save As via Save button when untitled
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(await screen.findByText(/Saved Pipeline\.soqlbi/i)).toBeInTheDocument();

    // Open offline .soqlbi Workbook -> shows offline notice, cached rows, and Unauthenticated badge
    fireEvent.click(screen.getByRole("button", { name: "Open…" }));
    expect(
      await screen.findByText(/Opened Shared\.soqlbi offline/i),
    ).toBeInTheDocument();
    expect(await screen.findByText("Offline Cached Deal")).toBeInTheDocument();
    expect(screen.getByText("Unauthenticated")).toBeInTheDocument();

    // Clicking Refresh on an unauthenticated Org Connection prompts to remap
    fireEvent.click(screen.getByLabelText("Refresh Opportunities"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /not authenticated on this machine.*remap/i,
    );

    // Remap unauthenticated Org Connection to local sf CLI org
    fireEvent.click(screen.getByRole("button", { name: "Remap…" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Use for Prod Org" }),
    );
    expect(
      await screen.findByText(/Remapped Prod Org to me@example\.com/i),
    ).toBeInTheDocument();
    expect(screen.queryByText("Unauthenticated")).not.toBeInTheDocument();
  });

  it("exports a .soqlbit Template, opens it as an untitled Workbook with a non-blocking setup banner, and refreshes after remapping", async () => {
    let workbookStatus: { path: string | null; name: string } = {
      path: "/tmp/Pipeline.soqlbi",
      name: "Pipeline.soqlbi",
    };
    let orgs: Array<Record<string, unknown>> = [
      {
        id: "org-1",
        name: "Prod Org",
        orgId: "00DPROD",
        instanceUrl: "https://prod.example.com",
        username: "admin@prod.com",
        apiVersion: "64.0",
        isSandbox: false,
        authStatus: "authenticated",
      },
    ];
    let datasets: Array<Record<string, unknown>> = [
      {
        id: "q-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, Name FROM Opportunity",
        maxRows: 150000,
        rowCount: 1,
        columns: [
          { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
          { name: "Name", duckdbType: "VARCHAR", salesforceType: "string" },
        ],
      },
    ];
    const queries = [
      {
        id: "q-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, Name FROM Opportunity",
        maxRows: 150000,
      },
    ];

    const pickedSavePaths: Array<string | null> = [];
    const exportedPaths: string[] = [];

    mockIpc({
      list_org_connections: () => orgs,
      get_workbook_status: () => workbookStatus,
      get_data_model_snapshot: () => ({
        queries,
        datasets,
        relationships: [],
        warnings: [],
        queryLimitWarning: null,
      }),
      pick_export_template_path: () => "/tmp/Pipeline.soqlbit",
      export_template: (payload) => {
        exportedPaths.push(String(payload?.path));
        return { path: String(payload?.path), name: "Pipeline.soqlbit" };
      },
      pick_open_workbook_path: () => "/tmp/SharedTemplate.soqlbit",
      open_workbook: () => {
        workbookStatus = { path: null, name: "Untitled Workbook" };
        orgs = [
          {
            id: "org-1",
            name: "Prod Org",
            orgId: "",
            instanceUrl: "",
            username: "",
            apiVersion: "64.0",
            isSandbox: false,
            authStatus: "unauthenticated",
          },
        ];
        datasets = [{ ...datasets[0], rowCount: 0 }];
        return {
          status: workbookStatus,
          isTemplate: true,
          templateName: "SharedTemplate.soqlbit",
          matchedOrgCount: 0,
          unauthenticatedOrgCount: 1,
        };
      },
      preview_dataset: () => ({
        dataset: datasets[0],
        offset: 0,
        limit: 100,
        rows: datasets[0].rowCount === 0 ? [] : [["0061", "Fresh Deal"]],
      }),
      pick_save_workbook_path: (payload) => {
        pickedSavePaths.push((payload?.defaultName as string | null) ?? null);
        return "/tmp/SharedTemplate.soqlbi";
      },
      save_workbook: (payload) => {
        workbookStatus = {
          path: String(payload?.path),
          name: "SharedTemplate.soqlbi",
        };
        return workbookStatus;
      },
      discover_sf_orgs: () => [
        {
          alias: "my-org",
          username: "analyst@example.com",
          orgId: "00DLOCAL",
          instanceUrl: "https://local.example.com",
          apiVersion: "64.0",
          isSandbox: false,
          connectedStatus: "Connected",
        },
      ],
      remap_org_connection: (payload) => {
        const target = payload?.org as Record<string, unknown>;
        orgs = [
          {
            id: "org-1",
            name: "Prod Org",
            orgId: target.orgId,
            instanceUrl: target.instanceUrl,
            username: target.username,
            apiVersion: target.apiVersion,
            isSandbox: target.isSandbox,
            authStatus: "authenticated",
          },
        ];
        return orgs[0];
      },
      refresh_all_datasets: () => {
        datasets = [{ ...datasets[0], rowCount: 1 }];
        return {
          refreshed: datasets,
          failures: [],
          warnings: [],
        };
      },
    });

    render(<App />);

    // 1. Export Template… leaves active .soqlbi Workbook path intact
    const exportBtn = await screen.findByRole("button", {
      name: "Export Template…",
    });
    fireEvent.click(exportBtn);
    expect(
      await screen.findByText(/Exported Template Pipeline\.soqlbit/i),
    ).toBeInTheDocument();
    expect(exportedPaths).toEqual(["/tmp/Pipeline.soqlbit"]);
    expect(
      screen.getByText(/Pipeline\.soqlbi · Local SOQL Data Model/i),
    ).toBeInTheDocument();

    // 2. Open .soqlbit Template -> Untitled Workbook + non-blocking Template setup banner
    fireEvent.click(screen.getByRole("button", { name: "Open…" }));
    const banner = await screen.findByRole("status");
    expect(banner).toHaveTextContent(
      /Opened Template SharedTemplate\.soqlbit — map Org Connections and run Refresh All to load data/i,
    );
    expect(
      screen.getByText(/Untitled Workbook · Local SOQL Data Model/i),
    ).toBeInTheDocument();
    expect(screen.getByText("Unauthenticated")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Prod Org (Unauthenticated)" }),
    ).toBeInTheDocument();

    // 3. Banner can be dismissed without losing the suggested <TemplateName>.soqlbi save name
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss template banner" }),
    );
    expect(
      screen.queryByRole("button", { name: "Dismiss template banner" }),
    ).not.toBeInTheDocument();

    // Re-open Template to verify banner quick actions + Save As detachment
    fireEvent.click(screen.getByRole("button", { name: "Open…" }));
    expect(
      await screen.findByRole("button", { name: "Map Org Connections" }),
    ).toBeInTheDocument();

    // 4. Use the Template banner quick actions to map Org Connections and run Refresh All
    fireEvent.click(
      screen.getByRole("button", { name: "Map Org Connections" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remap…" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Use for Prod Org" }),
    );
    expect(
      await screen.findByText(/Remapped Prod Org to analyst@example\.com/i),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh All Now" }),
    );
    expect(await screen.findByText("Fresh Deal")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Dismiss template banner" }),
    ).not.toBeInTheDocument();

    // 5. Clicking Save after Refresh All still prompts Save As with SharedTemplate.soqlbi (never overwriting .soqlbit)
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(
      await screen.findByText(/Saved SharedTemplate\.soqlbi/i),
    ).toBeInTheDocument();
    expect(pickedSavePaths).toEqual(["SharedTemplate.soqlbi"]);
  });

  it("authors, previews, surfaces drift on, and deletes a DuckDB SQL Derived Table", async () => {
    let derivedTables: Array<Record<string, unknown>> = [];
    let datasets: Array<Record<string, unknown>> = [
      {
        id: "q-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, Amount FROM Opportunity",
        maxRows: 150000,
        rowCount: 2,
        columns: [
          { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
          { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
        ],
      },
    ];
    let warnings: Array<Record<string, unknown>> = [];

    mockIpc({
      get_data_model_snapshot: () => ({
        queries: [
          {
            id: "q-opp",
            name: "Opportunities",
            orgConnectionId: "org-1",
            soql: "SELECT Id, Amount FROM Opportunity",
            maxRows: 150000,
          },
        ],
        derivedTables,
        datasets,
        relationships: [],
        warnings,
        queryLimitWarning: null,
      }),
      create_derived_table: (payload) => {
        const input = payload?.input as { name: string; sql: string };
        if (input.name === "BrokenSQL") {
          throw new Error("Derived Table SQL must be a read-only SELECT or WITH query");
        }
        const def = {
          id: "dt-1",
          name: input.name,
          sql: input.sql,
          lastError: null as string | null,
        };
        const summary = {
          id: "dt-1",
          name: input.name,
          orgConnectionId: "",
          soql: "",
          maxRows: 0,
          rowCount: 1,
          isDerived: true,
          columns: [
            { name: "TotalAmount", duckdbType: "DECIMAL(18,2)", salesforceType: null },
          ],
        };
        derivedTables = [def];
        datasets = [...datasets, summary];
        return { definition: def, summary };
      },
      update_derived_table: (payload) => {
        const input = payload?.input as { name: string; sql: string };
        const def = {
          id: "dt-1",
          name: input.name,
          sql: input.sql,
          lastError: "Column StageName not found" as string | null,
        };
        const summary = {
          id: "dt-1",
          name: input.name,
          orgConnectionId: "",
          soql: "",
          maxRows: 0,
          rowCount: 1,
          isDerived: true,
          columns: [
            { name: "TotalAmount", duckdbType: "DECIMAL(18,2)", salesforceType: null },
          ],
        };
        derivedTables = [def];
        datasets = datasets.map((d) => (d.id === "dt-1" ? summary : d));
        warnings = [
          {
            targetKind: "derivedTable",
            targetId: "dt-1",
            datasetId: "dt-1",
            datasetName: input.name,
            missingColumn: "",
            message: `Derived Table \`${input.name}\` failed to re-materialize: Column StageName not found`,
          },
        ];
        return { definition: def, summary };
      },
      preview_dataset: (payload) => {
        if (payload?.datasetId === "dt-1") {
          return {
            dataset: datasets.find((d) => d.id === "dt-1"),
            offset: 0,
            limit: 100,
            rows: [["1500.00"]],
          };
        }
        return {
          dataset: datasets[0],
          offset: 0,
          limit: 100,
          rows: [["0061", "1500.00"]],
        };
      },
      delete_derived_table: () => {
        derivedTables = [];
        datasets = datasets.filter((d) => d.id !== "dt-1");
        warnings = [];
      },
    });

    render(<App />);

    // Open new Derived Table editor from sidebar
    const newBtn = await screen.findByRole("button", {
      name: "New Derived Table",
    });
    fireEvent.click(newBtn);

    const nameInput = await screen.findByLabelText(
      "Derived Table Name",
      {},
      LAZY_PANEL_TIMEOUT,
    );

    // Validation error renders cleanly in an alert banner
    fireEvent.change(nameInput, { target: { value: "BrokenSQL" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Save & Materialize" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /must be a read-only SELECT or WITH query/i,
    );

    // Valid creation materializes preview and adds to sidebar
    fireEvent.change(nameInput, { target: { value: "Won Summary" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Save & Materialize" }),
    );

    expect(await screen.findByText("1500.00")).toBeInTheDocument();
    expect(screen.getByText("Derived Tables (1)")).toBeInTheDocument();

    // Appears in Data Model view with split badge counts, Derived badge, and Edit SQL button
    fireEvent.click(screen.getByRole("button", { name: /Data Model/i }));
    expect(await screen.findByText("1 Datasets")).toBeInTheDocument();
    expect(screen.getByText("1 Derived Table")).toBeInTheDocument();
    expect(screen.getByText("Derived")).toBeInTheDocument();

    // Clicking Edit SQL opens the Derived Table editor where updates & drift banner render
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Derived Table Won Summary" }),
    );
    const editNameInput = await screen.findByLabelText("Derived Table Name");
    fireEvent.change(editNameInput, { target: { value: "Won Summary v2" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Update & Materialize" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Stale after upstream refresh: Column StageName not found/i,
    );

    // Delete from sidebar removes it cleanly
    fireEvent.click(
      screen.getByRole("button", {
        name: "Delete Derived Table Won Summary v2",
      }),
    );
    expect(await screen.findByText("Derived Tables (0)")).toBeInTheDocument();
  });

  it("authors, validates, edits, binds in a KPI Card (hiding raw aggregation pills), and deletes a Measure", async () => {
    let measures: Array<Record<string, unknown>> = [];
    let reports: Array<Record<string, unknown>> = [
      {
        id: "rep-1",
        name: "Executive",
        pages: [
          {
            id: "page-1",
            name: "Page 1",
            visuals: [
              {
                id: "vis-kpi",
                title: "KPI 1",
                layout: { colSpan: 4, rowSpan: 1 },
                config: {
                  kind: "kpiCard",
                  valueField: null,
                  measureId: null,
                  aggregation: "sum",
                  format: "auto",
                  decimals: null,
                  prefix: null,
                  suffix: null,
                },
              },
            ],
          },
        ],
      },
    ];
    const datasets = [
      {
        id: "ds-opp",
        name: "Opportunities",
        orgConnectionId: "org-1",
        soql: "SELECT Id, Amount, StageName FROM Opportunity",
        maxRows: 150000,
        rowCount: 3,
        columns: [
          { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
          {
            name: "Amount",
            duckdbType: "DECIMAL(18,2)",
            salesforceType: "currency",
          },
          {
            name: "StageName",
            duckdbType: "VARCHAR",
            salesforceType: "picklist",
          },
        ],
      },
    ];

    let warnings: Array<Record<string, unknown>> = [];

    mockIpc({
      get_data_model_snapshot: () => ({
        queries: [],
        derivedTables: [],
        measures,
        datasets,
        relationships: [],
        warnings,
        queryLimitWarning: null,
      }),
      list_reports: () => reports,
      validate_measure: (payload) => {
        const input = payload?.input as { expression: string };
        if (input.expression.includes("BAD")) {
          return {
            valid: false,
            resolvedSql: null,
            error: "invalid Measure: column BAD not found",
          };
        }
        return {
          valid: true,
          resolvedSql: `SUM(t0.${input.expression})`,
          error: null,
        };
      },
      create_measure: (payload) => {
        const input = payload?.input as Record<string, unknown>;
        const created = { id: "m-win-rate", ...input };
        measures = [created];
        return created;
      },
      update_measure: (payload) => {
        const input = payload?.input as Record<string, unknown>;
        const updated = { id: "m-win-rate", ...input };
        measures = [updated];
        return updated;
      },
      delete_measure: () => {
        measures = [];
        warnings = [];
      },
      save_visual: (payload) => {
        const v = payload?.visual as Record<string, unknown>;
        const saved = { id: (v.id as string) ?? "vis-kpi", ...v };
        reports = [
          {
            ...reports[0],
            pages: [{ id: "page-1", name: "Page 1", visuals: [saved] }],
          },
        ];
        return saved;
      },
      query_visual: () => {
        const currentPage = (reports[0].pages as Array<Record<string, unknown>>)[0];
        const currentVis = (currentPage.visuals as Array<Record<string, unknown>>)[0];
        const cfg = currentVis.config as {
          measureId?: string | null;
          format?: string;
        };
        if (!cfg.measureId) {
          return { kind: "incomplete", message: "Bind a Value field or Measure." };
        }
        return {
          kind: "kpiCard",
          valueLabel: "Win Rate",
          value: 62.5,
          recordCount: 3,
          format: cfg.format === "currency" ? "currency" : "percent",
          decimals: 1,
          prefix: null,
          suffix: null,
          appliedFilterCount: 0,
        };
      },
    });

    render(<App />);

    // Open Data Model -> + New Measure modal
    fireEvent.click(await screen.findByRole("button", { name: /Data Model/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: "+ New Measure" }),
    );

    const nameInput = await screen.findByLabelText(
      "Measure Name",
      {},
      LAZY_PANEL_TIMEOUT,
    );
    fireEvent.change(nameInput, { target: { value: "Win Rate" } });

    // Click column quick-insert chip to populate expression
    fireEvent.click(screen.getByRole("button", { name: "Amount" }));
    fireEvent.click(screen.getByRole("button", { name: "Percent" }));

    // Validate live
    fireEvent.click(screen.getByRole("button", { name: "Validate" }));
    expect(
      await screen.findByText(/Valid DuckDB aggregate expression/i),
    ).toBeInTheDocument();

    // Save Measure -> appears on Opportunities card in Diagram view and grouped in List view
    fireEvent.click(screen.getByRole("button", { name: "Save Measure" }));
    expect(await screen.findByText("Measures (1)")).toBeInTheDocument();
    expect(screen.getByText("1 Measure")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(
      screen.getByRole("button", { name: "+ Measure on Opportunities" }),
    ).toBeInTheDocument();

    // Edit existing Measure via Data Model Edit button
    fireEvent.click(
      screen.getByRole("button", { name: "Edit Measure Win Rate" }),
    );
    const editName = await screen.findByLabelText("Measure Name");
    fireEvent.change(editName, { target: { value: "Win Rate %" } });
    fireEvent.click(screen.getByRole("button", { name: "Update Measure" }));
    expect(await screen.findByText("Win Rate %")).toBeInTheDocument();

    // Switch to Reports -> bind Win Rate % Measure to KPI Card
    fireEvent.click(screen.getByRole("button", { name: /Reports \(1\)/i }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Set Measure Win Rate % as Value",
      }),
    );

    // KPI Card renders inherited Percent format (62.5%) and hides raw SUM/CNT/AVG/MIN/MAX aggregation group!
    expect(await screen.findByText("62.5%")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Aggregation" })).toBeNull();
    expect(screen.getByText(/Inherits percent/i)).toBeInTheDocument();

    // Overriding KPI format to Currency works on a Measure-bound KPI Card
    fireEvent.click(screen.getByRole("button", { name: "Currency" }));
    expect(await screen.findByText("$62.5")).toBeInTheDocument();

    // Switching to Table Visual disables Measure quick-bind (Table remains row-level)
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const measureBtnInDataPane = await screen.findByRole("button", {
      name: "Win Rate %",
    });
    expect(measureBtnInDataPane).toBeDisabled();

    // Delete Measure from Data Model List view
    fireEvent.click(screen.getByRole("button", { name: /Data Model/i }));
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete Measure Win Rate %" }),
    );
    expect(await screen.findByText("Measures (0)")).toBeInTheDocument();
  });
});
