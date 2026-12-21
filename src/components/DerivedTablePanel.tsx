import { DuckDbSqlEditor } from "./DuckDbSqlEditor";
import { quoteSqlIdentIfNeeded } from "../lib/duckdbSqlCompletion";
import type { DatasetSummary } from "../lib/ipc";

interface DerivedTablePanelProps {
  activeDerivedTableId: string | null;
  name: string;
  sql: string;
  datasets: DatasetSummary[];
  activeSummary: DatasetSummary | null;
  lastDriftError: string | null;
  saving: boolean;
  error: string | null;
  onChangeName: (value: string) => void;
  onChangeSql: (value: string) => void;
  onSaveAndRun: () => void;
}

export function DerivedTablePanel({
  activeDerivedTableId,
  name,
  sql,
  datasets,
  activeSummary,
  lastDriftError,
  saving,
  error,
  onChangeName,
  onChangeSql,
  onSaveAndRun,
}: DerivedTablePanelProps) {
  const canRun = !saving && name.trim().length > 0 && sql.trim().length > 0;
  const availableTables = datasets.filter(
    (d) => d.id !== activeDerivedTableId && d.columns.length > 0,
  );

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="flex min-w-56 flex-1 flex-col gap-1">
          <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Derived Table Name
          </span>
          <input
            aria-label="Derived Table Name"
            type="text"
            value={name}
            onChange={(e) => onChangeName(e.target.value)}
            placeholder="e.g. Won Deals"
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-violet-500 focus:outline-none"
          />
        </label>

        <div className="flex items-center gap-2">
          {activeSummary && (
            <span className="rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
              {activeSummary.columns.length} cols ·{" "}
              {activeSummary.rowCount.toLocaleString()} rows
            </span>
          )}
          <button
            type="button"
            disabled={!canRun}
            onClick={onSaveAndRun}
            className="rounded-md bg-violet-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving
              ? "Materializing…"
              : activeDerivedTableId
                ? "Update & Materialize"
                : "Save & Materialize"}
          </button>
        </div>
      </div>

      <DuckDbSqlEditor
        value={sql}
        datasets={availableTables}
        onChange={onChangeSql}
        onRunShortcut={onSaveAndRun}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <span>
          Read-only DuckDB SQL (<code className="font-mono">SELECT</code> /{" "}
          <code className="font-mono">WITH</code>) over local Datasets &amp;
          Derived Tables · Press{" "}
          <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-200">
            F5
          </kbd>{" "}
          or{" "}
          <kbd className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[10px] text-slate-200">
            Ctrl/⌘+Enter
          </kbd>{" "}
          to materialize
        </span>
        {availableTables.length > 0 && (
          <span className="truncate font-mono text-[10px] text-slate-500">
            Available:{" "}
            {availableTables
              .slice(0, 5)
              .map((d) => quoteSqlIdentIfNeeded(d.name))
              .join(", ")}
            {availableTables.length > 5
              ? ` (+${availableTables.length - 5} more)`
              : ""}
          </span>
        )}
      </div>

      {lastDriftError && (
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          Stale after upstream refresh: {lastDriftError}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}
    </section>
  );
}
