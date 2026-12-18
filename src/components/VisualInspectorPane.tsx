import { useEffect, useState } from "react";
import type {
  Aggregation,
  DatasetSummary,
  FieldRef,
  GridLayout,
  Visual,
  VisualConfig,
  VisualKind,
} from "../lib/ipc";
import {
  fieldRefMatches,
  isNumericDuckDbType,
  moveTableColumn,
  removeTableColumn,
  resolveFieldMeta,
  toggleTableSort,
  type BarWell,
} from "../lib/visualFields";

interface VisualInspectorPaneProps {
  visual: Visual | null;
  datasets: DatasetSummary[];
  activeBarWell: BarWell;
  onSelectBarWell: (well: BarWell) => void;
  onPickVisualKind: (kind: VisualKind) => void;
  onUpdateVisual: (patch: {
    title?: string;
    layout?: GridLayout;
    config?: VisualConfig;
  }) => void;
}

const AGGREGATIONS: Array<{ value: Aggregation; label: string }> = [
  { value: "sum", label: "SUM" },
  { value: "count", label: "CNT" },
  { value: "avg", label: "AVG" },
  { value: "min", label: "MIN" },
  { value: "max", label: "MAX" },
];

const WIDTH_OPTIONS = [
  { span: 4, label: "1/3" },
  { span: 6, label: "1/2" },
  { span: 8, label: "2/3" },
  { span: 12, label: "Full" },
];

export function VisualInspectorPane({
  visual,
  datasets,
  activeBarWell,
  onSelectBarWell,
  onPickVisualKind,
  onUpdateVisual,
}: VisualInspectorPaneProps) {
  const barConfig =
    visual?.config.kind === "barChart" ? visual.config : null;
  const tableConfig = visual?.config.kind === "table" ? visual.config : null;

  const [titleDraft, setTitleDraft] = useState(visual?.title ?? "");
  const [limitDraft, setLimitDraft] = useState(
    barConfig ? String(barConfig.limit) : "25",
  );
  const [pageSizeDraft, setPageSizeDraft] = useState(
    tableConfig ? String(tableConfig.pageSize) : "50",
  );

  // Keep draft inputs synced whenever persisted Visual props change (e.g. kind switch or rollback)
  useEffect(() => {
    setTitleDraft(visual?.title ?? "");
  }, [visual?.id, visual?.title]);

  useEffect(() => {
    if (barConfig) {
      setLimitDraft(String(barConfig.limit));
    }
  }, [visual?.id, barConfig?.limit]);

  useEffect(() => {
    if (tableConfig) {
      setPageSizeDraft(String(tableConfig.pageSize));
    }
  }, [visual?.id, tableConfig?.pageSize]);

  const commitTitle = () => {
    if (!visual) return;
    const clean = titleDraft.trim();
    if (clean && clean !== visual.title) {
      onUpdateVisual({ title: clean });
    } else {
      setTitleDraft(visual.title);
    }
  };

  const commitLimit = () => {
    if (!barConfig) return;
    const parsed = Math.min(
      200,
      Math.max(1, Number.parseInt(limitDraft, 10) || 25),
    );
    setLimitDraft(String(parsed));
    if (parsed !== barConfig.limit) {
      onUpdateVisual({ config: { ...barConfig, limit: parsed } });
    }
  };

  const commitPageSize = () => {
    if (!tableConfig) return;
    const parsed = Math.min(
      500,
      Math.max(5, Number.parseInt(pageSizeDraft, 10) || 50),
    );
    setPageSizeDraft(String(parsed));
    if (parsed !== tableConfig.pageSize) {
      onUpdateVisual({ config: { ...tableConfig, pageSize: parsed } });
    }
  };

  const galleryDisabled = !visual && datasets.length === 0;
  const sortMeta = tableConfig?.sortBy
    ? resolveFieldMeta(datasets, tableConfig.sortBy)
    : null;

  return (
    <aside
      aria-label="Visualizations and Build Visual"
      className="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-slate-800 bg-slate-900/50 text-xs"
    >
      {/* Visualizations Gallery */}
      <section className="border-b border-slate-800 p-3">
        <h3 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Visualizations
        </h3>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={galleryDisabled}
            aria-pressed={visual?.config.kind === "barChart"}
            onClick={() => onPickVisualKind("barChart")}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
              visual?.config.kind === "barChart"
                ? "border-sky-500 bg-sky-500/15 text-sky-200"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:text-slate-100"
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="h-4 w-4 shrink-0 fill-current"
            >
              <rect x="2" y="10" width="4" height="8" rx="1" />
              <rect x="8" y="4" width="4" height="14" rx="1" />
              <rect x="14" y="7" width="4" height="11" rx="1" />
            </svg>
            <span className="font-medium">Bar Chart</span>
          </button>

          <button
            type="button"
            disabled={galleryDisabled}
            aria-pressed={visual?.config.kind === "table"}
            onClick={() => onPickVisualKind("table")}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition disabled:cursor-not-allowed disabled:opacity-40 ${
              visual?.config.kind === "table"
                ? "border-sky-500 bg-sky-500/15 text-sky-200"
                : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:text-slate-100"
            }`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="h-4 w-4 shrink-0 fill-none stroke-current"
              strokeWidth="1.6"
            >
              <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" />
              <line x1="2.5" y1="8" x2="17.5" y2="8" />
              <line x1="8" y1="8" x2="8" y2="16.5" />
              <line x1="13" y1="8" x2="13" y2="16.5" />
            </svg>
            <span className="font-medium">Table</span>
          </button>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">
          {visual
            ? "Click a Visual type to switch it while keeping bound fields."
            : "Click a Visual type to add it to this Page."}
        </p>
      </section>

      {/* Build Visual Field Wells */}
      {!visual ? (
        <div className="flex flex-1 flex-col items-center justify-center p-5 text-center text-slate-500">
          <p className="font-medium text-slate-300">No Visual selected</p>
          <p className="mt-1 text-[11px]">
            Select a Visual on the Page or click any field in the Data pane to
            start building.
          </p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-4 p-3">
          {/* Title */}
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Visual Title
            </span>
            <input
              aria-label="Visual Title"
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                }
              }}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          {/* Bar Chart Wells */}
          {barConfig ? (
            <div className="space-y-3">
              {/* X-Axis (Dimension) */}
              <div
                onClick={() => onSelectBarWell("dimension")}
                className={`cursor-pointer rounded-lg border p-2.5 transition ${
                  activeBarWell === "dimension"
                    ? "border-sky-500/70 bg-sky-500/5"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    X-Axis (Dimension)
                  </span>
                  {activeBarWell === "dimension" && (
                    <span className="text-[10px] text-sky-400">Target</span>
                  )}
                </div>
                {barConfig.dimension ? (
                  <FieldChip
                    datasets={datasets}
                    fieldRef={barConfig.dimension}
                    onRemove={() =>
                      onUpdateVisual({
                        config: { ...barConfig, dimension: null },
                      })
                    }
                  />
                ) : (
                  <p className="mt-1.5 text-[11px] italic text-slate-500">
                    Click a field (or X) in Data pane
                  </p>
                )}
              </div>

              {/* Y-Axis (Value) */}
              <div
                onClick={() => onSelectBarWell("valueField")}
                className={`cursor-pointer rounded-lg border p-2.5 transition ${
                  activeBarWell === "valueField"
                    ? "border-sky-500/70 bg-sky-500/5"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Y-Axis (Value)
                  </span>
                  {activeBarWell === "valueField" && (
                    <span className="text-[10px] text-sky-400">Target</span>
                  )}
                </div>
                {barConfig.valueField ? (
                  <FieldChip
                    datasets={datasets}
                    fieldRef={barConfig.valueField}
                    prefix={barConfig.aggregation.toUpperCase()}
                    onRemove={() =>
                      onUpdateVisual({
                        config: { ...barConfig, valueField: null },
                      })
                    }
                  />
                ) : (
                  <p className="mt-1.5 text-[11px] italic text-slate-500">
                    Click a field (or Y) in Data pane
                  </p>
                )}

                {/* Aggregation pills */}
                <div
                  role="group"
                  aria-label="Aggregation"
                  className="mt-2 grid grid-cols-5 gap-1"
                >
                  {AGGREGATIONS.map((agg) => {
                    const valueMeta = barConfig.valueField
                      ? resolveFieldMeta(datasets, barConfig.valueField)
                      : null;
                    const nonNumeric =
                      valueMeta?.duckdbType != null &&
                      !isNumericDuckDbType(valueMeta.duckdbType);
                    const disabled = nonNumeric && agg.value !== "count";
                    const active = barConfig.aggregation === agg.value;
                    return (
                      <button
                        key={agg.value}
                        type="button"
                        disabled={disabled}
                        title={
                          disabled
                            ? `${agg.label} requires a numeric field`
                            : agg.label
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateVisual({
                            config: {
                              ...barConfig,
                              aggregation: agg.value,
                            },
                          });
                        }}
                        className={`rounded py-1 text-[10px] font-semibold transition ${
                          active
                            ? "bg-sky-600 text-white"
                            : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-30"
                        }`}
                      >
                        {agg.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Sort & Top N */}
              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Sort
                  </span>
                  <div
                    role="group"
                    aria-label="Bar Chart Sort Direction"
                    className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateVisual({
                          config: { ...barConfig, sortDirection: "desc" },
                        })
                      }
                      className={`rounded py-1 text-[10px] font-medium ${
                        barConfig.sortDirection === "desc"
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      High
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateVisual({
                          config: { ...barConfig, sortDirection: "asc" },
                        })
                      }
                      className={`rounded py-1 text-[10px] font-medium ${
                        barConfig.sortDirection === "asc"
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Low
                    </button>
                  </div>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Top N
                  </span>
                  <input
                    aria-label="Top N Groups"
                    type="number"
                    min={1}
                    max={200}
                    value={limitDraft}
                    onChange={(e) => setLimitDraft(e.target.value)}
                    onBlur={commitLimit}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitLimit();
                      }
                    }}
                    className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
              </div>
            </div>
          ) : tableConfig ? (
            /* Table Visual Wells */
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Columns ({tableConfig.columns.length})
                </span>
                {tableConfig.columns.length === 0 ? (
                  <p className="mt-1.5 text-[11px] italic text-slate-500">
                    Check fields from any Dataset in the Data pane
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {tableConfig.columns.map((colRef, idx) => {
                      const meta = resolveFieldMeta(datasets, colRef);
                      const isSorted = fieldRefMatches(
                        tableConfig.sortBy,
                        colRef,
                      );
                      return (
                        <li
                          key={`${colRef.datasetId}-${colRef.column}-${idx}`}
                          className={`flex items-center justify-between gap-1 rounded-md border px-2 py-1 text-[11px] ${
                            meta.missing
                              ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                              : "border-slate-700 bg-slate-900 text-slate-200"
                          }`}
                        >
                          <div className="min-w-0 flex-1 truncate">
                            <span className="text-slate-400">
                              {meta.datasetName}.
                            </span>
                            <span className="font-mono font-medium">
                              {meta.columnName}
                            </span>
                            {meta.missing && (
                              <span className="ml-1 text-[10px]">
                                (missing)
                              </span>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              title="Sort by this column"
                              aria-label={`Sort by ${meta.datasetName}.${meta.columnName}`}
                              onClick={() =>
                                onUpdateVisual({
                                  config: toggleTableSort(tableConfig, colRef),
                                })
                              }
                              className={`rounded px-1 text-[10px] ${
                                isSorted
                                  ? "text-sky-400"
                                  : "text-slate-500 hover:text-slate-200"
                              }`}
                            >
                              {isSorted
                                ? tableConfig.sortDirection === "asc"
                                  ? "▲"
                                  : "▼"
                                : "⇅"}
                            </button>
                            <button
                              type="button"
                              title="Move column up"
                              aria-label={`Move ${meta.datasetName}.${meta.columnName} up`}
                              disabled={idx === 0}
                              onClick={() =>
                                onUpdateVisual({
                                  config: moveTableColumn(tableConfig, idx, -1),
                                })
                              }
                              className="rounded px-1 text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              title="Move column down"
                              aria-label={`Move ${meta.datasetName}.${meta.columnName} down`}
                              disabled={idx === tableConfig.columns.length - 1}
                              onClick={() =>
                                onUpdateVisual({
                                  config: moveTableColumn(tableConfig, idx, 1),
                                })
                              }
                              className="rounded px-1 text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${meta.datasetName}.${meta.columnName}`}
                              onClick={() =>
                                onUpdateVisual({
                                  config: removeTableColumn(tableConfig, colRef),
                                })
                              }
                              className="rounded px-1 text-slate-400 hover:text-rose-300"
                            >
                              ×
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              {sortMeta && (
                <div
                  className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                    sortMeta.missing
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                      : "border-slate-800 bg-slate-950/60 text-slate-300"
                  }`}
                >
                  <span className="truncate">
                    Sort:{" "}
                    <span className="text-slate-400">
                      {sortMeta.datasetName}.
                    </span>
                    <span className="font-mono text-sky-300">
                      {sortMeta.columnName}
                    </span>
                    {sortMeta.missing ? " (missing)" : ` (${tableConfig.sortDirection})`}
                  </span>
                  <button
                    type="button"
                    aria-label="Clear Table sort"
                    onClick={() =>
                      onUpdateVisual({
                        config: { ...tableConfig, sortBy: null },
                      })
                    }
                    className="shrink-0 text-[10px] text-slate-300 hover:text-rose-300"
                  >
                    Clear
                  </button>
                </div>
              )}

              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Rows per Page
                </span>
                <input
                  aria-label="Rows per Page"
                  type="number"
                  min={5}
                  max={500}
                  value={pageSizeDraft}
                  onChange={(e) => setPageSizeDraft(e.target.value)}
                  onBlur={commitPageSize}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitPageSize();
                    }
                  }}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
                />
              </label>
            </div>
          ) : null}

          {/* Layout Controls */}
          <div className="space-y-2 border-t border-slate-800 pt-3">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Visual Layout
            </span>
            <div className="grid grid-cols-4 gap-1">
              {WIDTH_OPTIONS.map((opt) => (
                <button
                  key={opt.span}
                  type="button"
                  onClick={() =>
                    onUpdateVisual({
                      layout: { ...visual.layout, colSpan: opt.span },
                    })
                  }
                  className={`rounded py-1 text-[10px] font-medium ${
                    visual.layout.colSpan === opt.span
                      ? "bg-sky-600 text-white"
                      : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-1">
              {[1, 2].map((rows) => (
                <button
                  key={rows}
                  type="button"
                  onClick={() =>
                    onUpdateVisual({
                      layout: { ...visual.layout, rowSpan: rows },
                    })
                  }
                  className={`rounded py-1 text-[10px] font-medium ${
                    visual.layout.rowSpan === rows
                      ? "bg-sky-600 text-white"
                      : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-100"
                  }`}
                >
                  Height {rows}×
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function FieldChip({
  datasets,
  fieldRef,
  prefix,
  onRemove,
}: {
  datasets: DatasetSummary[];
  fieldRef: FieldRef;
  prefix?: string;
  onRemove: () => void;
}) {
  const meta = resolveFieldMeta(datasets, fieldRef);
  return (
    <div
      className={`mt-1.5 flex items-center justify-between gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
        meta.missing
          ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
          : "border-sky-500/40 bg-sky-500/15 text-sky-100"
      }`}
    >
      <span className="min-w-0 truncate">
        {prefix && (
          <span className="mr-1 font-semibold text-sky-300">{prefix}</span>
        )}
        <span className="text-slate-300">{meta.datasetName}.</span>
        <span className="font-mono font-medium">{meta.columnName}</span>
        {meta.missing && <span className="ml-1 text-[10px]">(missing)</span>}
      </span>
      <button
        type="button"
        aria-label={`Clear ${meta.datasetName}.${meta.columnName}`}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="shrink-0 rounded px-1 text-slate-300 hover:bg-slate-800 hover:text-rose-300"
      >
        ×
      </button>
    </div>
  );
}
