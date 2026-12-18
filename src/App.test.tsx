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

describe("App shell and SOQL query workflow", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    listenMock.mockResolvedValue(() => {});
  });

  it("displays the embedded DuckDB engine version returned over Tauri IPC", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_engine_health") return { duckdbVersion: "v1.2.1" };
      if (cmd === "list_org_connections") return [];
      if (cmd === "list_datasets") return [];
      throw new Error(`unexpected command: ${cmd}`);
    });

    render(<App />);

    expect(await screen.findByText(/v1\.2\.1/)).toBeInTheDocument();
    expect(screen.getByText(/ready/i)).toBeInTheDocument();
    expect(invokeMock).toHaveBeenCalledWith("get_engine_health");
  });

  it("displays an error message when the analytical engine health check fails", async () => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "get_engine_health") throw new Error("engine offline");
      if (cmd === "list_org_connections") return [];
      if (cmd === "list_datasets") return [];
      return null;
    });

    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /engine offline/i,
    );
  });

  it("discovers an sf CLI org, imports it, runs a SOQL query, and previews the DuckDB dataset", async () => {
    const discoveredOrg = {
      alias: "my-dev",
      username: "analyst@example.com",
      orgId: "00D000000000001AAA",
      instanceUrl: "https://acme-dev.my.salesforce.com",
      apiVersion: "68.0",
      isSandbox: false,
      connectedStatus: "Connected",
    };

    const importedConn = {
      id: "conn-1",
      name: "my-dev",
      orgId: discoveredOrg.orgId,
      instanceUrl: discoveredOrg.instanceUrl,
      username: discoveredOrg.username,
      apiVersion: discoveredOrg.apiVersion,
      isSandbox: false,
    };

    const datasetSummary = {
      id: "ds-1",
      name: "Opportunities",
      orgConnectionId: "conn-1",
      soql: "SELECT Id, Name, Amount, Account.Name FROM Opportunity",
      rowCount: 2,
      columns: [
        { name: "Id", duckdbType: "VARCHAR", salesforceType: "id" },
        { name: "Amount", duckdbType: "DECIMAL(18,2)", salesforceType: "currency" },
        { name: "Account.Name", duckdbType: "VARCHAR", salesforceType: "string" },
      ],
    };

    invokeMock.mockImplementation(async (cmd) => {
      switch (cmd) {
        case "get_engine_health":
          return { duckdbVersion: "v1.2.1" };
        case "list_org_connections":
          return [];
        case "list_datasets":
          return [];
        case "discover_sf_orgs":
          return [discoveredOrg];
        case "import_org_connection":
          return importedConn;
        case "execute_query":
          return datasetSummary;
        case "preview_dataset":
          return {
            dataset: datasetSummary,
            offset: 0,
            limit: 100,
            rows: [
              ["0061", "12500.50", "Acme Corp"],
              ["0062", "4000.00", "Globex"],
            ],
          };
        default:
          throw new Error(`unexpected command: ${cmd}`);
      }
    });

    render(<App />);

    const discoverBtn = await screen.findByRole("button", {
      name: /discover sf orgs/i,
    });
    fireEvent.click(discoverBtn);

    const importBtn = await screen.findByRole("button", { name: /^import$/i });
    fireEvent.click(importBtn);

    expect(await screen.findByText("analyst@example.com")).toBeInTheDocument();

    const datasetInput = screen.getByLabelText(/dataset name/i);
    fireEvent.change(datasetInput, { target: { value: "Opportunities" } });

    const runBtn = screen.getByRole("button", { name: /run query/i });
    fireEvent.click(runBtn);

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

    invokeMock.mockImplementation(async (cmd) => {
      switch (cmd) {
        case "get_engine_health":
          return { duckdbVersion: "v1.2.1" };
        case "list_org_connections":
          return [
            {
              id: "conn-1",
              name: "my-dev",
              orgId: "00D1",
              instanceUrl: "https://acme.my.salesforce.com",
              username: "analyst@example.com",
              apiVersion: "68.0",
              isSandbox: false,
            },
          ];
        case "list_datasets":
          return [];
        case "execute_query":
          return pendingQuery;
        case "cancel_query":
          rejectQuery(new Error("query cancelled"));
          return true;
        default:
          throw new Error(`unexpected command: ${cmd}`);
      }
    });

    render(<App />);

    const runBtn = await screen.findByRole("button", { name: /run query/i });
    fireEvent.click(runBtn);

    const cancelBtn = await screen.findByRole("button", { name: /cancel/i });
    fireEvent.click(cancelBtn);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /query cancelled/i,
    );
    expect(invokeMock).toHaveBeenCalledWith(
      "cancel_query",
      expect.objectContaining({ runId: expect.any(String) }),
    );
  });
});
