import { useEffect, useState } from "react";
import { VisualGalleryIcon } from "./VisualGalleryIcon";
import type {
  Aggregation,
  ChartSortBy,
  DatasetSummary,
  FieldRef,
  GridLayout,
  NumberFormat,
  SortDirection,
  ValueField,
  Visual,
  VisualConfig,
  VisualKind,
} from "../lib/ipc";
import {
  fieldRefMatches,
  GALLERY_VISUAL_KINDS,
  isCartesianConfig,
  isDistributionConfig,
  isNumericDuckDbType,
  moveListItem,
  moveTableColumn,
  removeTableColumn,
  resolveFieldMeta,
  toggleTableSort,
  type ActiveWell,
} from "../lib/visualFields";

interface VisualInspectorPaneProps {
  visual: Visual | null;
  datasets: DatasetSummary[];
  activeWell: ActiveWell;
  onSelectWell: (well: ActiveWell) => void;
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

const NUMBER_FORMATS: Array<{ value: NumberFormat; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "number", label: "Number" },
  { value: "currency", label: "Currency" },
  { value: "percent", label: "Percent" },
  { value: "compact", label: "Compact" },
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
  activeWell,
  onSelectWell,
  onPickVisualKind,
  onUpdateVisual,
}: VisualInspectorPaneProps) {
  const cfg = visual?.config ?? null;
  const barConfig = cfg?.kind === "barChart" ? cfg : null;
  const tableConfig = cfg?.kind === "table" ? cfg : null;
  const cartesianConfig = cfg && isCartesianConfig(cfg) ? cfg : null;
  const comboConfig = cfg?.kind === "combo" ? cfg : null;
  const kpiConfig = cfg?.kind === "kpiCard" ? cfg : null;
  const distConfig = cfg && isDistributionConfig(cfg) ? cfg : null;
  const scatterConfig = cfg?.kind === "scatter" ? cfg : null;
  const matrixConfig = cfg?.kind === "matrix" ? cfg : null;

  const currentLimit =
    barConfig?.limit ??
    cartesianConfig?.limit ??
    comboConfig?.limit ??
    distConfig?.limit ??
    scatterConfig?.limit ??
    25;

  const [titleDraft, setTitleDraft] = useState(visual?.title ?? "");
  const [limitDraft, setLimitDraft] = useState(String(currentLimit));
  const [pageSizeDraft, setPageSizeDraft] = useState(
    tableConfig ? String(tableConfig.pageSize) : "50",
  );
  const [matrixRowLimitDraft, setMatrixRowLimitDraft] = useState(
    matrixConfig ? String(matrixConfig.rowLimit) : "100",
  );
  const [matrixColLimitDraft, setMatrixColLimitDraft] = useState(
    matrixConfig ? String(matrixConfig.columnLimit) : "25",
  );
  const [prefixDraft, setPrefixDraft] = useState(kpiConfig?.prefix ?? "");
  const [suffixDraft, setSuffixDraft] = useState(kpiConfig?.suffix ?? "");

  useEffect(() => {
    setTitleDraft(visual?.title ?? "");
  }, [visual?.id, visual?.title]);

  useEffect(() => {
    setLimitDraft(String(currentLimit));
  }, [visual?.id, currentLimit]);

  useEffect(() => {
    if (tableConfig) {
      setPageSizeDraft(String(tableConfig.pageSize));
    }
  }, [visual?.id, tableConfig?.pageSize]);

  useEffect(() => {
    if (matrixConfig) {
      setMatrixRowLimitDraft(String(matrixConfig.rowLimit));
      setMatrixColLimitDraft(String(matrixConfig.columnLimit));
    }
  }, [visual?.id, matrixConfig?.rowLimit, matrixConfig?.columnLimit]);

  useEffect(() => {
    if (kpiConfig) {
      setPrefixDraft(kpiConfig.prefix ?? "");
      setSuffixDraft(kpiConfig.suffix ?? "");
    }
  }, [visual?.id, kpiConfig?.prefix, kpiConfig?.suffix]);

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
    if (!cfg) return;
    const maxLim = cfg.kind === "scatter" ? 1000 : 200;
    const fallback = cfg.kind === "scatter" ? 200 : 25;
    const parsed = Math.min(
      maxLim,
      Math.max(1, Number.parseInt(limitDraft, 10) || fallback),
    );
    setLimitDraft(String(parsed));
    if (parsed !== currentLimit && "limit" in cfg) {
      onUpdateVisual({ config: { ...cfg, limit: parsed } as VisualConfig });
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

  const commitMatrixLimits = () => {
    if (!matrixConfig) return;
    const rLim = Math.min(
      500,
      Math.max(1, Number.parseInt(matrixRowLimitDraft, 10) || 100),
    );
    const cLim = Math.min(
      50,
      Math.max(1, Number.parseInt(matrixColLimitDraft, 10) || 25),
    );
    setMatrixRowLimitDraft(String(rLim));
    setMatrixColLimitDraft(String(cLim));
    if (rLim !== matrixConfig.rowLimit || cLim !== matrixConfig.columnLimit) {
      onUpdateVisual({
        config: { ...matrixConfig, rowLimit: rLim, columnLimit: cLim },
      });
    }
  };

  const commitKpiAffixes = () => {
    if (!kpiConfig) return;
    const nextPrefix = prefixDraft || null;
    const nextSuffix = suffixDraft || null;
    if (nextPrefix !== kpiConfig.prefix || nextSuffix !== kpiConfig.suffix) {
      onUpdateVisual({
        config: { ...kpiConfig, prefix: nextPrefix, suffix: nextSuffix },
      });
    }
  };

  const galleryDisabled = !visual && datasets.length === 0;
  const sortMeta = tableConfig?.sortBy
    ? resolveFieldMeta(datasets, tableConfig.sortBy)
    : null;

  const isHorizontalCartesian =
    cartesianConfig?.kind === "clusteredBar" ||
    cartesianConfig?.kind === "stackedBar";

  return (
    <aside
      aria-label="Visualizations and Build Visual"
      className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-slate-800 bg-slate-900/50 text-xs"
    >
      {/* Power BI-Style Visualizations Gallery */}
      <section className="border-b border-slate-800 p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Visualizations
          </h3>
          <span className="text-[10px] text-slate-500">
            {GALLERY_VISUAL_KINDS.length} types
          </span>
        </div>
        <div
          role="group"
          aria-label="Visualizations gallery"
          className="mt-2 grid grid-cols-3 gap-1.5"
        >
          {GALLERY_VISUAL_KINDS.map((meta) => {
            const isSelected =
              visual?.config.kind === meta.kind ||
              (visual?.config.kind === "barChart" &&
                meta.kind === "clusteredColumn");
            return (
              <button
                key={meta.kind}
                type="button"
                disabled={galleryDisabled}
                title={meta.label}
                aria-label={meta.label}
                aria-pressed={isSelected}
                onClick={() => onPickVisualKind(meta.kind)}
                className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-1.5 text-center transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  isSelected
                    ? "border-sky-500 bg-sky-500/15 text-sky-200"
                    : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                }`}
              >
                <VisualGalleryIcon kind={meta.kind} className="h-4 w-4 shrink-0" />
                <span className="w-full truncate text-[9px] font-medium leading-tight">
                  {meta.shortBadge}
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[10px] text-slate-500">
          {visual
            ? "Click any Visual type to switch while preserving bound fields."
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
        <div className="flex flex-1 flex-col gap-3.5 p-3">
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

          {/* Legacy Bar Chart Wells (kept intact for backwards compatibility) */}
          {barConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label="X-Axis (Dimension)"
                placeholder="Click a field (or X) in Data pane"
                active={activeWell === "dimension"}
                onActivate={() => onSelectWell("dimension")}
                datasets={datasets}
                fieldRef={barConfig.dimension}
                onRemove={() =>
                  onUpdateVisual({ config: { ...barConfig, dimension: null } })
                }
              />

              <SingleFieldWell
                label="Y-Axis (Value)"
                placeholder="Click a field (or Y) in Data pane"
                active={activeWell === "valueField"}
                onActivate={() => onSelectWell("valueField")}
                datasets={datasets}
                fieldRef={barConfig.valueField}
                prefix={barConfig.aggregation.toUpperCase()}
                onRemove={() =>
                  onUpdateVisual({ config: { ...barConfig, valueField: null } })
                }
              >
                <AggregationPills
                  datasets={datasets}
                  fieldRef={barConfig.valueField}
                  value={barConfig.aggregation}
                  onChange={(aggregation) =>
                    onUpdateVisual({ config: { ...barConfig, aggregation } })
                  }
                />
              </SingleFieldWell>

              <SortAndLimitControls
                sortDirection={barConfig.sortDirection}
                limitDraft={limitDraft}
                onSortDirectionChange={(sortDirection) =>
                  onUpdateVisual({ config: { ...barConfig, sortDirection } })
                }
                onLimitDraftChange={setLimitDraft}
                onCommitLimit={commitLimit}
              />
            </div>
          )}

          {/* Core Cartesian Charts: Column, Bar, Line, Area */}
          {cartesianConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label={isHorizontalCartesian ? "Y-Axis (Category)" : "X-Axis"}
                placeholder={
                  isHorizontalCartesian
                    ? "Click a field (or Cat) in Data pane"
                    : "Click a field (or X) in Data pane"
                }
                active={activeWell === "dimension"}
                onActivate={() => onSelectWell("dimension")}
                datasets={datasets}
                fieldRef={cartesianConfig.dimension}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...cartesianConfig, dimension: null },
                  })
                }
              />

              <SingleFieldWell
                label="Legend (Series)"
                placeholder="Optional series split (or L)"
                active={activeWell === "legend"}
                onActivate={() => onSelectWell("legend")}
                datasets={datasets}
                fieldRef={cartesianConfig.legend}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...cartesianConfig, legend: null },
                  })
                }
              />

              <MultiValueWell
                label={
                  isHorizontalCartesian ? "X-Axis (Values)" : "Y-Axis (Values)"
                }
                placeholder="Click fields (or V) to add one or more measures"
                active={activeWell === "values"}
                onActivate={() => onSelectWell("values")}
                datasets={datasets}
                values={cartesianConfig.values}
                onChange={(values) =>
                  onUpdateVisual({ config: { ...cartesianConfig, values } })
                }
              />

              <SortByToggle
                sortBy={cartesianConfig.sortBy}
                onChange={(sortBy) =>
                  onUpdateVisual({ config: { ...cartesianConfig, sortBy } })
                }
              />

              <SortAndLimitControls
                sortDirection={cartesianConfig.sortDirection}
                limitDraft={limitDraft}
                onSortDirectionChange={(sortDirection) =>
                  onUpdateVisual({
                    config: { ...cartesianConfig, sortDirection },
                  })
                }
                onLimitDraftChange={setLimitDraft}
                onCommitLimit={commitLimit}
              />
            </div>
          )}

          {/* Combo Chart (Line + Clustered Column) */}
          {comboConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label="X-Axis"
                placeholder="Click a field (or X) in Data pane"
                active={activeWell === "dimension"}
                onActivate={() => onSelectWell("dimension")}
                datasets={datasets}
                fieldRef={comboConfig.dimension}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...comboConfig, dimension: null },
                  })
                }
              />

              <SingleFieldWell
                label="Column Legend"
                placeholder="Optional series split for columns"
                active={activeWell === "legend"}
                onActivate={() => onSelectWell("legend")}
                datasets={datasets}
                fieldRef={comboConfig.legend}
                onRemove={() =>
                  onUpdateVisual({ config: { ...comboConfig, legend: null } })
                }
              />

              <MultiValueWell
                label="Column Y-Axis"
                placeholder="Click fields (or Col) for bars"
                active={activeWell === "columnValues"}
                onActivate={() => onSelectWell("columnValues")}
                datasets={datasets}
                values={comboConfig.columnValues}
                onChange={(columnValues) =>
                  onUpdateVisual({ config: { ...comboConfig, columnValues } })
                }
              />

              <MultiValueWell
                label="Line Y-Axis"
                placeholder="Click fields (or Ln) for overlay line"
                active={activeWell === "lineValues"}
                onActivate={() => onSelectWell("lineValues")}
                datasets={datasets}
                values={comboConfig.lineValues}
                onChange={(lineValues) =>
                  onUpdateVisual({ config: { ...comboConfig, lineValues } })
                }
              />

              <SortByToggle
                sortBy={comboConfig.sortBy}
                onChange={(sortBy) =>
                  onUpdateVisual({ config: { ...comboConfig, sortBy } })
                }
              />

              <SortAndLimitControls
                sortDirection={comboConfig.sortDirection}
                limitDraft={limitDraft}
                onSortDirectionChange={(sortDirection) =>
                  onUpdateVisual({ config: { ...comboConfig, sortDirection } })
                }
                onLimitDraftChange={setLimitDraft}
                onCommitLimit={commitLimit}
              />
            </div>
          )}

          {/* KPI Card */}
          {kpiConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label="Value"
                placeholder="Click a field in Data pane"
                active={activeWell === "valueField"}
                onActivate={() => onSelectWell("valueField")}
                datasets={datasets}
                fieldRef={kpiConfig.valueField}
                prefix={kpiConfig.aggregation.toUpperCase()}
                onRemove={() =>
                  onUpdateVisual({ config: { ...kpiConfig, valueField: null } })
                }
              >
                <AggregationPills
                  datasets={datasets}
                  fieldRef={kpiConfig.valueField}
                  value={kpiConfig.aggregation}
                  onChange={(aggregation) =>
                    onUpdateVisual({ config: { ...kpiConfig, aggregation } })
                  }
                />
              </SingleFieldWell>

              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Formatting
                </span>
                <div
                  role="group"
                  aria-label="KPI Format"
                  className="grid grid-cols-3 gap-1"
                >
                  {NUMBER_FORMATS.map((fmt) => (
                    <button
                      key={fmt.value}
                      type="button"
                      onClick={() =>
                        onUpdateVisual({
                          config: { ...kpiConfig, format: fmt.value },
                        })
                      }
                      className={`rounded py-1 text-[10px] font-medium transition ${
                        kpiConfig.format === fmt.value
                          ? "bg-sky-600 text-white"
                          : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>

                <div className="space-y-1 pt-1">
                  <span className="text-[10px] text-slate-500">Decimals</span>
                  <div
                    role="group"
                    aria-label="KPI Decimals"
                    className="grid grid-cols-4 gap-1"
                  >
                    {(
                      [
                        { value: null, label: "Auto" },
                        { value: 0, label: "0" },
                        { value: 1, label: "1" },
                        { value: 2, label: "2" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() =>
                          onUpdateVisual({
                            config: { ...kpiConfig, decimals: opt.value },
                          })
                        }
                        className={`rounded py-1 text-[10px] font-medium transition ${
                          kpiConfig.decimals === opt.value
                            ? "bg-sky-600 text-white"
                            : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-slate-500">Prefix</span>
                    <input
                      aria-label="KPI Prefix"
                      type="text"
                      value={prefixDraft}
                      onChange={(e) => setPrefixDraft(e.target.value)}
                      onBlur={commitKpiAffixes}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitKpiAffixes();
                        }
                      }}
                      placeholder="e.g. $"
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5">
                    <span className="text-[10px] text-slate-500">Suffix</span>
                    <input
                      aria-label="KPI Suffix"
                      type="text"
                      value={suffixDraft}
                      onChange={(e) => setSuffixDraft(e.target.value)}
                      onBlur={commitKpiAffixes}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitKpiAffixes();
                        }
                      }}
                      placeholder="e.g. ARR"
                      className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Distribution Charts: Pie, Donut, Funnel, Treemap */}
          {distConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label={distConfig.kind === "funnel" ? "Stage" : "Category"}
                placeholder="Click a field (or Cat) in Data pane"
                active={activeWell === "dimension"}
                onActivate={() => onSelectWell("dimension")}
                datasets={datasets}
                fieldRef={distConfig.dimension}
                onRemove={() =>
                  onUpdateVisual({ config: { ...distConfig, dimension: null } })
                }
              />

              {distConfig.kind === "treemap" && (
                <SingleFieldWell
                  label="Details (Sub-group)"
                  placeholder="Optional nested sub-group (or Sub)"
                  active={activeWell === "legend"}
                  onActivate={() => onSelectWell("legend")}
                  datasets={datasets}
                  fieldRef={distConfig.legend}
                  onRemove={() =>
                    onUpdateVisual({ config: { ...distConfig, legend: null } })
                  }
                />
              )}

              <SingleFieldWell
                label="Values"
                placeholder="Click a field (or Val) in Data pane"
                active={activeWell === "valueField"}
                onActivate={() => onSelectWell("valueField")}
                datasets={datasets}
                fieldRef={distConfig.valueField}
                prefix={distConfig.aggregation.toUpperCase()}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...distConfig, valueField: null },
                  })
                }
              >
                <AggregationPills
                  datasets={datasets}
                  fieldRef={distConfig.valueField}
                  value={distConfig.aggregation}
                  onChange={(aggregation) =>
                    onUpdateVisual({ config: { ...distConfig, aggregation } })
                  }
                />
              </SingleFieldWell>

              <SortAndLimitControls
                sortDirection={distConfig.sortDirection}
                limitDraft={limitDraft}
                onSortDirectionChange={(sortDirection) =>
                  onUpdateVisual({ config: { ...distConfig, sortDirection } })
                }
                onLimitDraftChange={setLimitDraft}
                onCommitLimit={commitLimit}
              />
            </div>
          )}

          {/* Scatter / Bubble */}
          {scatterConfig && (
            <div className="space-y-3">
              <SingleFieldWell
                label="X-Axis"
                placeholder="Click a numeric field (or X)"
                active={activeWell === "xField"}
                onActivate={() => onSelectWell("xField")}
                datasets={datasets}
                fieldRef={scatterConfig.xField?.field ?? null}
                prefix={
                  scatterConfig.detail
                    ? scatterConfig.xField?.aggregation.toUpperCase()
                    : undefined
                }
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...scatterConfig, xField: null },
                  })
                }
              >
                {scatterConfig.detail && scatterConfig.xField && (
                  <AggregationPills
                    datasets={datasets}
                    fieldRef={scatterConfig.xField.field}
                    value={scatterConfig.xField.aggregation}
                    onChange={(aggregation) =>
                      onUpdateVisual({
                        config: {
                          ...scatterConfig,
                          xField: { ...scatterConfig.xField!, aggregation },
                        },
                      })
                    }
                  />
                )}
              </SingleFieldWell>

              <SingleFieldWell
                label="Y-Axis"
                placeholder="Click a numeric field (or Y)"
                active={activeWell === "yField"}
                onActivate={() => onSelectWell("yField")}
                datasets={datasets}
                fieldRef={scatterConfig.yField?.field ?? null}
                prefix={
                  scatterConfig.detail
                    ? scatterConfig.yField?.aggregation.toUpperCase()
                    : undefined
                }
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...scatterConfig, yField: null },
                  })
                }
              >
                {scatterConfig.detail && scatterConfig.yField && (
                  <AggregationPills
                    datasets={datasets}
                    fieldRef={scatterConfig.yField.field}
                    value={scatterConfig.yField.aggregation}
                    onChange={(aggregation) =>
                      onUpdateVisual({
                        config: {
                          ...scatterConfig,
                          yField: { ...scatterConfig.yField!, aggregation },
                        },
                      })
                    }
                  />
                )}
              </SingleFieldWell>

              <SingleFieldWell
                label="Size (Bubble)"
                placeholder="Optional bubble size field (or Sz)"
                active={activeWell === "sizeField"}
                onActivate={() => onSelectWell("sizeField")}
                datasets={datasets}
                fieldRef={scatterConfig.sizeField?.field ?? null}
                prefix={
                  scatterConfig.detail
                    ? scatterConfig.sizeField?.aggregation.toUpperCase()
                    : undefined
                }
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...scatterConfig, sizeField: null },
                  })
                }
              >
                {scatterConfig.detail && scatterConfig.sizeField && (
                  <AggregationPills
                    datasets={datasets}
                    fieldRef={scatterConfig.sizeField.field}
                    value={scatterConfig.sizeField.aggregation}
                    onChange={(aggregation) =>
                      onUpdateVisual({
                        config: {
                          ...scatterConfig,
                          sizeField: {
                            ...scatterConfig.sizeField!,
                            aggregation,
                          },
                        },
                      })
                    }
                  />
                )}
              </SingleFieldWell>

              <SingleFieldWell
                label="Values / Detail"
                placeholder="Optional grouping entity (or D)"
                active={activeWell === "detail"}
                onActivate={() => onSelectWell("detail")}
                datasets={datasets}
                fieldRef={scatterConfig.detail}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...scatterConfig, detail: null },
                  })
                }
              />

              <SingleFieldWell
                label="Legend"
                placeholder="Optional color series"
                active={activeWell === "legend"}
                onActivate={() => onSelectWell("legend")}
                datasets={datasets}
                fieldRef={scatterConfig.legend}
                onRemove={() =>
                  onUpdateVisual({
                    config: { ...scatterConfig, legend: null },
                  })
                }
              />

              <label className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Max Points
                </span>
                <input
                  aria-label="Max Points"
                  type="number"
                  min={1}
                  max={1000}
                  value={limitDraft}
                  onChange={(e) => setLimitDraft(e.target.value)}
                  onBlur={commitLimit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitLimit();
                    }
                  }}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
                />
              </label>
            </div>
          )}

          {/* Matrix / Pivot Table */}
          {matrixConfig && (
            <div className="space-y-3">
              <MultiFieldWell
                label="Rows"
                placeholder="Click fields (or R) to group rows"
                active={activeWell === "rows"}
                onActivate={() => onSelectWell("rows")}
                datasets={datasets}
                fields={matrixConfig.rows}
                onChange={(rows) =>
                  onUpdateVisual({ config: { ...matrixConfig, rows } })
                }
              />

              <MultiFieldWell
                label="Columns"
                placeholder="Click fields (or C) to pivot columns"
                active={activeWell === "matrixColumns"}
                onActivate={() => onSelectWell("matrixColumns")}
                datasets={datasets}
                fields={matrixConfig.columns}
                onChange={(columns) =>
                  onUpdateVisual({ config: { ...matrixConfig, columns } })
                }
              />

              <MultiValueWell
                label="Values"
                placeholder="Click fields (or V) for pivot values"
                active={activeWell === "matrixValues"}
                onActivate={() => onSelectWell("matrixValues")}
                datasets={datasets}
                values={matrixConfig.values}
                onChange={(values) =>
                  onUpdateVisual({ config: { ...matrixConfig, values } })
                }
              />

              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                <label className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300">
                  <span>Show Row Totals</span>
                  <input
                    type="checkbox"
                    checked={matrixConfig.showRowTotals}
                    onChange={(e) =>
                      onUpdateVisual({
                        config: {
                          ...matrixConfig,
                          showRowTotals: e.target.checked,
                        },
                      })
                    }
                    className="accent-sky-500"
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300">
                  <span>Show Column Totals</span>
                  <input
                    type="checkbox"
                    checked={matrixConfig.showColumnTotals}
                    onChange={(e) =>
                      onUpdateVisual({
                        config: {
                          ...matrixConfig,
                          showColumnTotals: e.target.checked,
                        },
                      })
                    }
                    className="accent-sky-500"
                  />
                </label>
              </div>

              <div className="flex flex-col gap-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Row Sort
                </span>
                <div
                  role="group"
                  aria-label="Matrix Row Sort Direction"
                  className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateVisual({
                        config: { ...matrixConfig, sortDirection: "desc" },
                      })
                    }
                    className={`rounded py-1 text-[10px] font-medium ${
                      matrixConfig.sortDirection === "desc"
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
                        config: { ...matrixConfig, sortDirection: "asc" },
                      })
                    }
                    className={`rounded py-1 text-[10px] font-medium ${
                      matrixConfig.sortDirection === "asc"
                        ? "bg-sky-600 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Low
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Max Rows
                  </span>
                  <input
                    aria-label="Matrix Max Rows"
                    type="number"
                    min={1}
                    max={500}
                    value={matrixRowLimitDraft}
                    onChange={(e) => setMatrixRowLimitDraft(e.target.value)}
                    onBlur={commitMatrixLimits}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitMatrixLimits();
                      }
                    }}
                    className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Max Cols
                  </span>
                  <input
                    aria-label="Matrix Max Columns"
                    type="number"
                    min={1}
                    max={50}
                    value={matrixColLimitDraft}
                    onChange={(e) => setMatrixColLimitDraft(e.target.value)}
                    onBlur={commitMatrixLimits}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitMatrixLimits();
                      }
                    }}
                    className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Table Visual Wells */}
          {tableConfig && (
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
                                  config: removeTableColumn(
                                    tableConfig,
                                    colRef,
                                  ),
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

              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-[11px] text-slate-300">
                <span>Show Totals Row</span>
                <input
                  aria-label="Show Totals Row"
                  type="checkbox"
                  checked={tableConfig.showTotals ?? false}
                  onChange={(e) =>
                    onUpdateVisual({
                      config: {
                        ...tableConfig,
                        showTotals: e.target.checked,
                      },
                    })
                  }
                  className="accent-sky-500"
                />
              </label>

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
                    {sortMeta.missing
                      ? " (missing)"
                      : ` (${tableConfig.sortDirection})`}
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
          )}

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

function SingleFieldWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  fieldRef,
  prefix,
  onRemove,
  children,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  fieldRef: FieldRef | null;
  prefix?: string;
  onRemove: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div
      onClick={onActivate}
      className={`cursor-pointer rounded-lg border p-2.5 transition ${
        active
          ? "border-sky-500/70 bg-sky-500/5"
          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </span>
        {active && <span className="text-[10px] text-sky-400">Target</span>}
      </div>
      {fieldRef ? (
        <FieldChip
          datasets={datasets}
          fieldRef={fieldRef}
          prefix={prefix}
          onRemove={onRemove}
        />
      ) : (
        <p className="mt-1.5 text-[11px] italic text-slate-500">
          {placeholder}
        </p>
      )}
      {children}
    </div>
  );
}

function MultiFieldWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  fields,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  fields: FieldRef[];
  onChange: (next: FieldRef[]) => void;
}) {
  return (
    <div
      onClick={onActivate}
      className={`cursor-pointer rounded-lg border p-2.5 transition ${
        active
          ? "border-sky-500/70 bg-sky-500/5"
          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {label} ({fields.length})
        </span>
        {active && <span className="text-[10px] text-sky-400">Target</span>}
      </div>
      {fields.length === 0 ? (
        <p className="mt-1.5 text-[11px] italic text-slate-500">
          {placeholder}
        </p>
      ) : (
        <ul className="mt-1.5 space-y-1">
          {fields.map((ref, idx) => {
            const meta = resolveFieldMeta(datasets, ref);
            return (
              <li
                key={`${ref.datasetId}-${ref.column}-${idx}`}
                className={`flex items-center justify-between gap-1 rounded-md border px-2 py-1 text-[11px] ${
                  meta.missing
                    ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                    : "border-sky-500/40 bg-sky-500/15 text-sky-100"
                }`}
              >
                <span className="min-w-0 truncate">
                  <span className="text-slate-300">{meta.datasetName}.</span>
                  <span className="font-mono font-medium">
                    {meta.columnName}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    disabled={idx === 0}
                    aria-label={`Move ${meta.datasetName}.${meta.columnName} up`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange(moveListItem(fields, idx, -1));
                    }}
                    className="rounded px-1 text-[10px] text-slate-300 hover:text-white disabled:opacity-30"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === fields.length - 1}
                    aria-label={`Move ${meta.datasetName}.${meta.columnName} down`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange(moveListItem(fields, idx, 1));
                    }}
                    className="rounded px-1 text-[10px] text-slate-300 hover:text-white disabled:opacity-30"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    aria-label={`Clear ${meta.datasetName}.${meta.columnName}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onChange(fields.filter((_, i) => i !== idx));
                    }}
                    className="rounded px-1 text-slate-300 hover:text-rose-300"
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
  );
}

function MultiValueWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  values,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  values: ValueField[];
  onChange: (next: ValueField[]) => void;
}) {
  return (
    <div
      onClick={onActivate}
      className={`cursor-pointer rounded-lg border p-2.5 transition ${
        active
          ? "border-sky-500/70 bg-sky-500/5"
          : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {label} ({values.length})
        </span>
        {active && <span className="text-[10px] text-sky-400">Target</span>}
      </div>
      {values.length === 0 ? (
        <p className="mt-1.5 text-[11px] italic text-slate-500">
          {placeholder}
        </p>
      ) : (
        <ul className="mt-1.5 space-y-1.5">
          {values.map((vf, idx) => {
            const meta = resolveFieldMeta(datasets, vf.field);
            const nonNumeric =
              meta.duckdbType != null && !isNumericDuckDbType(meta.duckdbType);
            return (
              <li
                key={`${vf.field.datasetId}-${vf.field.column}-${idx}`}
                className={`space-y-1 rounded-md border p-1.5 text-[11px] ${
                  meta.missing
                    ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                    : "border-sky-500/40 bg-sky-500/15 text-sky-100"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="min-w-0 truncate">
                    <span className="mr-1 font-semibold text-sky-300">
                      {vf.aggregation.toUpperCase()}
                    </span>
                    <span className="text-slate-300">{meta.datasetName}.</span>
                    <span className="font-mono font-medium">
                      {meta.columnName}
                    </span>
                    {meta.missing && (
                      <span className="ml-1 text-[10px]">(missing)</span>
                    )}
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      aria-label={`Move ${meta.datasetName}.${meta.columnName} up`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onChange(moveListItem(values, idx, -1));
                      }}
                      className="rounded px-1 text-[10px] text-slate-300 hover:text-white disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === values.length - 1}
                      aria-label={`Move ${meta.datasetName}.${meta.columnName} down`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onChange(moveListItem(values, idx, 1));
                      }}
                      className="rounded px-1 text-[10px] text-slate-300 hover:text-white disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${meta.datasetName}.${meta.columnName} value`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onChange(values.filter((_, i) => i !== idx));
                      }}
                      className="rounded px-1 text-slate-300 hover:text-rose-300"
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {AGGREGATIONS.map((agg) => {
                    const disabled = nonNumeric && agg.value !== "count";
                    const isActive = vf.aggregation === agg.value;
                    return (
                      <button
                        key={agg.value}
                        type="button"
                        disabled={disabled}
                        onClick={(e) => {
                          e.stopPropagation();
                          const next = values.map((item, i) =>
                            i === idx
                              ? { ...item, aggregation: agg.value }
                              : item,
                          );
                          onChange(next);
                        }}
                        className={`rounded py-0.5 text-[9px] font-semibold transition ${
                          isActive
                            ? "bg-sky-600 text-white"
                            : "bg-slate-950/70 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-30"
                        }`}
                      >
                        {agg.label}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AggregationPills({
  datasets,
  fieldRef,
  value,
  onChange,
}: {
  datasets: DatasetSummary[];
  fieldRef: FieldRef | null;
  value: Aggregation;
  onChange: (agg: Aggregation) => void;
}) {
  const valueMeta = fieldRef ? resolveFieldMeta(datasets, fieldRef) : null;
  const nonNumeric =
    valueMeta?.duckdbType != null && !isNumericDuckDbType(valueMeta.duckdbType);

  return (
    <div
      role="group"
      aria-label="Aggregation"
      className="mt-2 grid grid-cols-5 gap-1"
    >
      {AGGREGATIONS.map((agg) => {
        const disabled = nonNumeric && agg.value !== "count";
        const active = value === agg.value;
        return (
          <button
            key={agg.value}
            type="button"
            disabled={disabled}
            title={
              disabled ? `${agg.label} requires a numeric field` : agg.label
            }
            onClick={(e) => {
              e.stopPropagation();
              onChange(agg.value);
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
  );
}

function SortByToggle({
  sortBy,
  onChange,
}: {
  sortBy: ChartSortBy;
  onChange: (next: ChartSortBy) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        Sort By
      </span>
      <div
        role="group"
        aria-label="Chart Sort By"
        className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5"
      >
        <button
          type="button"
          onClick={() => onChange("value")}
          className={`rounded py-1 text-[10px] font-medium ${
            sortBy === "value"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Value
        </button>
        <button
          type="button"
          onClick={() => onChange("category")}
          className={`rounded py-1 text-[10px] font-medium ${
            sortBy === "category"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Axis
        </button>
      </div>
    </div>
  );
}

function SortAndLimitControls({
  sortDirection,
  limitDraft,
  onSortDirectionChange,
  onLimitDraftChange,
  onCommitLimit,
}: {
  sortDirection: SortDirection;
  limitDraft: string;
  onSortDirectionChange: (dir: SortDirection) => void;
  onLimitDraftChange: (draft: string) => void;
  onCommitLimit: () => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Sort
        </span>
        <div
          role="group"
          aria-label="Chart Sort Direction"
          className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5"
        >
          <button
            type="button"
            onClick={() => onSortDirectionChange("desc")}
            className={`rounded py-1 text-[10px] font-medium ${
              sortDirection === "desc"
                ? "bg-sky-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            High
          </button>
          <button
            type="button"
            onClick={() => onSortDirectionChange("asc")}
            className={`rounded py-1 text-[10px] font-medium ${
              sortDirection === "asc"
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
          onChange={(e) => onLimitDraftChange(e.target.value)}
          onBlur={onCommitLimit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onCommitLimit();
            }
          }}
          className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100"
        />
      </label>
    </div>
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
