import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { App } from "./App";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(),
}));

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);

type IpcHandler = (args?: Record<string, unknown>) => unknown | Promise<unknown>;

function mockIpc(overrides: Record<string, IpcHandler> = {}) {
  const defaults: Record<string, IpcHandler> = {
    get_engine_health: () => ({ duckdbVersion: "v1.2.1" }),
    list_org_connections: () => [],
    list_datasets: () => [],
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

describe("App shell and SOQL query workflow", () => {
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
        { name: "Account.Name", duckdbType: "VARCHAR", salesforceType: "string" },
      ],
    };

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
      execute_query: () => datasetSummary,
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

    const nameInput = await screen.findByLabelText(/connection name for my-dev/i);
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
});
