import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const DEFAULT_MAX_ROWS = 150_000;

export interface EngineHealth {
  duckdbVersion: string;
}

export interface DiscoveredSfOrg {
  alias: string | null;
  username: string;
  orgId: string;
  instanceUrl: string;
  apiVersion: string;
  isSandbox: boolean;
  connectedStatus: string | null;
}

export interface OrgConnection {
  id: string;
  name: string;
  orgId: string;
  instanceUrl: string;
  username: string;
  apiVersion: string;
  isSandbox: boolean;
}

export interface QueryRequest {
  orgConnectionId: string;
  datasetName: string;
  soql: string;
  maxRows: number | null;
}

export interface QueryProgress {
  datasetName: string;
  rowsFetched: number;
  totalSize: number | null;
  page: number;
  done: boolean;
}

export interface DatasetColumn {
  name: string;
  duckdbType: string;
  salesforceType: string | null;
}

export interface DatasetSummary {
  id: string;
  name: string;
  orgConnectionId: string;
  soql: string;
  maxRows: number;
  rowCount: number;
  columns: DatasetColumn[];
}

export interface DatasetPreview {
  dataset: DatasetSummary;
  offset: number;
  limit: number;
  rows: unknown[][];
}

export async function getEngineHealth(): Promise<EngineHealth> {
  return invoke<EngineHealth>("get_engine_health");
}

export async function discoverSfOrgs(): Promise<DiscoveredSfOrg[]> {
  return invoke<DiscoveredSfOrg[]>("discover_sf_orgs");
}

export async function importOrgConnection(
  org: DiscoveredSfOrg,
  name?: string,
): Promise<OrgConnection> {
  return invoke<OrgConnection>("import_org_connection", {
    org,
    name: name ?? null,
  });
}

export async function listOrgConnections(): Promise<OrgConnection[]> {
  return invoke<OrgConnection[]>("list_org_connections");
}

export async function executeQuery(
  runId: string,
  request: QueryRequest,
): Promise<DatasetSummary> {
  return invoke<DatasetSummary>("execute_query", { runId, request });
}

export async function cancelQuery(runId: string): Promise<boolean> {
  return invoke<boolean>("cancel_query", { runId });
}

export async function listDatasets(): Promise<DatasetSummary[]> {
  return invoke<DatasetSummary[]>("list_datasets");
}

export async function previewDataset(
  datasetId: string,
  offset: number,
  limit: number,
): Promise<DatasetPreview> {
  return invoke<DatasetPreview>("preview_dataset", {
    datasetId,
    offset,
    limit,
  });
}

export async function onQueryProgress(
  handler: (progress: QueryProgress) => void,
): Promise<UnlistenFn> {
  return listen<QueryProgress>("query-progress", (event) => {
    handler(event.payload);
  });
}
