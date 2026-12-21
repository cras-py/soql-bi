import type { DatasetSummary, DerivedTableDefinition } from "../lib/ipc";

interface DerivedTablesSidebarSectionProps {
  derivedTables: DerivedTableDefinition[];
  datasets: DatasetSummary[];
  selectedDerivedTableId: string | null;
  busy: boolean;
  onNewDerivedTable: () => void;
  onSelectDerivedTable: (dt: DerivedTableDefinition) => void;
  onRefreshDerivedTable: (derivedTableId: string) => void;
  onDeleteDerivedTable: (derivedTableId: string) => void;
}

export function DerivedTablesSidebarSection({
  derivedTables,
  datasets,
  selectedDerivedTableId,
  busy,
  onNewDerivedTable,
  onSelectDerivedTable,
  onRefreshDerivedTable,
  onDeleteDerivedTable,
}: DerivedTablesSidebarSectionProps) {
  const datasetById = new Map(datasets.map((d) => [d.id, d]));

  return (
    <section className="space-y-2.5 border-t border-slate-800 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Derived Tables ({derivedTables.length})
        </h2>
        <button
          type="button"
          aria-label="New Derived Table"
          onClick={onNewDerivedTable}
          disabled={busy}
          className="rounded border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-200 hover:bg-violet-500/20 disabled:opacity-40"
        >
          + New
        </button>
      </div>

      {derivedTables.length === 0 ? (
        <p className="text-xs text-slate-500">
          Author a local DuckDB SQL Derived Table over your loaded Datasets.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {derivedTables.map((dt) => {
            const ds = datasetById.get(dt.id);
            const active = dt.id === selectedDerivedTableId;
            const hasError = Boolean(dt.lastError);

            return (
              <li
                key={dt.id}
                className={`rounded-lg border transition ${
                  active
                    ? "border-violet-500/60 bg-violet-500/10"
                    : hasError
                      ? "border-amber-500/40 bg-amber-500/5 hover:border-amber-500/60"
                      : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                  <button
                    type="button"
                    onClick={() => onSelectDerivedTable(dt)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-slate-100">
                        {dt.name}
                      </span>
                      {hasError && (
                        <span
                          title={dt.lastError ?? "Derived Table error"}
                          className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                        />
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {hasError
                        ? `Stale · ${ds ? `${ds.rowCount.toLocaleString()} rows` : "error"}`
                        : ds
                          ? `${ds.rowCount.toLocaleString()} rows`
                          : "Not materialized"}
                    </p>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title={`Refresh ${dt.name}`}
                      aria-label={`Refresh Derived Table ${dt.name}`}
                      disabled={busy}
                      onClick={() => onRefreshDerivedTable(dt.id)}
                      className="rounded px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-emerald-300 disabled:opacity-40"
                    >
                      ↻
                    </button>
                    <button
                      type="button"
                      title={`Delete ${dt.name}`}
                      aria-label={`Delete Derived Table ${dt.name}`}
                      disabled={busy}
                      onClick={() => onDeleteDerivedTable(dt.id)}
                      className="rounded px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-40"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
