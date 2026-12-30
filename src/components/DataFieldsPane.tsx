import { useState } from "react";
import type {
  DatasetSummary,
  FieldRef,
  Measure,
  Visual,
  VisualConfig,
} from "../lib/ipc";
import {
  fieldRefMatches,
  isCartesianConfig,
  isDateDuckDbType,
  isDistributionConfig,
  isNumericDuckDbType,
  type ActiveWell,
  type DatasetField,
} from "../lib/visualFields";

interface DataFieldsPaneProps {
  datasets: DatasetSummary[];
  measures?: Measure[];
  selectedVisual: Visual | null;
  onQuickAssignField: (target: DatasetField) => void;
  onAssignWell: (well: ActiveWell, target: DatasetField) => void;
  onQuickAssignMeasure?: (measure: Measure) => void;
  onAssignMeasureWell?: (well: ActiveWell, measure: Measure) => void;
  onToggleTableColumn: (field: FieldRef) => void;
  onNewMeasure?: (datasetId?: string) => void;
  onEditMeasure?: (measure: Measure) => void;
}

interface QuickBindAction {
  well: ActiveWell;
  shortLabel: string;
  ariaPrefix: string;
  active: boolean;
  tone: "sky" | "emerald" | "violet" | "amber";
}

function columnTypeBadge(duckdbType: string): { symbol: string; tone: string } {
  const upper = duckdbType.toUpperCase();
  if (isNumericDuckDbType(upper)) {
    return { symbol: "Σ", tone: "text-sky-400" };
  }
  if (isDateDuckDbType(upper)) {
    return { symbol: "◷", tone: "text-violet-400" };
  }
  if (upper === "BOOLEAN") {
    return { symbol: "✓", tone: "text-emerald-400" };
  }
  return { symbol: "Abc", tone: "text-slate-500" };
}

function quickBindActionsForVisual(
  config: VisualConfig | null,
  ref: FieldRef,
): QuickBindAction[] {
  if (!config || config.kind === "table") return [];

  if (config.kind === "barChart") {
    return [
      {
        well: "dimension",
        shortLabel: "X",
        ariaPrefix: "as X-Axis",
        active: fieldRefMatches(config.dimension, ref),
        tone: "sky",
      },
      {
        well: "valueField",
        shortLabel: "Y",
        ariaPrefix: "as Y-Axis",
        active: fieldRefMatches(config.valueField, ref),
        tone: "emerald",
      },
    ];
  }

  if (isCartesianConfig(config)) {
    const isHorizontal =
      config.kind === "clusteredBar" || config.kind === "stackedBar";
    return [
      {
        well: "dimension",
        shortLabel: isHorizontal ? "Cat" : "X",
        ariaPrefix: isHorizontal ? "as Category" : "as X-Axis",
        active: fieldRefMatches(config.dimension, ref),
        tone: "sky",
      },
      {
        well: "legend",
        shortLabel: "L",
        ariaPrefix: "as Legend",
        active: fieldRefMatches(config.legend, ref),
        tone: "violet",
      },
      {
        well: "values",
        shortLabel: "V",
        ariaPrefix: "as Value",
        active: config.values.some((v) => fieldRefMatches(v.field, ref)),
        tone: "emerald",
      },
    ];
  }

  if (config.kind === "combo") {
    return [
      {
        well: "dimension",
        shortLabel: "X",
        ariaPrefix: "as X-Axis",
        active: fieldRefMatches(config.dimension, ref),
        tone: "sky",
      },
      {
        well: "legend",
        shortLabel: "L",
        ariaPrefix: "as Legend",
        active: fieldRefMatches(config.legend, ref),
        tone: "violet",
      },
      {
        well: "columnValues",
        shortLabel: "Col",
        ariaPrefix: "as Column Value",
        active: config.columnValues.some((v) => fieldRefMatches(v.field, ref)),
        tone: "emerald",
      },
      {
        well: "lineValues",
        shortLabel: "Ln",
        ariaPrefix: "as Line Value",
        active: config.lineValues.some((v) => fieldRefMatches(v.field, ref)),
        tone: "amber",
      },
    ];
  }

  if (config.kind === "kpiCard") {
    return [
      {
        well: "valueField",
        shortLabel: "Val",
        ariaPrefix: "as Value",
        active: fieldRefMatches(config.valueField, ref),
        tone: "emerald",
      },
    ];
  }

  if (isDistributionConfig(config)) {
    const actions: QuickBindAction[] = [
      {
        well: "dimension",
        shortLabel: "Cat",
        ariaPrefix: "as Category",
        active: fieldRefMatches(config.dimension, ref),
        tone: "sky",
      },
    ];
    if (config.kind === "treemap") {
      actions.push({
        well: "legend",
        shortLabel: "Sub",
        ariaPrefix: "as Sub-group",
        active: fieldRefMatches(config.legend, ref),
        tone: "violet",
      });
    }
    actions.push({
      well: "valueField",
      shortLabel: "Val",
      ariaPrefix: "as Value",
      active: fieldRefMatches(config.valueField, ref),
      tone: "emerald",
    });
    return actions;
  }

  if (config.kind === "scatter") {
    return [
      {
        well: "xField",
        shortLabel: "X",
        ariaPrefix: "as X-Axis",
        active: fieldRefMatches(config.xField?.field, ref),
        tone: "sky",
      },
      {
        well: "yField",
        shortLabel: "Y",
        ariaPrefix: "as Y-Axis",
        active: fieldRefMatches(config.yField?.field, ref),
        tone: "emerald",
      },
      {
        well: "sizeField",
        shortLabel: "Sz",
        ariaPrefix: "as Size",
        active: fieldRefMatches(config.sizeField?.field, ref),
        tone: "amber",
      },
      {
        well: "detail",
        shortLabel: "D",
        ariaPrefix: "as Detail",
        active: fieldRefMatches(config.detail, ref),
        tone: "violet",
      },
      {
        well: "legend",
        shortLabel: "L",
        ariaPrefix: "as Legend",
        active: fieldRefMatches(config.legend, ref),
        tone: "violet",
      },
    ];
  }

  if (config.kind === "matrix") {
    return [
      {
        well: "rows",
        shortLabel: "R",
        ariaPrefix: "as Matrix Row",
        active: config.rows.some((r) => fieldRefMatches(r, ref)),
        tone: "sky",
      },
      {
        well: "matrixColumns",
        shortLabel: "C",
        ariaPrefix: "as Matrix Column",
        active: config.columns.some((c) => fieldRefMatches(c, ref)),
        tone: "violet",
      },
      {
        well: "matrixValues",
        shortLabel: "V",
        ariaPrefix: "as Matrix Value",
        active: config.values.some((v) => fieldRefMatches(v.field, ref)),
        tone: "emerald",
      },
    ];
  }

  return [];
}

function quickBindActionsForMeasure(
  config: VisualConfig | null,
  measureId: string,
): QuickBindAction[] {
  if (!config || config.kind === "table") return [];

  if (config.kind === "barChart") {
    return [
      {
        well: "valueField",
        shortLabel: "Y",
        ariaPrefix: "as Y-Axis",
        active: config.measureId === measureId,
        tone: "emerald",
      },
    ];
  }

  if (isCartesianConfig(config)) {
    return [
      {
        well: "values",
        shortLabel: "V",
        ariaPrefix: "as Value",
        active: config.values.some((v) => v.measureId === measureId),
        tone: "emerald",
      },
    ];
  }

  if (config.kind === "combo") {
    return [
      {
        well: "columnValues",
        shortLabel: "Col",
        ariaPrefix: "as Column Value",
        active: config.columnValues.some((v) => v.measureId === measureId),
        tone: "emerald",
      },
      {
        well: "lineValues",
        shortLabel: "Ln",
        ariaPrefix: "as Line Value",
        active: config.lineValues.some((v) => v.measureId === measureId),
        tone: "amber",
      },
    ];
  }

  if (config.kind === "kpiCard" || isDistributionConfig(config)) {
    return [
      {
        well: "valueField",
        shortLabel: "Val",
        ariaPrefix: "as Value",
        active: config.measureId === measureId,
        tone: "emerald",
      },
    ];
  }

  if (config.kind === "scatter") {
    return [
      {
        well: "xField",
        shortLabel: "X",
        ariaPrefix: "as X-Axis",
        active: config.xField?.measureId === measureId,
        tone: "sky",
      },
      {
        well: "yField",
        shortLabel: "Y",
        ariaPrefix: "as Y-Axis",
        active: config.yField?.measureId === measureId,
        tone: "emerald",
      },
      {
        well: "sizeField",
        shortLabel: "Sz",
        ariaPrefix: "as Size",
        active: config.sizeField?.measureId === measureId,
        tone: "amber",
      },
    ];
  }

  if (config.kind === "matrix") {
    return [
      {
        well: "matrixValues",
        shortLabel: "V",
        ariaPrefix: "as Matrix Value",
        active: config.values.some((v) => v.measureId === measureId),
        tone: "emerald",
      },
    ];
  }

  return [];
}

const ACTIVE_TONE_CLASS: Record<QuickBindAction["tone"], string> = {
  sky: "bg-sky-600 text-white",
  emerald: "bg-emerald-600 text-white",
  violet: "bg-violet-600 text-white",
  amber: "bg-amber-600 text-white",
};

export function DataFieldsPane({
  datasets,
  measures = [],
  selectedVisual,
  onQuickAssignField,
  onAssignWell,
  onQuickAssignMeasure,
  onAssignMeasureWell,
  onToggleTableColumn,
  onNewMeasure,
  onEditMeasure,
}: DataFieldsPaneProps) {
  const [search, setSearch] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const query = search.trim().toLowerCase();

  const toggleDataset = (id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const filteredDatasets = datasets
    .map((ds) => {
      const dsMeasures = measures.filter((m) => m.datasetId === ds.id);
      const matchingMeasures = query
        ? dsMeasures.filter((m) => {
            const qualified = `${ds.name}.${m.name}`.toLowerCase();
            return (
              m.name.toLowerCase().includes(query) ||
              ds.name.toLowerCase().includes(query) ||
              qualified.includes(query)
            );
          })
        : dsMeasures;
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
      return { ds, matchingMeasures, matchingCols };
    })
    .filter(
      ({ matchingMeasures, matchingCols }) =>
        !query || matchingMeasures.length > 0 || matchingCols.length > 0,
    );

  return (
    <aside
      aria-label="Data fields pane"
      className="flex w-60 shrink-0 flex-col border-l border-slate-800 bg-slate-950/70 text-xs"
    >
      <div className="shrink-0 border-b border-slate-800 p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Data ({datasets.length})
          </h3>
          {onNewMeasure && datasets.length > 0 && (
            <button
              type="button"
              onClick={() => onNewMeasure()}
              className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25"
            >
              + Measure
            </button>
          )}
        </div>
        <input
          aria-label="Search Data fields"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search Datasets, Measures & fields…"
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
            {filteredDatasets.map(({ ds, matchingMeasures, matchingCols }) => {
              const isOpen = query ? true : !collapsed[ds.id];
              const isTableVisual = selectedVisual?.config.kind === "table";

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
                      {matchingMeasures.length + matchingCols.length}
                    </span>
                  </button>

                  {isOpen && (
                    <ul className="space-y-0.5 border-t border-slate-800/60 px-1.5 py-1.5">
                      {matchingMeasures.map((m) => {
                        const mActions = quickBindActionsForMeasure(
                          selectedVisual?.config ?? null,
                          m.id,
                        );
                        const isBound = mActions.some((a) => a.active);
                        return (
                          <li
                            key={`measure-${m.id}`}
                            className={`group flex items-center justify-between gap-1 rounded px-1.5 py-1 text-[11px] transition ${
                              isBound
                                ? "bg-emerald-500/15 text-emerald-100"
                                : "text-emerald-200/90 hover:bg-slate-800/60"
                            }`}
                          >
                            <button
                              type="button"
                              disabled={isTableVisual}
                              title={
                                isTableVisual
                                  ? "Table Visuals are row-level; Measures bind to aggregated Visuals"
                                  : `Measure ${m.name} = ${m.expression}`
                              }
                              onClick={() => onQuickAssignMeasure?.(m)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left disabled:cursor-not-allowed disabled:opacity-45"
                            >
                              <span
                                aria-hidden="true"
                                className="flex h-4 w-5 shrink-0 items-center justify-center rounded bg-emerald-500/20 font-mono text-[10px] font-bold text-emerald-300"
                              >
                                Σ
                              </span>
                              <span className="truncate font-medium">
                                {m.name}
                              </span>
                            </button>

                            <div className="flex shrink-0 items-center gap-0.5">
                              {onEditMeasure && (
                                <button
                                  type="button"
                                  title={`Edit Measure ${m.name}`}
                                  aria-label={`Edit Measure ${m.name}`}
                                  onClick={() => onEditMeasure(m)}
                                  className="rounded px-1 py-0.5 text-[9px] text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                                >
                                  ✎
                                </button>
                              )}
                              {mActions.map((act) => (
                                <button
                                  key={act.well}
                                  type="button"
                                  title={`Bind Measure ${m.name} ${act.ariaPrefix}`}
                                  aria-label={`Set Measure ${m.name} ${act.ariaPrefix}`}
                                  onClick={() =>
                                    onAssignMeasureWell?.(act.well, m)
                                  }
                                  className={`rounded px-1 py-0.5 text-[9px] font-semibold transition ${
                                    act.active
                                      ? ACTIVE_TONE_CLASS[act.tone]
                                      : "bg-slate-800/80 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                                  }`}
                                >
                                  {act.shortLabel}
                                </button>
                              ))}
                            </div>
                          </li>
                        );
                      })}
                      {matchingCols.map((col) => {
                        const ref: FieldRef = {
                          datasetId: ds.id,
                          column: col.name,
                        };
                        const target: DatasetField = { field: ref, column: col };
                        const badge = columnTypeBadge(col.duckdbType);
                        const tableConfig =
                          selectedVisual?.config.kind === "table"
                            ? selectedVisual.config
                            : null;
                        const isInTable =
                          tableConfig !== null &&
                          tableConfig.columns.some((c) =>
                            fieldRefMatches(c, ref),
                          );
                        const actions = quickBindActionsForVisual(
                          selectedVisual?.config ?? null,
                          ref,
                        );
                        const isBound =
                          isInTable || actions.some((a) => a.active);

                        return (
                          <li
                            key={col.name}
                            className={`group flex items-center justify-between gap-1 rounded px-1.5 py-1 text-[11px] transition ${
                              isBound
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
                                className={`w-5 shrink-0 text-center font-mono text-[10px] ${
                                  col.isCalculated
                                    ? "rounded bg-cyan-500/20 font-semibold text-cyan-300"
                                    : badge.tone
                                }`}
                                title={
                                  col.isCalculated
                                    ? `Calculated Column (${col.duckdbType})`
                                    : col.duckdbType
                                }
                              >
                                {col.isCalculated ? "fx" : badge.symbol}
                              </span>
                              <span className="truncate font-mono">
                                {col.name}
                              </span>
                            </button>

                            {actions.length > 0 && (
                              <div className="flex shrink-0 items-center gap-0.5">
                                {actions.map((act) => (
                                  <button
                                    key={act.well}
                                    type="button"
                                    title={`Bind ${ds.name}.${col.name} ${act.ariaPrefix}`}
                                    aria-label={`Set ${ds.name}.${col.name} ${act.ariaPrefix}`}
                                    onClick={() =>
                                      onAssignWell(act.well, target)
                                    }
                                    className={`rounded px-1 py-0.5 text-[9px] font-semibold transition ${
                                      act.active
                                        ? ACTIVE_TONE_CLASS[act.tone]
                                        : "bg-slate-800/80 text-slate-400 hover:bg-slate-700 hover:text-slate-100"
                                    }`}
                                  >
                                    {act.shortLabel}
                                  </button>
                                ))}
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
