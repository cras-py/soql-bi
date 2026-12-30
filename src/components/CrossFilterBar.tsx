import { useEffect, useRef, useState } from "react";
import type { CrossFilter, DatasetSummary, Page, Report } from "../lib/ipc";
import {
  findEligibleDrillThroughTargets,
  type DatumContext,
} from "../lib/drillThrough";
import {
  resolvedDateGranularityLabel,
  resolveFieldMeta,
} from "../lib/visualFields";

interface CrossFilterBarProps {
  activeReport: Report;
  activePage: Page;
  filters: CrossFilter[];
  datasets: DatasetSummary[];
  onRemoveFilter: (sourceVisualId: string) => void;
  onClearFilters: () => void;
  onTriggerDrillThrough: (datum: DatumContext, targetPage: Page) => void;
}

export function CrossFilterBar({
  activeReport,
  activePage,
  filters,
  datasets,
  onRemoveFilter,
  onClearFilters,
  onTriggerDrillThrough,
}: CrossFilterBarProps) {
  const [openMenuVisualId, setOpenMenuVisualId] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const filtersKey = JSON.stringify(filters);

  // Dismiss any open multi-target dropdown when filters, Page, or Report change.
  useEffect(() => {
    setOpenMenuVisualId(null);
  }, [activeReport.id, activePage.id, filtersKey]);

  // Dismiss on outside click or Escape.
  useEffect(() => {
    if (!openMenuVisualId) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(event.target as Node)) {
        setOpenMenuVisualId(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenMenuVisualId(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenuVisualId]);

  if (filters.length === 0) return null;

  return (
    <div
      ref={barRef}
      role="region"
      aria-label="Active cross-filters"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-semibold text-sky-300">Cross-filters:</span>
        {filters.map((filter) => {
          const meta = resolveFieldMeta(datasets, filter.field);
          const granLabel = resolvedDateGranularityLabel(meta, filter.field);
          const fieldDisplay = granLabel
            ? `${meta.columnName} (${granLabel})`
            : meta.columnName;
          const valLabel = filter.value ?? "(Blank)";
          const pillLabel = `${meta.datasetName}.${fieldDisplay} = ${valLabel}`;
          const drillTargets = findEligibleDrillThroughTargets(
            activeReport,
            activePage.id,
            filter.field,
          );
          const menuOpen = openMenuVisualId === filter.sourceVisualId;

          return (
            <span
              key={filter.sourceVisualId}
              className="relative inline-flex items-center gap-1.5 rounded-full border border-sky-400/50 bg-sky-500/20 px-2.5 py-0.5 text-[11px] text-sky-100"
            >
              <span>
                <span className="text-sky-300">{meta.datasetName}.</span>
                <span className="font-mono">{fieldDisplay}</span>
                {" = "}
                <span className="font-semibold">{valLabel}</span>
              </span>
              {drillTargets.length === 1 && (
                <button
                  type="button"
                  title={`Drill through → ${drillTargets[0].name}`}
                  aria-label={`Drill through to ${drillTargets[0].name}`}
                  onClick={() =>
                    onTriggerDrillThrough(
                      {
                        sourceVisualId: filter.sourceVisualId,
                        field: filter.field,
                        value: filter.value,
                      },
                      drillTargets[0],
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-500/20 px-2 py-0 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/35"
                >
                  <span>Drill through</span>
                  <svg
                    viewBox="0 0 12 12"
                    width="9"
                    height="9"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 9L9 3M4.5 3H9v4.5" />
                  </svg>
                </button>
              )}
              {drillTargets.length > 1 && (
                <span className="relative inline-flex">
                  <button
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-label={`Drill through options for ${pillLabel}`}
                    onClick={() =>
                      setOpenMenuVisualId((prev) =>
                        prev === filter.sourceVisualId
                          ? null
                          : filter.sourceVisualId,
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-amber-400/60 bg-amber-500/20 px-2 py-0 text-[10px] font-semibold text-amber-100 hover:bg-amber-500/35"
                  >
                    <span>Drill through</span>
                    <svg
                      viewBox="0 0 12 12"
                      width="9"
                      height="9"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 9L9 3M4.5 3H9v4.5" />
                    </svg>
                  </button>
                  {menuOpen && (
                    <div
                      role="menu"
                      aria-label="Drill-through target Pages"
                      className="absolute left-0 top-full z-40 mt-1.5 min-w-48 rounded-lg border border-slate-700 bg-slate-900 p-1 text-xs shadow-2xl"
                    >
                      {drillTargets.map((target) => (
                        <button
                          key={target.id}
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setOpenMenuVisualId(null);
                            onTriggerDrillThrough(
                              {
                                sourceVisualId: filter.sourceVisualId,
                                field: filter.field,
                                value: filter.value,
                              },
                              target,
                            );
                          }}
                          className="block w-full rounded px-2.5 py-1.5 text-left text-xs font-medium text-amber-100 hover:bg-amber-500/20"
                        >
                          Drill through → {target.name}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )}
              <button
                type="button"
                aria-label={`Remove filter ${pillLabel}`}
                onClick={() => onRemoveFilter(filter.sourceVisualId)}
                className="rounded-full px-1 text-sky-200 hover:bg-sky-400/20 hover:text-white"
              >
                ×
              </button>
            </span>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onClearFilters}
        className="shrink-0 rounded-md border border-sky-400/40 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20"
      >
        Clear all filters
      </button>
    </div>
  );
}
