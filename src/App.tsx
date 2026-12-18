import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DatasetPreviewTable } from "./components/DatasetPreviewTable";
import { OrgConnectionsPanel } from "./components/OrgConnectionsPanel";
import { QueryPanel } from "./components/QueryPanel";
import { OrgSchemaCache } from "./lib/orgSchemaCache";
import { extractPrimarySObject } from "./lib/soqlCompletion";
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

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((existing) => existing.id === item.id)
    ? list.map((existing) => (existing.id === item.id ? item : existing))
    : [...list, item];
}

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({
    status: "loading",
  });

  const [orgConnections, setOrgConnections] = useState<OrgConnection[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [discoveredOrgs, setDiscoveredOrgs] = useState<DiscoveredSfOrg[]>([]);
  const [discoveringOrgs, setDiscoveringOrgs] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);

  const [datasetName, setDatasetName] = useState("Accounts");
  const [soql, setSoql] = useState(DEFAULT_SOQL);
  const [maxRowsInput, setMaxRowsInput] = useState(String(DEFAULT_MAX_ROWS));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<QueryProgress | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(
    null,
  );
  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const schemaCacheRef = useRef<OrgSchemaCache | null>(null);
  if (!schemaCacheRef.current) {
    schemaCacheRef.current = new OrgSchemaCache();
  }
  const schemaProvider = useMemo(
    () => schemaCacheRef.current!.providerFor(selectedOrgId),
    [selectedOrgId],
  );

  useEffect(() => {
    if (!schemaProvider) return;
    void schemaProvider.getSObjects();
    const primary = extractPrimarySObject(soql);
    if (primary) {
      void schemaProvider.getSObjectSchema(primary);
    }
    // Prefetch org SObjects and initial FROM target when Org Connection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaProvider]);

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
        if (active) setHealthState({ status: "ready", health });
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
        if (active) setDatasets(list);
      })
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    onQueryProgress((p) => {
      if (active) setProgress(p);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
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

  const handleImportOrg = async (org: DiscoveredSfOrg, customName?: string) => {
    setOrgError(null);
    try {
      const imported = await importOrgConnection(org, customName);
      setOrgConnections((prev) =>
        upsertById(prev, imported).sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSelectedOrgId(imported.id);
    } catch (err) {
      setOrgError(errorMessage(err));
    }
  };

  const handleRunQuery = useCallback(async () => {
    if (!selectedOrgId || running || activeRunIdRef.current) return;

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

      setDatasets((prev) => upsertById(prev, summary));
      setSelectedDatasetId(summary.id);
      await loadPreview(summary.id, 0);
    } catch (err) {
      setQueryError(errorMessage(err));
    } finally {
      activeRunIdRef.current = null;
      setRunning(false);
    }
  }, [selectedOrgId, running, maxRowsInput, datasetName, soql, loadPreview]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "F5") {
        event.preventDefault();
        void handleRunQuery();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleRunQuery]);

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
    setMaxRowsInput(String(ds.maxRows));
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
        <aside className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900/40 p-4">
          <OrgConnectionsPanel
            orgConnections={orgConnections}
            selectedOrgId={selectedOrgId}
            discoveredOrgs={discoveredOrgs}
            discovering={discoveringOrgs}
            error={orgError}
            onSelectOrg={setSelectedOrgId}
            onDiscover={handleDiscoverOrgs}
            onImport={handleImportOrg}
          />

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

        <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-hidden p-5">
          <QueryPanel
            orgConnections={orgConnections}
            selectedOrgId={selectedOrgId}
            schemaProvider={schemaProvider}
            datasetName={datasetName}
            soql={soql}
            maxRowsInput={maxRowsInput}
            running={running}
            progress={progress}
            error={queryError}
            onSelectOrg={setSelectedOrgId}
            onChangeDatasetName={setDatasetName}
            onChangeSoql={setSoql}
            onChangeMaxRows={setMaxRowsInput}
            onRun={handleRunQuery}
            onCancel={handleCancelQuery}
          />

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
