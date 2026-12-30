import { useEffect, useRef, useState } from "react";
import { CalculatedColumnBadge } from "./CalculatedColumnBadge";
import type { DatasetSummary, FieldRef, Page } from "../lib/ipc";
import { fieldRefMatches, resolveFieldMeta } from "../lib/visualFields";

interface PageDrillThroughPopoverProps {
  reportId: string;
  page: Page;
  datasets: DatasetSummary[];
  hasDriftWarning?: boolean;
  onUpdatePageDrillThrough: (
    drillThroughFields: FieldRef[],
    drillThroughKeepFilters: boolean,
  ) => Promise<void>;
}

export function PageDrillThroughPopover({
  reportId,
  page,
  datasets,
  hasDriftWarning = false,
  onUpdatePageDrillThrough,
}: PageDrillThroughPopoverProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const fields = page.drillThroughFields ?? [];
  const keepFilters = page.drillThroughKeepFilters ?? true;

  // Close popover when switching Reports or Pages
  useEffect(() => {
    setOpen(false);
    setSearch("");
  }, [reportId, page.id]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const commit = async (nextFields: FieldRef[], nextKeep: boolean) => {
    setSaving(true);
    try {
      await onUpdatePageDrillThrough(nextFields, nextKeep);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleField = (datasetId: string, column: string) => {
    const candidate: FieldRef = { datasetId, column };
    const exists = fields.some((f) => fieldRefMatches(f, candidate));
    const nextFields = exists
      ? fields.filter((f) => !fieldRefMatches(f, candidate))
      : [...fields, candidate];
    void commit(nextFields, keepFilters);
  };

  const handleRemoveField = (target: FieldRef) => {
    const nextFields = fields.filter((f) => !fieldRefMatches(f, target));
    void commit(nextFields, keepFilters);
  };

  const handleToggleKeepFilters = () => {
    void commit(fields, !keepFilters);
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
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Configure Drill-Through for ${page.name}`}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
          hasDriftWarning
            ? "border-amber-500/60 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
            : fields.length > 0
              ? "border-amber-400/50 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
              : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
        }`}
      >
        <span>Drill-Through</span>
        {fields.length > 0 && (
          <span className="rounded-full bg-amber-400/25 px-1.5 py-0 text-[10px] font-semibold text-amber-100">
            {fields.length}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Configure Page Drill-Through"
          className="absolute right-0 top-full z-30 mt-1.5 w-80 rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200 shadow-2xl"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div className="min-w-0">
              <p className="truncate font-semibold text-slate-100">
                Drill-Through: {page.name}
              </p>
              <p className="text-[10px] text-slate-400">
                Pick fields that can drill into this Page
              </p>
            </div>
            <button
              type="button"
              aria-label="Close Drill-Through configuration"
              onClick={() => setOpen(false)}
              className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              ×
            </button>
          </div>

          <label className="mb-2.5 flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5">
            <span>
              <span className="block font-medium text-slate-200">
                Keep all filters
              </span>
              <span className="block text-[10px] text-slate-400">
                Carry source Page Slicers &amp; cross-filters on drill-through
              </span>
            </span>
            <input
              type="checkbox"
              aria-label="Keep all filters"
              checked={keepFilters}
              disabled={saving}
              onChange={handleToggleKeepFilters}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 accent-amber-400"
            />
          </label>

          {fields.length > 0 && (
            <div className="mb-2.5 space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                Active Drill-Through Fields
              </p>
              <div className="flex flex-wrap gap-1">
                {fields.map((field) => {
                  const meta = resolveFieldMeta(datasets, field);
                  const label = `${meta.datasetName}.${meta.columnName}`;
                  return (
                    <span
                      key={`${field.datasetId}.${field.column.toLowerCase()}`}
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                        meta.missing
                          ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                          : "border-amber-400/40 bg-amber-500/10 text-amber-100"
                      }`}
                    >
                      <span className="font-mono">{label}</span>
                      {meta.missing && (
                        <span className="rounded bg-amber-500/25 px-1 text-[9px] font-semibold">
                          Missing
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={saving}
                        aria-label={`Remove Drill-Through field ${label}`}
                        onClick={() => handleRemoveField(field)}
                        className="rounded-full px-1 text-amber-200 hover:bg-amber-400/20 hover:text-white"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <input
            type="text"
            aria-label="Search Drill-Through fields"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Dataset or column…"
            className="mb-2 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500"
          />

          <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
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
                    const isSelected = fields.some((f) =>
                      fieldRefMatches(f, {
                        datasetId: dataset.id,
                        column: col.name,
                      }),
                    );
                    return (
                      <button
                        key={`${dataset.id}.${col.name}`}
                        type="button"
                        disabled={saving}
                        aria-pressed={isSelected}
                        aria-label={`${dataset.name}.${col.name}`}
                        onClick={() => handleToggleField(dataset.id, col.name)}
                        className={`flex w-full items-center justify-between gap-2 rounded px-1.5 py-1 text-left transition ${
                          isSelected
                            ? "bg-amber-500/15 text-amber-100"
                            : "hover:bg-slate-800/70 text-slate-200"
                        }`}
                      >
                        <span className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-[11px]">
                          {col.isCalculated && <CalculatedColumnBadge />}
                          <span className="truncate">{col.name}</span>
                        </span>
                        <span className="shrink-0 text-[10px] font-semibold text-amber-300">
                          {isSelected ? "✓ Added" : "+ Add"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
