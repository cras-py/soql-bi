import type {
  DatasetSummary,
  QueryDefinition,
  SchemaDriftWarning,
} from "../lib/ipc";

interface QueriesSidebarSectionProps {
  queries: QueryDefinition[];
  datasets: DatasetSummary[];
  selectedQueryId: string | null;
  warnings: SchemaDriftWarning[];
  queryLimitWarning: string | null;
  busy: boolean;
  onNewQuery: () => void;
  onSelectQuery: (query: QueryDefinition) => void;
  onRefreshQuery: (queryId: string) => void;
  onRefreshAll: () => void;
  onDeleteQuery: (queryId: string) => void;
}

export function QueriesSidebarSection({
  queries,
  datasets,
  selectedQueryId,
  warnings,
  queryLimitWarning,
  busy,
  onNewQuery,
  onSelectQuery,
  onRefreshQuery,
  onRefreshAll,
  onDeleteQuery,
}: QueriesSidebarSectionProps) {
  const datasetById = new Map(datasets.map((d) => [d.id, d]));
  const warnedDatasetIds = new Set(warnings.map((w) => w.datasetId));

  return (
    <section className="space-y-2.5 border-t border-slate-800 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Queries ({queries.length})
        </h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onNewQuery}
            disabled={busy}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            + New
          </button>
          <button
            type="button"
            onClick={onRefreshAll}
            disabled={busy || queries.length === 0}
            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Refresh All
          </button>
        </div>
      </div>

      {queryLimitWarning && (
        <div
          role="status"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200"
        >
          {queryLimitWarning}
        </div>
      )}

      {queries.length === 0 ? (
        <p className="text-xs text-slate-500">
          Run or save a SOQL Query to populate your first local Dataset.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {queries.map((query) => {
            const ds = datasetById.get(query.id);
            const active = query.id === selectedQueryId;
            const hasWarning = warnedDatasetIds.has(query.id);

            return (
              <li
                key={query.id}
                className={`rounded-lg border transition ${
                  active
                    ? "border-sky-500/60 bg-sky-500/10"
                    : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                  <button
                    type="button"
                    onClick={() => onSelectQuery(query)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-slate-100">
                        {query.name}
                      </span>
                      {hasWarning && (
                        <span
                          title="Schema drift detected on a Relationship or Visual using this Dataset"
                          className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                        />
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                      {ds ? `${ds.rowCount.toLocaleString()} rows` : "Not loaded"}
                    </p>
                  </button>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title={`Refresh ${query.name}`}
                      aria-label={`Refresh ${query.name}`}
                      disabled={busy}
                      onClick={() => onRefreshQuery(query.id)}
                      className="rounded px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-emerald-300 disabled:opacity-40"
                    >
                      ↻
                    </button>
                    <button
                      type="button"
                      title={`Delete ${query.name}`}
                      aria-label={`Delete ${query.name}`}
                      disabled={busy}
                      onClick={() => onDeleteQuery(query.id)}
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
