import type { DrillThroughStackEntry } from "../lib/drillThrough";

interface DrillThroughBannerProps {
  stack: DrillThroughStackEntry[];
  onBack: () => void;
  onRemoveFilter: (filterEntryId: string) => void;
  onClearDrillThrough: () => void;
}

export function DrillThroughBanner({
  stack,
  onBack,
  onRemoveFilter,
  onClearDrillThrough,
}: DrillThroughBannerProps) {
  if (stack.length === 0) return null;
  const current = stack[stack.length - 1];
  const breadcrumb =
    stack.length > 1
      ? stack.map((entry) => entry.sourcePageName).join(" › ")
      : null;

  return (
    <div
      role="region"
      aria-label="Active drill-through"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-md border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-100 hover:bg-amber-500/30"
        >
          ← Back to {current.sourcePageName}
        </button>

        {breadcrumb && (
          <span
            aria-label="Drill-through path"
            className="text-[11px] text-amber-300/80"
          >
            ({breadcrumb})
          </span>
        )}

        <span className="font-semibold text-amber-300">Drill-Through:</span>

        {current.filters.length === 0 ? (
          <span className="italic text-amber-200/75">
            All carried filters removed
          </span>
        ) : (
          current.filters.map((entry) => (
            <span
              key={entry.id}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] ${
                entry.isPrimary
                  ? "border-amber-400/70 bg-amber-500/25 font-medium text-amber-50"
                  : "border-amber-400/40 bg-amber-500/15 text-amber-100"
              }`}
            >
              <span>{entry.label}</span>
              <button
                type="button"
                aria-label={`Remove drill-through filter ${entry.label}`}
                onClick={() => onRemoveFilter(entry.id)}
                className="rounded-full px-1 text-amber-200 hover:bg-amber-400/25 hover:text-white"
              >
                ×
              </button>
            </span>
          ))
        )}
      </div>

      <button
        type="button"
        onClick={onClearDrillThrough}
        className="shrink-0 rounded-md border border-amber-400/40 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-500/20"
      >
        Clear drill-through
      </button>
    </div>
  );
}
