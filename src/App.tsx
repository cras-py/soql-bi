import { useCallback, useEffect, useRef, useState } from "react";
import { DatasetPreviewTable } from "./components/DatasetPreviewTable";
import { SoqlEditor } from "./components/SoqlEditor";
import {
  cancelQuery,
  DEFAULT_MAX_ROWS,
  discoverSfOrgs,
  executeQuery,
  getEngineHealth,
  importOrgConnection,
  listDatasets,
  listOrgConnections,
  onQueryProgress,
  previewDataset,
  type DatasetPreview,
  type DatasetSummary,
  type DiscoveredSfOrg,
  type EngineHealth,
  type OrgConnection,
  type QueryProgress,
} from "./lib/ipc";

type HealthState =
  | { status: "loading" }
  | { status: "ready"; health: EngineHealth }
  | { status: "error"; message: string };

const PREVIEW_PAGE_SIZE = 100;
const DEFAULT_SOQL = "SELECT Id, Name FROM Account LIMIT 50";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({
    status: "loading",
  });

  // Org Connections state
  const [orgConnections, setOrgConnections] = useState<OrgConnection[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [discoveredOrgs, setDiscoveredOrgs] = useState<DiscoveredSfOrg[]>([]);
  const [discoveringOrgs, setDiscoveringOrgs] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);

  // Query authoring & execution state
  const [datasetName, setDatasetName] = useState("Accounts");
  const [soql, setSoql] = useState(DEFAULT_SOQL);
  const [maxRowsInput, setMaxRowsInput] = useState(String(DEFAULT_MAX_ROWS));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<QueryProgress | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  // Datasets & preview state
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(
    null,
  );
  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const loadPreview = useCallback(async (datasetId: string, offset: number) => {
    setLoadingPreview(true);
    try {
      const result = await previewDataset(datasetId, offset, PREVIEW_PAGE_SIZE);
      setPreview(result);
    } catch (err) {
      setQueryError(errorMessage(err));
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    getEngineHealth()
      .then((health) => {
        if (active) {
          setHealthState({ status: "ready", health });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setHealthState({ status: "error", message: errorMessage(error) });
        }
      });

    listOrgConnections()
      .then((conns) => {
        if (!active) return;
        setOrgConnections(conns);
        if (conns.length > 0) {
          setSelectedOrgId((prev) => prev || conns[0].id);
        }
      })
      .catch(() => {});

    listDatasets()
      .then((list) => {
        if (active) {
          setDatasets(list);
        }
      })
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    onQueryProgress((p) => {
      if (active) {
        setProgress(p);
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleDiscoverOrgs = async () => {
    setDiscoveringOrgs(true);
    setOrgError(null);
    try {
      const found = await discoverSfOrgs();
      setDiscoveredOrgs(found);
      if (found.length === 0) {
        setOrgError(
          "No authenticated Salesforce CLI orgs found. Run `sf org login web` first.",
        );
      }
    } catch (err) {
      setOrgError(errorMessage(err));
    } finally {
      setDiscoveringOrgs(false);
    }
  };

  const handleImportOrg = async (org: DiscoveredSfOrg) => {
    setOrgError(null);
    try {
      const imported = await importOrgConnection(org);
      setOrgConnections((prev) => {
        const exists = prev.some((c) => c.id === imported.id);
        const next = exists
          ? prev.map((c) => (c.id === imported.id ? imported : c))
          : [...prev, imported];
        return next.sort((a, b) => a.name.localeCompare(b.name));
      });
      setSelectedOrgId(imported.id);
    } catch (err) {
      setOrgError(errorMessage(err));
    }
  };

  const handleRunQuery = async () => {
    if (!selectedOrgId || running) return;

    const parsedCap = Number.parseInt(maxRowsInput, 10);
    const maxRows =
      Number.isFinite(parsedCap) && parsedCap > 0
        ? parsedCap
        : DEFAULT_MAX_ROWS;

    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRunIdRef.current = runId;
    setRunning(true);
    setQueryError(null);
    setProgress(null);

    try {
      const summary = await executeQuery(runId, {
        orgConnectionId: selectedOrgId,
        datasetName,
        soql,
        maxRows,
      });

      setDatasets((prev) => {
        const exists = prev.some((d) => d.id === summary.id);
        return exists
          ? prev.map((d) => (d.id === summary.id ? summary : d))
          : [...prev, summary];
      });
      setSelectedDatasetId(summary.id);
      await loadPreview(summary.id, 0);
    } catch (err) {
      setQueryError(errorMessage(err));
    } finally {
      activeRunIdRef.current = null;
      setRunning(false);
    }
  };

  const handleCancelQuery = async () => {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    try {
      await cancelQuery(runId);
    } catch (err) {
      setQueryError(errorMessage(err));
    }
  };

  const handleSelectDataset = async (ds: DatasetSummary) => {
    setSelectedDatasetId(ds.id);
    setDatasetName(ds.name);
    setSoql(ds.soql);
    setSelectedOrgId(ds.orgConnectionId);
    setQueryError(null);
    await loadPreview(ds.id, 0);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <header className="flex shrink-0 items-center justify-between border-b border-slate-800 px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 font-semibold text-sky-400">
            SB
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight">soql-bi</h1>
            <p className="text-xs text-slate-400">
              Untitled Workbook · Local SOQL Data Model
            </p>
          </div>
        </div>

        <div className="text-xs">
          {healthState.status === "loading" && (
            <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-slate-300">
              Starting analytical engine…
            </span>
          )}
          {healthState.status === "ready" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              DuckDB {healthState.health.duckdbVersion} · Ready
            </span>
          )}
          {healthState.status === "error" && (
            <span
              role="alert"
              className="inline-flex items-center gap-2 rounded-full border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-rose-300"
            >
              Engine error: {healthState.message}
            </span>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Left Workbook Sidebar */}
        <aside className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900/40 p-4">
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Org Connections
              </h2>
              <button
                type="button"
                onClick={handleDiscoverOrgs}
                disabled={discoveringOrgs}
                className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {discoveringOrgs ? "Scanning…" : "Discover sf Orgs"}
              </button>
            </div>

            {orgError && (
              <div
                role="alert"
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200"
              >
                {orgError}
              </div>
            )}

            {orgConnections.length === 0 ? (
              <p className="text-xs text-slate-400">
                No Org Connections imported yet. Click{" "}
                <span className="text-slate-200">Discover sf Orgs</span> to
                import a local Salesforce CLI org.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {orgConnections.map((conn) => {
                  const isSelected = conn.id === selectedOrgId;
                  return (
                    <li key={conn.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedOrgId(conn.id)}
                        className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                          isSelected
                            ? "border-sky-500/60 bg-sky-500/10"
                            : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-medium text-slate-100">
                            {conn.name}
                          </span>
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                            v{conn.apiVersion}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px] text-slate-400">
                          {conn.username}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {discoveredOrgs.length > 0 && (
              <div className="space-y-2 border-t border-slate-800 pt-3">
                <p className="text-[11px] font-medium text-slate-400">
                  Local Salesforce CLI Orgs
                </p>
                <ul className="space-y-1.5">
                  {discoveredOrgs.map((org) => {
                    const alreadyImported = orgConnections.some(
                      (c) =>
                        c.orgId === org.orgId && c.username === org.username,
                    );
                    return (
                      <li
                        key={`${org.orgId}-${org.username}`}
                        className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-slate-100">
                              {org.alias ?? org.username}
                            </p>
                            <p className="truncate text-[11px] text-slate-400">
                              {org.username}
                            </p>
                            <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                              {org.orgId} · v{org.apiVersion}
                              {org.isSandbox ? " · Sandbox" : ""}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleImportOrg(org)}
                            className="shrink-0 rounded border border-sky-500/50 bg-sky-500/15 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25"
                          >
                            {alreadyImported ? "Re-import" : "Import"}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>

          <section className="space-y-2 border-t border-slate-800 pt-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Datasets ({datasets.length})
            </h2>
            {datasets.length === 0 ? (
              <p className="text-xs text-slate-500">
                Run a SOQL Query to populate your first local Dataset.
              </p>
            ) : (
              <ul className="space-y-1">
                {datasets.map((ds) => {
                  const active = ds.id === selectedDatasetId;
                  return (
                    <li key={ds.id}>
                      <button
                        type="button"
                        onClick={() => handleSelectDataset(ds)}
                        className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs ${
                          active
                            ? "border-sky-500/60 bg-sky-500/10 text-slate-100"
                            : "border-slate-800 bg-slate-900/50 text-slate-300 hover:border-slate-700"
                        }`}
                      >
                        <span className="truncate font-medium">{ds.name}</span>
                        <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-400">
                          {ds.rowCount.toLocaleString()}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </aside>

        {/* Right Query & Dataset Preview Workspace */}
        <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-hidden p-5">
          <section className="flex shrink-0 flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex min-w-44 flex-col gap-1 text-xs">
                <span className="text-slate-400">Org Connection</span>
                <select
                  aria-label="Org Connection"
                  value={selectedOrgId}
                  onChange={(e) => setSelectedOrgId(e.target.value)}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                >
                  {orgConnections.length === 0 ? (
                    <option value="">Import an Org Connection…</option>
                  ) : (
                    orgConnections.map((conn) => (
                      <option key={conn.id} value={conn.id}>
                        {conn.name} ({conn.username})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="flex min-w-44 flex-1 flex-col gap-1 text-xs">
                <span className="text-slate-400">Dataset Name</span>
                <input
                  aria-label="Dataset Name"
                  type="text"
                  value={datasetName}
                  onChange={(e) => setDatasetName(e.target.value)}
                  placeholder="e.g. Open Opportunities"
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                />
              </label>

              <label className="flex w-32 flex-col gap-1 text-xs">
                <span className="text-slate-400">Row Cap</span>
                <input
                  aria-label="Row Cap"
                  type="number"
                  min={1}
                  value={maxRowsInput}
                  onChange={(e) => setMaxRowsInput(e.target.value)}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                />
              </label>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRunQuery}
                  disabled={!selectedOrgId || running}
                  className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {running ? "Running…" : "Run Query"}
                </button>
                {running && (
                  <button
                    type="button"
                    onClick={handleCancelQuery}
                    className="rounded-md border border-rose-500/60 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>

            <SoqlEditor
              value={soql}
              onChange={setSoql}
              onRunShortcut={handleRunQuery}
            />

            {running && (
              <div className="flex items-center justify-between rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-200">
                <span>
                  {progress
                    ? `Fetching ${progress.datasetName} — page ${progress.page}, ${progress.rowsFetched.toLocaleString()}${
                        progress.totalSize !== null
                          ? ` / ${progress.totalSize.toLocaleString()}`
                          : ""
                      } rows`
                    : "Authenticating with Salesforce CLI and running query…"}
                </span>
                <span className="font-mono text-[11px] text-sky-300">
                  Cmd/Ctrl+Enter
                </span>
              </div>
            )}

            {queryError && (
              <div
                role="alert"
                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {queryError}
              </div>
            )}
          </section>

          {preview ? (
            <DatasetPreviewTable
              preview={preview}
              loading={loadingPreview}
              onPageChange={(nextOffset) =>
                loadPreview(preview.dataset.id, nextOffset)
              }
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/20 p-8 text-center">
              <p className="text-sm font-medium text-slate-300">
                No Dataset loaded yet
              </p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                Import a local Salesforce CLI org on the left, enter a read-only
                SOQL Query above, and click Run Query to materialize a typed
                DuckDB Dataset.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
