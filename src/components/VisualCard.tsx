import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { BarChartVisual } from "./BarChartVisual";
import { KpiCardVisual } from "./KpiCardVisual";
import { MatrixVisual } from "./MatrixVisual";
import { ScatterVisual } from "./ScatterVisual";
import {
  SeriesChartVisual,
  type SeriesVisualKind,
} from "./SeriesChartVisual";
import { TableVisual } from "./TableVisual";
import {
  queryVisual,
  type CrossFilter,
  type DatasetSummary,
  type DrillThroughFilter,
  type FieldRef,
  type GridLayout,
  type Measure,
  type Visual,
  type VisualData,
} from "../lib/ipc";
import type { DatumContext } from "../lib/drillThrough";
import {
  dateGranularityLabel,
  formatVisualFilterSummary,
  getVisualKindMeta,
  isCrossFilterValidForVisual,
  isVisualFilterActive,
  resolvedDateGranularityLabel,
  resolveFieldMeta,
} from "../lib/visualFields";
import type { VisualSnapshotSource } from "../lib/pageSnapshotCompositor";
import { captureEChartsDataUrl } from "../lib/useECharts";

interface VisualCardProps {
  reportId: string;
  pageId: string;
  visual: Visual;
  index: number;
  totalCount: number;
  selected: boolean;
  datasets?: DatasetSummary[];
  measures?: Measure[];
  dataVersion: number;
  pageFilters: CrossFilter[];
  drillThroughFilters?: DrillThroughFilter[];
  pageSlicersKey?: string;
  hasActivePageSlicers?: boolean;
  onSelect: (visualId: string) => void;
  onMove: (fromIndex: number, toIndex: number) => void;
  onResize: (visual: Visual, nextLayout: GridLayout) => void;
  onSortTable: (visual: Visual, field: FieldRef) => void;
  onDuplicate?: (visualId: string) => void;
  onDelete: (visualId: string) => void;
  onToggleCrossFilter: (filter: CrossFilter) => void;
  onDatumContextMenu?: (
    datum: DatumContext,
    clientX: number,
    clientY: number,
  ) => boolean;
  onExportCsv?: (visual: Visual) => void;
  onExportXlsx?: (visual: Visual) => void;
  exporting?: boolean;
  snapshotSourcesRef?: MutableRefObject<Map<string, VisualSnapshotSource>>;
  dragging?: boolean;
  dropTarget?: boolean;
  isVisualDragActive?: boolean;
  onDragStartVisual?: (index: number) => void;
  onDragOverVisual?: (index: number) => void;
  onDropVisual?: (index: number) => void;
  onDragEndVisual?: () => void;
}

const COL_SPAN_CLASS: Record<number, string> = {
  3: "col-span-12 lg:col-span-3",
  4: "col-span-12 lg:col-span-4",
  5: "col-span-12 lg:col-span-5",
  6: "col-span-12 lg:col-span-6",
  7: "col-span-12 lg:col-span-7",
  8: "col-span-12 lg:col-span-8",
  9: "col-span-12 lg:col-span-9",
  10: "col-span-12 lg:col-span-10",
  11: "col-span-12 lg:col-span-11",
  12: "col-span-12",
};

const WIDTH_CYCLE = [4, 6, 8, 12];
const ROW_SPAN_CLASS: Record<number, string> = {
  1: "row-span-1",
  2: "row-span-2",
  3: "row-span-3",
};
// Matches ReportView's `auto-rows-[20rem] gap-4` grid track (320px row + 16px gap).
const GRID_ROW_STEP_PX = 336;

function isSeriesVisualKind(kind: Visual["config"]["kind"]): kind is SeriesVisualKind {
  return (
    kind === "clusteredColumn" ||
    kind === "stackedColumn" ||
    kind === "clusteredBar" ||
    kind === "stackedBar" ||
    kind === "line" ||
    kind === "area" ||
    kind === "combo" ||
    kind === "pie" ||
    kind === "donut" ||
    kind === "funnel" ||
    kind === "treemap"
  );
}

export function VisualCard({
  reportId,
  pageId,
  visual,
  index,
  totalCount,
  selected,
  datasets,
  measures,
  dataVersion,
  pageFilters,
  drillThroughFilters = [],
  pageSlicersKey = "",
  hasActivePageSlicers = false,
  onSelect,
  onMove,
  onResize,
  onSortTable,
  onDuplicate,
  onDelete,
  onToggleCrossFilter,
  onDatumContextMenu,
  onExportCsv,
  onExportXlsx,
  exporting = false,
  snapshotSourcesRef,
  dragging = false,
  dropTarget = false,
  isVisualDragActive = false,
  onDragStartVisual,
  onDragOverVisual,
  onDropVisual,
  onDragEndVisual,
}: VisualCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const [resizeDraft, setResizeDraft] = useState<GridLayout | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const rawSiblingFilters = pageFilters.filter(
    (f) => f.sourceVisualId !== visual.id,
  );
  const siblingFiltersKey = JSON.stringify(rawSiblingFilters);
  const siblingFilters = useMemo(
    () => JSON.parse(siblingFiltersKey) as CrossFilter[],
    [siblingFiltersKey],
  );
  const drillThroughFiltersKey = JSON.stringify(drillThroughFilters);
  const stableDrillThroughFilters = useMemo(
    () => JSON.parse(drillThroughFiltersKey) as DrillThroughFilter[],
    [drillThroughFiltersKey],
  );
  const ownFilter = useMemo(() => {
    const match = pageFilters.find((f) => f.sourceVisualId === visual.id);
    if (!match) return null;
    return isCrossFilterValidForVisual(visual.config, match.field)
      ? match
      : null;
  }, [pageFilters, visual.id, visual.config]);

  const configKey = JSON.stringify(visual.config);
  const visualFiltersKey = JSON.stringify(visual.filters ?? []);
  const queryScopeKey = `${reportId}|${pageId}|${visual.id}|${configKey}|${visualFiltersKey}|${siblingFiltersKey}|${drillThroughFiltersKey}|${pageSlicersKey}|${dataVersion}`;
  const activeVisualFilters = useMemo(
    () => (visual.filters ?? []).filter(isVisualFilterActive),
    [visual.filters],
  );
  const activeVisualFilterCount = activeVisualFilters.length;
  const hasExternalFilters =
    siblingFilters.length > 0 ||
    hasActivePageSlicers ||
    stableDrillThroughFilters.length > 0;

  const [offsetState, setOffsetState] = useState<{
    scope: string;
    offset: number;
  }>({ scope: queryScopeKey, offset: 0 });
  const effectiveOffset =
    offsetState.scope === queryScopeKey ? offsetState.offset : 0;

  const [data, setData] = useState<VisualData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const appliedFilterCount =
    data && data.kind !== "incomplete" ? (data.appliedFilterCount ?? 0) : 0;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    queryVisual(
      reportId,
      pageId,
      visual.id,
      effectiveOffset,
      siblingFilters,
      stableDrillThroughFilters,
    )
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err: unknown) => {
        if (active) {
          setData(null);
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [
    reportId,
    pageId,
    visual.id,
    queryScopeKey,
    effectiveOffset,
    siblingFilters,
    stableDrillThroughFilters,
  ]);

  useEffect(() => {
    if (!snapshotSourcesRef) return;
    const registry = snapshotSourcesRef.current;
    registry.set(visual.id, {
      visual,
      data,
      error,
      getChartDataUrl: () => captureEChartsDataUrl(cardRef.current),
    });
    return () => {
      registry.delete(visual.id);
    };
  }, [snapshotSourcesRef, visual, data, error]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const effectiveLayout = resizeDraft ?? visual.layout;
  const spanClass =
    COL_SPAN_CLASS[effectiveLayout.colSpan] ?? COL_SPAN_CLASS[6];
  const rowSpanClass =
    ROW_SPAN_CLASS[effectiveLayout.rowSpan] ?? ROW_SPAN_CLASS[1];
  const kindMeta = getVisualKindMeta(visual.config.kind);

  const cycleWidth = (e: React.MouseEvent) => {
    e.stopPropagation();
    const idx = WIDTH_CYCLE.indexOf(visual.layout.colSpan);
    const nextSpan = WIDTH_CYCLE[(idx + 1) % WIDTH_CYCLE.length];
    onResize(visual, { ...visual.layout, colSpan: nextSpan });
  };

  const toggleHeight = (e: React.MouseEvent) => {
    e.stopPropagation();
    const nextRows = (visual.layout.rowSpan % 3) + 1;
    onResize(visual, { ...visual.layout, rowSpan: nextRows });
  };

  const startEdgeResize = (
    axis: "col" | "row",
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    resizeCleanupRef.current?.();

    const activePointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const startCol = visual.layout.colSpan;
    const startRow = visual.layout.rowSpan;
    const gridEl = cardRef.current?.closest<HTMLElement>(
      '[data-testid="page-grid"]',
    );
    const gridWidth = gridEl?.getBoundingClientRect().width ?? 0;
    const colStepPx = gridWidth > 120 ? gridWidth / 12 : 96;

    let latest: GridLayout = { colSpan: startCol, rowSpan: startRow };
    setResizeDraft(latest);

    const handleMove = (ev: PointerEvent) => {
      if (ev.pointerId !== activePointerId) return;
      if (axis === "col") {
        const deltaCols = Math.round((ev.clientX - startX) / colStepPx);
        const nextCol = Math.min(12, Math.max(3, startCol + deltaCols));
        if (nextCol !== latest.colSpan) {
          latest = { ...latest, colSpan: nextCol };
          setResizeDraft(latest);
        }
      } else {
        const deltaRows = Math.round((ev.clientY - startY) / GRID_ROW_STEP_PX);
        const nextRow = Math.min(3, Math.max(1, startRow + deltaRows));
        if (nextRow !== latest.rowSpan) {
          latest = { ...latest, rowSpan: nextRow };
          setResizeDraft(latest);
        }
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("blur", handleCancel);
      resizeCleanupRef.current = null;
    };

    const handleUp = (ev: PointerEvent) => {
      if (ev.pointerId !== activePointerId) return;
      cleanup();
      setResizeDraft(null);
      if (latest.colSpan !== startCol || latest.rowSpan !== startRow) {
        onResize(visual, latest);
      }
    };

    const handleCancel = () => {
      cleanup();
      setResizeDraft(null);
    };

    resizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("blur", handleCancel);
  };

  return (
    <article
      ref={cardRef}
      onClick={() => onSelect(visual.id)}
      onDragOver={(e) => {
        if (!onDragOverVisual || !isVisualDragActive) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragOverVisual(index);
      }}
      onDrop={(e) => {
        if (!onDropVisual || !isVisualDragActive) return;
        e.preventDefault();
        onDropVisual(index);
      }}
      onDragEnd={() => onDragEndVisual?.()}
      data-selected={selected ? "true" : "false"}
      className={`${spanClass} ${rowSpanClass} relative flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border bg-slate-900/60 transition ${
        dragging
          ? "opacity-50"
          : dropTarget
            ? "border-sky-400 ring-2 ring-sky-400/60"
            : selected
              ? "border-sky-500 ring-1 ring-sky-500/40"
              : "border-slate-800 hover:border-slate-700"
      }`}
    >
      <header
        draggable={Boolean(onDragStartVisual)}
        onDragStart={(e) => {
          if (!onDragStartVisual) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", visual.id);
          onDragStartVisual(index);
        }}
        className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-slate-800 px-3 py-2"
      >
        <div className="flex min-w-[8rem] flex-1 items-center gap-1.5 overflow-hidden">
          {onDragStartVisual && (
            <span
              title="Drag to reorder Visual"
              aria-hidden="true"
              className="shrink-0 cursor-grab select-none text-[11px] text-slate-500 hover:text-slate-300 active:cursor-grabbing"
            >
              ⋮⋮
            </span>
          )}
          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
            {kindMeta.shortBadge}
          </span>
          <h4 className="truncate text-xs font-semibold text-slate-100">
            {visual.title}
          </h4>
          {ownFilter && (
            <span className="shrink-0 rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
              Filtering
            </span>
          )}
          {activeVisualFilterCount > 0 && (
            <span
              title={activeVisualFilters
                .map((f) => {
                  const gran = datasets
                    ? resolvedDateGranularityLabel(
                        resolveFieldMeta(datasets, f.field),
                        f.field,
                      )
                    : dateGranularityLabel(f.field.dateGranularity);
                  const colLabel = gran
                    ? `${f.field.column} (${gran})`
                    : f.field.column;
                  return `${colLabel}: ${formatVisualFilterSummary(f, datasets, measures)}`;
                })
                .join("; ")}
              className="shrink-0 rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-200"
            >
              {activeVisualFilterCount}{" "}
              {activeVisualFilterCount === 1 ? "Visual Filter" : "Visual Filters"}
            </span>
          )}
          {appliedFilterCount > 0 &&
            (hasExternalFilters ||
              appliedFilterCount > activeVisualFilterCount) && (
              <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                Filtered
              </span>
            )}
        </div>

        <div className="ml-auto flex min-w-0 flex-wrap items-center gap-1 text-[11px]">
          {onExportCsv && (
            <button
              type="button"
              title={`Export ${visual.title} to CSV`}
              aria-label={`Export ${visual.title} to CSV`}
              disabled={exporting || !data || data.kind === "incomplete"}
              onClick={(e) => {
                e.stopPropagation();
                onExportCsv(visual);
              }}
              className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:border-sky-500/60 hover:bg-slate-800 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-30"
            >
              CSV
            </button>
          )}
          {onExportXlsx && (
            <button
              type="button"
              title={`Export ${visual.title} to Excel`}
              aria-label={`Export ${visual.title} to Excel`}
              disabled={exporting || !data || data.kind === "incomplete"}
              onClick={(e) => {
                e.stopPropagation();
                onExportXlsx(visual);
              }}
              className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:border-emerald-500/60 hover:bg-slate-800 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-30"
            >
              XLSX
            </button>
          )}
          <button
            type="button"
            title="Move left"
            aria-label={`Move ${visual.title} left`}
            disabled={index === 0}
            onClick={(e) => {
              e.stopPropagation();
              onMove(index, index - 1);
            }}
            className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
          >
            ←
          </button>
          <button
            type="button"
            title="Move right"
            aria-label={`Move ${visual.title} right`}
            disabled={index === totalCount - 1}
            onClick={(e) => {
              e.stopPropagation();
              onMove(index, index + 1);
            }}
            className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-30"
          >
            →
          </button>
          {onDuplicate && (
            <button
              type="button"
              title={`Duplicate ${visual.title}`}
              aria-label={`Duplicate ${visual.title}`}
              onClick={(e) => {
                e.stopPropagation();
                onDuplicate(visual.id);
              }}
              className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 hover:border-sky-500/60 hover:bg-slate-800 hover:text-sky-200"
            >
              Dup
            </button>
          )}
          <button
            type="button"
            title="Cycle grid width"
            aria-label={`Resize ${visual.title} width`}
            onClick={cycleWidth}
            className="rounded border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800"
          >
            {effectiveLayout.colSpan}/12
          </button>
          <button
            type="button"
            title="Cycle height (1×–3×)"
            aria-label={`Resize ${visual.title} height`}
            onClick={toggleHeight}
            className="rounded border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 hover:bg-slate-800"
          >
            {effectiveLayout.rowSpan}×
          </button>
          <button
            type="button"
            title={`Remove ${visual.title}`}
            aria-label={`Remove ${visual.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(visual.id);
            }}
            className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
          >
            ×
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {error ? (
          <div
            role="alert"
            className="m-3 flex flex-1 flex-col items-center justify-center rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-center text-xs text-amber-200"
          >
            <p className="font-semibold">Unable to render Visual</p>
            <p className="mt-1 text-[11px] text-amber-200/90">{error}</p>
          </div>
        ) : loading && !data ? (
          <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
            Querying DuckDB…
          </div>
        ) : data?.kind === "incomplete" ? (
          <div className="m-3 flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-slate-700 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
            <p className="font-medium text-slate-300">Configure this Visual</p>
            <p className="mt-1 max-w-xs text-[11px] text-slate-400">
              {data.message}
            </p>
          </div>
        ) : data?.kind === "table" && visual.config.kind === "table" ? (
          <TableVisual
            columns={data.columns}
            rows={data.rows}
            totals={data.totals ?? null}
            totalRows={data.totalRows}
            offset={data.offset}
            limit={data.limit}
            sortBy={visual.config.sortBy}
            sortDirection={visual.config.sortDirection}
            loading={loading}
            activeSelection={
              ownFilter
                ? { field: ownFilter.field, value: ownFilter.value }
                : null
            }
            onSortChange={(field) => onSortTable(visual, field)}
            onPageChange={(nextOffset) =>
              setOffsetState({ scope: queryScopeKey, offset: nextOffset })
            }
            onCellFilterClick={(field, value) =>
              onToggleCrossFilter({
                sourceVisualId: visual.id,
                field,
                value,
              })
            }
            onCellContextMenu={
              onDatumContextMenu
                ? (field, value, clientX, clientY) =>
                    onDatumContextMenu(
                      { sourceVisualId: visual.id, field, value },
                      clientX,
                      clientY,
                    )
                : undefined
            }
          />
        ) : data?.kind === "barChart" && visual.config.kind === "barChart" ? (
          <BarChartVisual
            dimensionLabel={data.dimensionLabel}
            valueLabel={data.valueLabel}
            categories={data.categories}
            values={data.values}
            numberFormat={data.numberFormat ?? null}
            decimals={data.decimals ?? null}
            activeSelection={ownFilter ? { value: ownFilter.value } : null}
            onBarClick={(value) => {
              if (
                visual.config.kind !== "barChart" ||
                !visual.config.dimension
              ) {
                return;
              }
              onToggleCrossFilter({
                sourceVisualId: visual.id,
                field: visual.config.dimension,
                value,
              });
            }}
            onBarContextMenu={
              onDatumContextMenu
                ? (value, clientX, clientY) => {
                    if (
                      visual.config.kind !== "barChart" ||
                      !visual.config.dimension
                    ) {
                      return false;
                    }
                    return onDatumContextMenu(
                      {
                        sourceVisualId: visual.id,
                        field: visual.config.dimension,
                        value,
                      },
                      clientX,
                      clientY,
                    );
                  }
                : undefined
            }
          />
        ) : data?.kind === "seriesChart" &&
          isSeriesVisualKind(visual.config.kind) ? (
          <SeriesChartVisual
            visualKind={visual.config.kind}
            dimensionLabel={data.dimensionLabel}
            legendLabel={data.legendLabel}
            valueLabels={data.valueLabels}
            secondaryValueLabels={data.secondaryValueLabels}
            categories={data.categories}
            series={data.series}
            activeSelection={ownFilter ? { value: ownFilter.value } : null}
            onCategoryClick={(value) => {
              if (!("dimension" in visual.config) || !visual.config.dimension) {
                return;
              }
              onToggleCrossFilter({
                sourceVisualId: visual.id,
                field: visual.config.dimension,
                value,
              });
            }}
            onCategoryContextMenu={
              onDatumContextMenu
                ? (value, clientX, clientY) => {
                    if (
                      !("dimension" in visual.config) ||
                      !visual.config.dimension
                    ) {
                      return false;
                    }
                    return onDatumContextMenu(
                      {
                        sourceVisualId: visual.id,
                        field: visual.config.dimension,
                        value,
                      },
                      clientX,
                      clientY,
                    );
                  }
                : undefined
            }
          />
        ) : data?.kind === "kpiCard" && visual.config.kind === "kpiCard" ? (
          <KpiCardVisual
            valueLabel={data.valueLabel}
            value={data.value}
            recordCount={data.recordCount}
            format={data.format}
            decimals={data.decimals}
            prefix={data.prefix}
            suffix={data.suffix}
          />
        ) : data?.kind === "scatter" && visual.config.kind === "scatter" ? (
          <ScatterVisual
            xLabel={data.xLabel}
            yLabel={data.yLabel}
            sizeLabel={data.sizeLabel}
            detailLabel={data.detailLabel}
            legendLabel={data.legendLabel}
            series={data.series}
            xFormat={data.xFormat ?? null}
            xDecimals={data.xDecimals ?? null}
            yFormat={data.yFormat ?? null}
            yDecimals={data.yDecimals ?? null}
            sizeFormat={data.sizeFormat ?? null}
            sizeDecimals={data.sizeDecimals ?? null}
            activeSelection={ownFilter ? { value: ownFilter.value } : null}
            onPointClick={
              visual.config.detail || visual.config.legend
                ? (value) => {
                    if (visual.config.kind !== "scatter") return;
                    const filterField =
                      visual.config.detail ?? visual.config.legend;
                    if (!filterField) return;
                    onToggleCrossFilter({
                      sourceVisualId: visual.id,
                      field: filterField,
                      value,
                    });
                  }
                : undefined
            }
            onPointContextMenu={
              onDatumContextMenu &&
              (visual.config.detail || visual.config.legend)
                ? (value, clientX, clientY) => {
                    if (visual.config.kind !== "scatter") return false;
                    const filterField =
                      visual.config.detail ?? visual.config.legend;
                    if (!filterField) return false;
                    return onDatumContextMenu(
                      {
                        sourceVisualId: visual.id,
                        field: filterField,
                        value,
                      },
                      clientX,
                      clientY,
                    );
                  }
                : undefined
            }
          />
        ) : data?.kind === "matrix" && visual.config.kind === "matrix" ? (
          <MatrixVisual
            rowFields={visual.config.rows}
            columnFields={visual.config.columns}
            rowLabels={data.rowLabels}
            columnLabels={data.columnLabels}
            valueSpecs={data.valueSpecs}
            columnKeys={data.columnKeys}
            rows={data.rows}
            columnTotals={data.columnTotals}
            grandTotals={data.grandTotals}
            totalRowGroups={data.totalRowGroups}
            totalColumnGroups={data.totalColumnGroups}
            showRowTotals={data.showRowTotals}
            showColumnTotals={data.showColumnTotals}
            activeSelection={
              ownFilter
                ? { field: ownFilter.field, value: ownFilter.value }
                : null
            }
            onCellFilterClick={(field, value) =>
              onToggleCrossFilter({
                sourceVisualId: visual.id,
                field,
                value,
              })
            }
            onCellContextMenu={
              onDatumContextMenu
                ? (field, value, clientX, clientY) =>
                    onDatumContextMenu(
                      { sourceVisualId: visual.id, field, value },
                      clientX,
                      clientY,
                    )
                : undefined
            }
          />
        ) : null}
      </div>

      {/* Interactive right-edge (colSpan) & bottom-edge (rowSpan) snap resize handles */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Drag to resize ${visual.title} width`}
        data-testid={`resize-col-handle-${visual.id}`}
        onPointerDown={(e) => startEdgeResize("col", e)}
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-2 right-0 top-10 w-1.5 cursor-ew-resize rounded-l transition hover:bg-sky-400/50"
      />
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={`Drag to resize ${visual.title} height`}
        data-testid={`resize-row-handle-${visual.id}`}
        onPointerDown={(e) => startEdgeResize("row", e)}
        onClick={(e) => e.stopPropagation()}
        className="absolute bottom-0 left-2 right-2 h-1.5 cursor-ns-resize rounded-t transition hover:bg-sky-400/50"
      />
    </article>
  );
}
