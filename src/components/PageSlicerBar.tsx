import { useEffect, useRef, useState } from "react";
import { CalculatedColumnBadge } from "./CalculatedColumnBadge";
import { SlicerControl } from "./SlicerControl";
import type {
  DatasetSummary,
  DrillThroughFilter,
  FiscalCalendar,
  PageSlicer,
  SlicerInput,
  SlicerMode,
} from "../lib/ipc";
import {
  defaultSlicerModeForType,
  isSlicerSelectionActive,
  slicerModeLabel,
} from "../lib/slicerPresets";
import { resolveFieldMeta } from "../lib/visualFields";

interface PageSlicerBarProps {
  reportId: string;
  pageId: string;
  slicers: PageSlicer[];
  datasets: DatasetSummary[];
  brokenSlicerIds: Set<string>;
  dataVersion: number;
  fiscalCalendar?: FiscalCalendar;
  drillThroughFilters?: DrillThroughFilter[];
  onSaveSlicer: (slicer: SlicerInput) => Promise<void>;
  onDeleteSlicer: (slicerId: string) => Promise<void>;
  onClearPageSlicers: () => Promise<void>;
}

export function PageSlicerBar({
  reportId,
  pageId,
  slicers,
  datasets,
  brokenSlicerIds,
  dataVersion,
  fiscalCalendar,
  drillThroughFilters = [],
  onSaveSlicer,
  onDeleteSlicer,
  onClearPageSlicers,
}: PageSlicerBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const hasActiveSlicer = slicers.some((s) =>
    isSlicerSelectionActive(s.selection),
  );

  // Close the field picker whenever the user switches Reports or Pages
  useEffect(() => {
    setPickerOpen(false);
    setSearch("");
  }, [reportId, pageId]);

  useEffect(() => {
    if (!pickerOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        pickerRef.current &&
        !pickerRef.current.contains(event.target as Node)
      ) {
        setPickerOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPickerOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [pickerOpen]);

  const handleAddFieldSlicer = async (
    datasetId: string,
    columnName: string,
    mode: SlicerMode,
  ) => {
    setAdding(true);
    try {
      await onSaveSlicer({
        id: null,
        title: columnName,
        field: { datasetId, column: columnName },
        mode,
        selection: null,
      });
      setPickerOpen(false);
      setSearch("");
    } finally {
      setAdding(false);
    }
  };

  const query = search.trim().toLowerCase();
  const filteredDatasets = datasets
    .map((ds) => ({
      dataset: ds,
      columns: ds.columns.filter((col) => {
        if (!query) return true;
        return (
          col.name.toLowerCase().includes(query) ||
          ds.name.toLowerCase().includes(query)
        );
      }),
    }))
    .filter((entry) => entry.columns.length > 0);

  return (
    <div
      role="region"
      aria-label="Page Slicer Bar"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          Slicers
        </span>

        {slicers.map((slicer) => {
          const meta = resolveFieldMeta(datasets, slicer.field);
          const siblingSlicersKey = JSON.stringify(
            slicers
              .filter((other) => other.id !== slicer.id)
              .map((other) => ({
                id: other.id,
                field: other.field,
                mode: other.mode,
                selection: other.selection ?? null,
              })),
          );
          return (
            <SlicerControl
              key={slicer.id}
              reportId={reportId}
              pageId={pageId}
              slicer={slicer}
              siblingSlicersKey={siblingSlicersKey}
              dataVersion={dataVersion}
              broken={brokenSlicerIds.has(slicer.id)}
              fieldLabel={`${meta.datasetName}.${meta.columnName}`}
              fieldDuckDbType={meta.duckdbType ?? ""}
              fiscalCalendar={fiscalCalendar}
              drillThroughFilters={drillThroughFilters}
              onSaveSlicer={onSaveSlicer}
              onDeleteSlicer={onDeleteSlicer}
            />
          );
        })}

        <div ref={pickerRef} className="relative">
          <button
            type="button"
            disabled={datasets.length === 0 || adding}
            aria-expanded={pickerOpen}
            aria-haspopup="dialog"
            onClick={() => setPickerOpen((prev) => !prev)}
            className="rounded-lg border border-dashed border-slate-700 bg-slate-950/60 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-sky-500/60 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Add Slicer
          </button>

          {pickerOpen && (
            <div
              role="dialog"
              aria-label="Add Slicer"
              className="absolute left-0 top-full z-30 mt-1.5 w-72 rounded-xl border border-slate-700 bg-slate-900 p-2.5 text-xs text-slate-200 shadow-2xl"
            >
              <input
                type="text"
                aria-label="Search Slicer fields"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Dataset or column…"
                className="mb-2 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500"
              />

              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {filteredDatasets.length === 0 ? (
                  <p className="py-3 text-center text-[11px] text-slate-400">
                    No matching columns
                  </p>
                ) : (
                  filteredDatasets.map(({ dataset, columns }) => (
                    <div key={dataset.id} className="space-y-0.5">
                      <p className="px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        {dataset.name}
                        {dataset.isDerived ? " (Derived)" : ""}
                      </p>
                      {columns.map((col) => {
                        const defaultMode = defaultSlicerModeForType(
                          col.duckdbType,
                        );
                        return (
                          <div
                            key={`${dataset.id}.${col.name}`}
                            className="flex items-center justify-between gap-1 rounded px-1.5 py-1 hover:bg-slate-800/70"
                          >
                            <button
                              type="button"
                              disabled={adding}
                              aria-label={`${col.name} (${slicerModeLabel(defaultMode)})`}
                              onClick={() =>
                                void handleAddFieldSlicer(
                                  dataset.id,
                                  col.name,
                                  defaultMode,
                                )
                              }
                              className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[11px] text-slate-100">
                                {col.isCalculated && <CalculatedColumnBadge />}
                                <span className="truncate">{col.name}</span>
                              </span>
                              <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                {slicerModeLabel(defaultMode)}
                              </span>
                            </button>
                            {defaultMode === "numericRange" && (
                              <button
                                type="button"
                                disabled={adding}
                                title={`Add ${col.name} as Categorical Slicer`}
                                onClick={() =>
                                  void handleAddFieldSlicer(
                                    dataset.id,
                                    col.name,
                                    "categorical",
                                  )
                                }
                                className="shrink-0 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/60 hover:text-sky-200"
                              >
                                List
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {hasActiveSlicer && (
        <button
          type="button"
          onClick={() => void onClearPageSlicers()}
          className="shrink-0 rounded-md border border-sky-400/40 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20"
        >
          Clear Slicers
        </button>
      )}
    </div>
  );
}
