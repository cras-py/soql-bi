import { SoqlEditor } from "./SoqlEditor";
import type { OrgConnection, QueryProgress } from "../lib/ipc";

interface QueryPanelProps {
  orgConnections: OrgConnection[];
  selectedOrgId: string;
  datasetName: string;
  soql: string;
  maxRowsInput: string;
  running: boolean;
  progress: QueryProgress | null;
  error: string | null;
  onSelectOrg: (id: string) => void;
  onChangeDatasetName: (name: string) => void;
  onChangeSoql: (soql: string) => void;
  onChangeMaxRows: (val: string) => void;
  onRun: () => void;
  onCancel: () => void;
}

export function QueryPanel({
  orgConnections,
  selectedOrgId,
  datasetName,
  soql,
  maxRowsInput,
  running,
  progress,
  error,
  onSelectOrg,
  onChangeDatasetName,
  onChangeSoql,
  onChangeMaxRows,
  onRun,
  onCancel,
}: QueryPanelProps) {
  return (
    <section className="flex shrink-0 flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-44 flex-col gap-1 text-xs">
          <span className="text-slate-400">Org Connection</span>
          <select
            aria-label="Org Connection"
            value={selectedOrgId}
            onChange={(e) => onSelectOrg(e.target.value)}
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
            onChange={(e) => onChangeDatasetName(e.target.value)}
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
            onChange={(e) => onChangeMaxRows(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
          />
        </label>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onRun}
            disabled={!selectedOrgId || running}
            className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {running ? "Running…" : "Run Query"}
          </button>
          {running && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-rose-500/60 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      <SoqlEditor value={soql} onChange={onChangeSoql} onRunShortcut={onRun} />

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

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
    </section>
  );
}
