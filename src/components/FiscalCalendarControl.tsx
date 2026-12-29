import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_FISCAL_CALENDAR,
  type FiscalCalendar,
  type FiscalYearNaming,
} from "../lib/ipc";
import {
  formatFiscalCalendarBadge,
  formatFiscalYearPreview,
  MONTH_FULL_NAMES,
} from "../lib/fiscalCalendar";

interface FiscalCalendarControlProps {
  fiscalCalendar: FiscalCalendar;
  onSaveFiscalCalendar: (calendar: FiscalCalendar) => Promise<void>;
}

export function FiscalCalendarControl({
  fiscalCalendar,
  onSaveFiscalCalendar,
}: FiscalCalendarControlProps) {
  const [open, setOpen] = useState(false);
  const [startMonth, setStartMonth] = useState(fiscalCalendar.startMonth);
  const [yearNaming, setYearNaming] = useState<FiscalYearNaming>(
    fiscalCalendar.yearNaming,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setStartMonth(fiscalCalendar.startMonth);
    setYearNaming(fiscalCalendar.yearNaming);
  }, [fiscalCalendar.startMonth, fiscalCalendar.yearNaming]);

  const closePopover = () => {
    setStartMonth(fiscalCalendar.startMonth);
    setYearNaming(fiscalCalendar.yearNaming);
    setError(null);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        closePopover();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closePopover();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fiscalCalendar.startMonth, fiscalCalendar.yearNaming]);

  const draft: FiscalCalendar = {
    startMonth,
    yearNaming: startMonth === 1 ? "endingYear" : yearNaming,
  };
  const preview = formatFiscalYearPreview(draft);
  const isCustom = fiscalCalendar.startMonth !== 1;
  const dirty =
    draft.startMonth !== fiscalCalendar.startMonth ||
    draft.yearNaming !== fiscalCalendar.yearNaming;

  const commit = async (next: FiscalCalendar) => {
    setSaving(true);
    setError(null);
    try {
      await onSaveFiscalCalendar(next);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Configure Fiscal Calendar"
        title="Workbook Fiscal Calendar settings"
        onClick={() => {
          if (open) {
            closePopover();
          } else {
            setStartMonth(fiscalCalendar.startMonth);
            setYearNaming(fiscalCalendar.yearNaming);
            setError(null);
            setOpen(true);
          }
        }}
        className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
          isCustom
            ? "border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
            : "border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
        }`}
      >
        {formatFiscalCalendarBadge(fiscalCalendar)}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Fiscal Calendar settings"
          className="absolute right-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-slate-700 bg-slate-900 p-3.5 text-xs text-slate-200 shadow-2xl"
        >
          <div className="mb-2.5">
            <h3 className="font-semibold text-slate-100">Fiscal Calendar</h3>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Applies to Fiscal Year / Fiscal Quarter date groupings and fiscal
              Slicer presets across this Workbook.
            </p>
          </div>

          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-slate-300">
                Fiscal Year Start Month
              </span>
              <select
                aria-label="Fiscal Year Start Month"
                value={startMonth}
                onChange={(e) => {
                  const nextMonth = Number(e.target.value);
                  setStartMonth(nextMonth);
                  if (nextMonth === 1) {
                    setYearNaming("endingYear");
                  }
                }}
                className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                {MONTH_FULL_NAMES.map((name, idx) => (
                  <option key={name} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1">
              <span className="text-[11px] font-medium text-slate-300">
                Fiscal Year Naming
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={startMonth === 1}
                  aria-pressed={yearNaming === "endingYear"}
                  onClick={() => setYearNaming("endingYear")}
                  className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    yearNaming === "endingYear"
                      ? "border-sky-500/60 bg-sky-500/20 text-sky-100"
                      : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  Ending Year
                </button>
                <button
                  type="button"
                  disabled={startMonth === 1}
                  aria-pressed={yearNaming === "startingYear"}
                  onClick={() => setYearNaming("startingYear")}
                  className={`rounded-md border px-2 py-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    yearNaming === "startingYear"
                      ? "border-sky-500/60 bg-sky-500/20 text-sky-100"
                      : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  Starting Year
                </button>
              </div>
              {startMonth === 1 && (
                <p className="text-[10px] text-slate-500">
                  January-start years match the calendar year under both naming
                  conventions.
                </p>
              )}
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
              <div className="font-mono text-[11px] font-medium text-sky-200">
                {preview.label}
              </div>
              <div className="mt-1 text-[10px] text-slate-400">
                {preview.quarters}
              </div>
            </div>

            {error && (
              <p
                role="alert"
                className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200"
              >
                {error}
              </p>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={saving || !isCustom}
                onClick={() => void commit(DEFAULT_FISCAL_CALENDAR)}
                className="rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Reset to Jan
              </button>
              <button
                type="button"
                disabled={saving || !dirty}
                onClick={() => void commit(draft)}
                className="rounded-md bg-sky-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {saving ? "Applying…" : "Apply"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
