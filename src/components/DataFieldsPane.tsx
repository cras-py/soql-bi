import { useState } from "react";
import type { DatasetSummary, FieldRef, Visual } from "../lib/ipc";
import {
  fieldRefMatches,
  isNumericDuckDbType,
  type BarWell,
  type DatasetField,
} from "../lib/visualFields";

interface DataFieldsPaneProps {
  datasets: DatasetSummary[];
  selectedVisual: Visual | null;
  onQuickAssignField: (target: DatasetField) => void;
  onAssignBarWell: (well: BarWell, target: DatasetField) => void;
  onToggleTableColumn: (field: FieldRef) => void;
}

function columnTypeBadge(duckdbType: string): { symbol: string; tone: string } {
  const upper = duckdbType.toUpperCase();
  if (isNumericDuckDbType(upper)) {
    return { symbol: "Σ", tone: "text-sky-400" };
  }
  if (upper === "DATE" || upper === "TIMESTAMPTZ") {
    return { symbol: "◷", tone: "text-violet-400" };
  }
  if (upper === "BOOLEAN") {
    return { symbol: "✓", tone: "text-emerald-400" };
  }
  return { symbol: "Abc", tone: "text-slate-500" };
}

export function DataFieldsPane({
  datasets,
  selectedVisual,
  onQuickAssignField,
  onAssignBarWell,
  onToggleTableColumn,
}: DataFieldsPaneProps) {
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const query = search.trim().toLowerCase();

  const toggleDataset = (id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredDatasets = datasets
    .map((ds) => {
      const matchingCols = query
        ? ds.columns.filter((c) => {
            const qualified = `${ds.name}.${c.name}`.toLowerCase();
            return (
              c.name.toLowerCase().includes(query) ||
              ds.name.toLowerCase().includes(query) ||
              qualified.includes(query)
            );
          })
        : ds.columns;
      return { ds, matchingCols };
    })
    .filter(({ matchingCols }) => !query || matchingCols.length > 0);

  return (
    <aside
      aria-label="Data fields pane"
      className="flex w-60 shrink-0 flex-col border-l border-slate-800 bg-slate-950/70 text-xs"
    >
      <div className="shrink-0 border-b border-slate-800 p-3">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Data ({datasets.length})
        </h3>
        <input
          aria-label="Search Data fields"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search Datasets & fields…"
          className="mt-2 w-full rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
        />
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {datasets.length === 0 ? (
          <p className="p-3 text-center text-[11px] text-slate-500">
            Run a Query in the Queries view to load Datasets into your Data
            Model.
          </p>
        ) : filteredDatasets.length === 0 ? (
          <p className="p-3 text-center text-[11px] text-slate-500">
            No matching fields for &ldquo;{search.trim()}&rdquo;.
          </p>
        ) : (
          <div className="space-y-1.5">
            {filteredDatasets.map(({ ds, matchingCols }) => {
              const isOpen = query ? true : !collapsed[ds.id];

              return (
                <div
                  key={ds.id}
                  className="rounded-lg border border-slate-800/80 bg-slate-900/40"
                >
                  <button
                    type="button"
                    onClick={() => toggleDataset(ds.id)}
                    className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left hover:bg-slate-800/40"
                  >
                    <span className="truncate font-semibold text-slate-200">
                      <span className="mr-1.5 text-[10px] text-slate-500">
                        {isOpen ? "▾" : "▸"}
                      </span>
                      {ds.name}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-500">
                      {matchingCols.length}
                    </span>
                  </button>

                  {isOpen && (
                    <ul className="space-y-0.5 border-t border-slate-800/60 px-1.5 py-1.5">
                      {matchingCols.map((col) => {
                        const ref: FieldRef = {
                          datasetId: ds.id,
                          column: col.name,
                        };
                        const target: DatasetField = { field: ref, column: col };
                        const badge = columnTypeBadge(col.duckdbType);
                        const barConfig =
                          selectedVisual?.config.kind === "barChart"
                            ? selectedVisual.config
                            : null;
                        const tableConfig =
                          selectedVisual?.config.kind === "table"
                            ? selectedVisual.config
                            : null;

                        const isDim =
                          barConfig !== null &&
                          fieldRefMatches(barConfig.dimension, ref);
                        const isVal =
                          barConfig !== null &&
                          fieldRefMatches(barConfig.valueField, ref);
                        const isInTable =
                          tableConfig !== null &&
                          tableConfig.columns.some((c) =>
                            fieldRefMatches(c, ref),
                          );

                        return (
                          <li
                            key={col.name}
                            className={`group flex items-center justify-between gap-1 rounded px-1.5 py-1 text-[11px] transition ${
                              isDim || isVal || isInTable
                                ? "bg-sky-500/10 text-sky-100"
                                : "text-slate-300 hover:bg-slate-800/60"
                            }`}
                          >
                            <button
                              type="button"
                              title={`${ds.name}.${col.name} (${col.duckdbType})`}
                              onClick={() => {
                                if (tableConfig) {
                                  onToggleTableColumn(ref);
                                } else {
                                  onQuickAssignField(target);
                                }
                              }}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              {tableConfig && (
                                <span
                                  aria-hidden="true"
                                  className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] ${
                                    isInTable
                                      ? "border-sky-500 bg-sky-600 text-white"
                                      : "border-slate-600 bg-slate-950"
                                  }`}
                                >
                                  {isInTable ? "✓" : ""}
                                </span>
                              )}
                              <span
                                className={`w-5 shrink-0 text-center font-mono text-[10px] ${badge.tone}`}
                              >
                                {badge.symbol}
                              </span>
                              <span className="truncate font-mono">
                                {col.name}
                              </span>
                            </button>

                            {barConfig && (
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  title={`Bind ${ds.name}.${col.name} to X-Axis (Dimension)`}
                                  aria-label={`Set ${ds.name}.${col.name} as X-Axis`}
                                  onClick={() =>
                                    onAssignBarWell("dimension", target)
                                  }
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                                    isDim
                                      ? "bg-sky-600 text-white"
                                      : "bg-slate-800/80 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                                  }`}
                                >
                                  X
                                </button>
                                <button
                                  type="button"
                                  title={`Bind ${ds.name}.${col.name} to Y-Axis (Value)`}
                                  aria-label={`Set ${ds.name}.${col.name} as Y-Axis`}
                                  onClick={() =>
                                    onAssignBarWell("valueField", target)
                                  }
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition ${
                                    isVal
                                      ? "bg-emerald-600 text-white"
                                      : "bg-slate-800/80 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                                  }`}
                                >
                                  Y
                                </button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
