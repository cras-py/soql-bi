import { useEffect, useRef, useState } from "react";
import {
  DEFAULT_FISCAL_CALENDAR,
  querySlicerOptions,
  type DrillThroughFilter,
  type FiscalCalendar,
  type PageSlicer,
  type SlicerInput,
  type SlicerMode,
  type SlicerOptions,
  type SlicerSelection,
} from "../lib/ipc";
import {
  computeRelativeDatePreset,
  FISCAL_DATE_PRESETS,
  formatSlicerSummary,
  getCategoricalSelectedCount,
  isDateDuckDbType,
  isSlicerSelectionActive,
  RELATIVE_DATE_PRESETS,
  slicerModeLabel,
  type RelativeDatePreset,
} from "../lib/slicerPresets";
import { isNumericDuckDbType } from "../lib/visualFields";

interface SlicerControlProps {
  reportId: string;
  pageId: string;
  slicer: PageSlicer;
  siblingSlicersKey: string;
  dataVersion: number;
  broken: boolean;
  fieldLabel: string;
  fieldDuckDbType?: string;
  fiscalCalendar?: FiscalCalendar;
  drillThroughFilters?: DrillThroughFilter[];
  onSaveSlicer: (slicer: SlicerInput) => Promise<void>;
  onDeleteSlicer: (slicerId: string) => Promise<void>;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function SlicerControl({
  reportId,
  pageId,
  slicer,
  siblingSlicersKey,
  dataVersion,
  broken,
  fieldLabel,
  fieldDuckDbType = "",
  fiscalCalendar = DEFAULT_FISCAL_CALENDAR,
  drillThroughFilters = [],
  onSaveSlicer,
  onDeleteSlicer,
}: SlicerControlProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [titleDraft, setTitleDraft] = useState(slicer.title);
  const [options, setOptions] = useState<SlicerOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Local draft inputs for numeric & date range controls
  const [minInput, setMinInput] = useState("");
  const [maxInput, setMaxInput] = useState("");
  const [startInput, setStartInput] = useState("");
  const [endInput, setEndInput] = useState("");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const titleCommitInFlightRef = useRef(false);
  const titleDraftRef = useRef(titleDraft);
  titleDraftRef.current = titleDraft;

  const isActive = isSlicerSelectionActive(slicer.selection);
  const summary = formatSlicerSummary(slicer);
  const catSelectedCount = getCategoricalSelectedCount(slicer.selection);

  // Reset search, draft title & error when popover closes or slicer title updates
  useEffect(() => {
    setTitleDraft(slicer.title);
    if (!open) {
      setSearch("");
      setError(null);
    }
  }, [open, slicer.title]);

  // Sync draft range inputs when opening or when slicer selection changes externally
  useEffect(() => {
    if (slicer.mode === "numericRange") {
      const sel =
        slicer.selection?.kind === "numericRange" ? slicer.selection : null;
      setMinInput(
        sel?.min !== null && sel?.min !== undefined ? String(sel.min) : "",
      );
      setMaxInput(
        sel?.max !== null && sel?.max !== undefined ? String(sel.max) : "",
      );
    } else if (slicer.mode === "dateRange") {
      const sel =
        slicer.selection?.kind === "dateRange" ? slicer.selection : null;
      setStartInput(sel?.start ?? "");
      setEndInput(sel?.end ?? "");
    }
  }, [slicer.mode, slicer.selection, open]);

  // Close on Escape or click outside (committing any pending title edit before unmount)
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        const clean = titleDraftRef.current.trim();
        if (clean && clean !== slicer.title && !titleCommitInFlightRef.current) {
          titleCommitInFlightRef.current = true;
          void onSaveSlicer({
            id: slicer.id,
            title: clean,
            field: slicer.field,
            mode: slicer.mode,
            selection: slicer.selection,
          })
            .catch(() => {})
            .finally(() => {
              titleCommitInFlightRef.current = false;
            });
        }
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
  }, [open, onSaveSlicer, slicer]);

  const drillThroughFiltersKey = JSON.stringify(drillThroughFilters);

  // Fetch cascading domain options when popover is open
  useEffect(() => {
    if (!open || broken) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    const searchArg =
      slicer.mode === "categorical" && search.trim().length > 0
        ? search.trim()
        : null;
    const parsedDtFilters = JSON.parse(
      drillThroughFiltersKey,
    ) as DrillThroughFilter[];

    querySlicerOptions(
      reportId,
      pageId,
      slicer.id,
      searchArg,
      null,
      parsedDtFilters,
    )
      .then((res) => {
        if (requestSeqRef.current === seq) {
          setOptions(res);
        }
      })
      .catch((err: unknown) => {
        if (requestSeqRef.current === seq) {
          setOptions(null);
          setError(errorMessage(err));
        }
      })
      .finally(() => {
        if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      });
  }, [
    open,
    broken,
    reportId,
    pageId,
    slicer.id,
    slicer.mode,
    siblingSlicersKey,
    drillThroughFiltersKey,
    dataVersion,
    search,
  ]);

  const commitSelection = async (nextSelection: SlicerSelection | null) => {
    setSaving(true);
    setError(null);
    try {
      await onSaveSlicer({
        id: slicer.id,
        title: slicer.title,
        field: slicer.field,
        mode: slicer.mode,
        selection: nextSelection,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const availableModes: SlicerMode[] = (() => {
    if (broken) return [slicer.mode];
    if (isNumericDuckDbType(fieldDuckDbType)) {
      return ["numericRange", "categorical"];
    }
    if (isDateDuckDbType(fieldDuckDbType)) {
      return ["dateRange", "categorical"];
    }
    return ["categorical"];
  })();

  const handleCommitTitle = async () => {
    if (titleCommitInFlightRef.current || saving) return;
    const clean = titleDraft.trim();
    if (!clean) {
      setTitleDraft(slicer.title);
      return;
    }
    if (clean === slicer.title) return;
    titleCommitInFlightRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSaveSlicer({
        id: slicer.id,
        title: clean,
        field: slicer.field,
        mode: slicer.mode,
        selection: slicer.selection,
      });
    } catch (err) {
      setError(errorMessage(err));
      setTitleDraft(slicer.title);
    } finally {
      titleCommitInFlightRef.current = false;
      setSaving(false);
    }
  };

  const handleSwitchMode = async (nextMode: SlicerMode) => {
    if (nextMode === slicer.mode || saving || titleCommitInFlightRef.current) {
      return;
    }
    titleCommitInFlightRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSaveSlicer({
        id: slicer.id,
        title: titleDraft.trim() || slicer.title,
        field: slicer.field,
        mode: nextMode,
        selection: null,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      titleCommitInFlightRef.current = false;
      setSaving(false);
    }
  };

  const currentCatValues =
    slicer.selection?.kind === "categorical" ? slicer.selection.values : [];
  const currentIncludeNull =
    slicer.selection?.kind === "categorical"
      ? slicer.selection.includeNull
      : false;

  const handleToggleCategoricalValue = (val: string) => {
    const exists = currentCatValues.includes(val);
    const nextValues = exists
      ? currentCatValues.filter((v) => v !== val)
      : [...currentCatValues, val];
    const nextSelection: SlicerSelection | null =
      nextValues.length === 0 && !currentIncludeNull
        ? null
        : {
            kind: "categorical",
            values: nextValues,
            includeNull: currentIncludeNull,
          };
    void commitSelection(nextSelection);
  };

  const handleToggleBlank = () => {
    const nextIncludeNull = !currentIncludeNull;
    const nextSelection: SlicerSelection | null =
      currentCatValues.length === 0 && !nextIncludeNull
        ? null
        : {
            kind: "categorical",
            values: currentCatValues,
            includeNull: nextIncludeNull,
          };
    void commitSelection(nextSelection);
  };

  const handleSelectAllVisible = () => {
    if (!options || options.kind !== "categorical") return;
    const visibleVals = options.options.map((o) => o.value);
    const merged = Array.from(new Set([...currentCatValues, ...visibleVals]));
    const includeNull =
      currentIncludeNull ||
      (options.hasNull &&
        (search.trim() === "" ||
          "(blank)".includes(search.trim().toLowerCase())));
    if (merged.length === 0 && !includeNull) return;
    void commitSelection({
      kind: "categorical",
      values: merged,
      includeNull,
    });
  };

  const handleApplyNumericRange = () => {
    const trimmedMin = minInput.trim();
    const trimmedMax = maxInput.trim();
    const parsedMin = trimmedMin === "" ? null : Number(trimmedMin);
    const parsedMax = trimmedMax === "" ? null : Number(trimmedMax);
    if (parsedMin !== null && !Number.isFinite(parsedMin)) {
      setError("Minimum must be a valid number");
      return;
    }
    if (parsedMax !== null && !Number.isFinite(parsedMax)) {
      setError("Maximum must be a valid number");
      return;
    }
    if (parsedMin !== null && parsedMax !== null && parsedMin > parsedMax) {
      setError("Minimum cannot exceed maximum");
      return;
    }
    const nextSelection: SlicerSelection | null =
      parsedMin === null && parsedMax === null
        ? null
        : { kind: "numericRange", min: parsedMin, max: parsedMax };
    void commitSelection(nextSelection);
  };

  const handleApplyDateRange = () => {
    const cleanStart = startInput.trim() || null;
    const cleanEnd = endInput.trim() || null;
    if (cleanStart && cleanEnd && cleanStart > cleanEnd) {
      setError("Start date cannot be after end date");
      return;
    }
    const nextSelection: SlicerSelection | null =
      !cleanStart && !cleanEnd
        ? null
        : { kind: "dateRange", start: cleanStart, end: cleanEnd };
    void commitSelection(nextSelection);
  };

  const handleDatePreset = (preset: RelativeDatePreset) => {
    const { start, end } = computeRelativeDatePreset(
      preset,
      new Date(),
      fiscalCalendar,
    );
    setStartInput(start);
    setEndInput(end);
    void commitSelection({ kind: "dateRange", start, end });
  };

  const numericDomain =
    options?.kind === "numericRange" ? options : { min: null, max: null };
  const hasNumericSlider =
    numericDomain.min !== null &&
    numericDomain.max !== null &&
    numericDomain.max > numericDomain.min;
  const sliderMinVal = (() => {
    if (!hasNumericSlider) return 0;
    const parsed = minInput.trim() === "" ? numericDomain.min! : Number(minInput);
    if (!Number.isFinite(parsed)) return numericDomain.min!;
    return Math.min(Math.max(parsed, numericDomain.min!), numericDomain.max!);
  })();
  const sliderMaxVal = (() => {
    if (!hasNumericSlider) return 0;
    const parsed = maxInput.trim() === "" ? numericDomain.max! : Number(maxInput);
    if (!Number.isFinite(parsed)) return numericDomain.max!;
    return Math.min(Math.max(parsed, numericDomain.min!), numericDomain.max!);
  })();
  const sliderStep = (() => {
    if (!hasNumericSlider) return 1;
    const range = numericDomain.max! - numericDomain.min!;
    if (
      Number.isInteger(numericDomain.min) &&
      Number.isInteger(numericDomain.max) &&
      range <= 1000
    ) {
      return 1;
    }
    return range / 100;
  })();

  const formatSliderNumber = (raw: string): string => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return raw;
    return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(6)));
  };

  const showBlankOption =
    options?.kind === "categorical" &&
    (options.hasNull || currentIncludeNull) &&
    (search.trim() === "" || "(blank)".includes(search.trim().toLowerCase()));

  const selectedMissingOptions =
    options?.kind === "categorical" && search.trim() === ""
      ? currentCatValues.filter(
          (v) => !options.options.some((opt) => opt.value === v),
        )
      : [];

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <div
        className={`inline-flex items-center rounded-lg border text-xs transition ${
          broken
            ? "border-amber-500/50 bg-amber-500/10 text-amber-200"
            : isActive
              ? "border-sky-500/60 bg-sky-500/15 text-sky-100"
              : "border-slate-700 bg-slate-900/80 text-slate-200"
        }`}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={`${slicer.title} Slicer: ${broken ? "Broken" : summary}`}
          title={fieldLabel}
          onClick={() => setOpen((prev) => !prev)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-left hover:bg-slate-800/60"
        >
          <span className="font-medium">{slicer.title}</span>
          {broken ? (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
              Broken
            </span>
          ) : (
            <span
              className={`max-w-[140px] truncate rounded px-1.5 py-0.5 text-[11px] ${
                isActive
                  ? "bg-sky-500/25 font-semibold text-sky-200"
                  : "bg-slate-800 text-slate-400"
              }`}
            >
              {summary}
            </span>
          )}
          {!broken && catSelectedCount > 0 && (
            <span
              aria-label={`${catSelectedCount} selected`}
              className="rounded-full bg-sky-500 px-1.5 text-[10px] font-bold text-slate-950"
            >
              {catSelectedCount}
            </span>
          )}
        </button>

        {isActive && (
          <button
            type="button"
            disabled={saving}
            title={`Clear ${slicer.title} Slicer`}
            aria-label={`Clear ${slicer.title} Slicer`}
            onClick={() => void commitSelection(null)}
            className="border-l border-slate-700/70 px-1.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 hover:text-sky-200 disabled:opacity-40"
          >
            ↺
          </button>
        )}

        <button
          type="button"
          disabled={saving}
          title={`Remove ${slicer.title} Slicer`}
          aria-label={`Remove ${slicer.title} Slicer`}
          onClick={() => void onDeleteSlicer(slicer.id)}
          className="border-l border-slate-700/70 px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-rose-300 disabled:opacity-40"
        >
          ×
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label={`${slicer.title} Slicer`}
          className="absolute left-0 top-full z-30 mt-1.5 w-72 rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200 shadow-2xl"
        >
          <div className="mb-2 space-y-1.5 border-b border-slate-800 pb-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <input
                  type="text"
                  aria-label="Slicer title"
                  value={titleDraft}
                  disabled={saving}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void handleCommitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleCommitTitle();
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      setTitleDraft(slicer.title);
                    }
                  }}
                  className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-slate-100 hover:border-slate-700 focus:border-sky-500 focus:bg-slate-950 focus:outline-none"
                />
                <p className="truncate px-1 font-mono text-[10px] text-slate-400">
                  {fieldLabel}
                </p>
              </div>
              <button
                type="button"
                aria-label={`Close ${slicer.title} Slicer`}
                onClick={() => setOpen(false)}
                className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                ×
              </button>
            </div>
            {availableModes.length > 1 && (
              <div
                role="group"
                aria-label="Slicer mode"
                className="flex items-center gap-1 px-1"
              >
                {availableModes.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={saving}
                    aria-pressed={slicer.mode === mode}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleSwitchMode(mode)}
                    className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                      slicer.mode === mode
                        ? "bg-sky-600 text-white"
                        : "border border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    {slicerModeLabel(mode)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="mb-2 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-200"
            >
              {error}
            </div>
          )}

          {broken ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
              Column <span className="font-mono">{fieldLabel}</span> is missing
              after refresh. Clear or remove this Slicer.
            </div>
          ) : (
            <>

              {slicer.mode === "categorical" && (
                <div className="space-y-2">
                  <input
                    type="text"
                    aria-label={`Search ${slicer.title} values`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search values…"
                    className="w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500"
                  />

                  <div className="flex items-center justify-between text-[11px]">
                    <button
                      type="button"
                      disabled={saving || loading}
                      onClick={handleSelectAllVisible}
                      className="text-sky-300 hover:text-sky-200 disabled:opacity-40"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      disabled={saving || !isActive}
                      onClick={() => void commitSelection(null)}
                      className="text-slate-400 hover:text-slate-200 disabled:opacity-40"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
                    {loading && !options ? (
                      <p className="py-3 text-center text-[11px] text-slate-400">
                        Loading options…
                      </p>
                    ) : options?.kind === "categorical" ? (
                      <>
                        {showBlankOption && (
                          <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-slate-800/70">
                            <span className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={currentIncludeNull}
                                disabled={saving}
                                onChange={handleToggleBlank}
                                className="rounded border-slate-600 bg-slate-950"
                              />
                              <span className="truncate italic text-slate-300">
                                (Blank)
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {options.nullCount.toLocaleString()}
                            </span>
                          </label>
                        )}
                        {selectedMissingOptions.map((val) => (
                          <label
                            key={`selected-missing-${val}`}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 text-slate-400 hover:bg-slate-800/70"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked
                                disabled={saving}
                                onChange={() =>
                                  handleToggleCategoricalValue(val)
                                }
                                className="rounded border-slate-600 bg-slate-950"
                              />
                              <span className="truncate">{val}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-500">
                              0
                            </span>
                          </label>
                        ))}
                        {options.options.map((opt) => (
                          <label
                            key={opt.value}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-slate-800/70"
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={currentCatValues.includes(opt.value)}
                                disabled={saving}
                                onChange={() =>
                                  handleToggleCategoricalValue(opt.value)
                                }
                                className="rounded border-slate-600 bg-slate-950"
                              />
                              <span className="truncate">{opt.value}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              {opt.count.toLocaleString()}
                            </span>
                          </label>
                        ))}
                        {!showBlankOption && options.options.length === 0 && (
                          <p className="py-3 text-center text-[11px] text-slate-400">
                            No matching values
                          </p>
                        )}
                        {options.truncated && (
                          <p className="pt-1 text-[10px] text-slate-400">
                            Showing top {options.options.length} of{" "}
                            {options.totalDistinct.toLocaleString()} values —
                            search to narrow.
                          </p>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>
              )}

              {slicer.mode === "numericRange" && (
                <div className="space-y-2.5">
                  {numericDomain.min !== null && numericDomain.max !== null && (
                    <p className="text-[11px] text-slate-400">
                      Available: {numericDomain.min.toLocaleString()} –{" "}
                      {numericDomain.max.toLocaleString()}
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-[11px] text-slate-300">
                      <span>Min</span>
                      <input
                        type="number"
                        step="any"
                        aria-label={`${slicer.title} minimum`}
                        value={minInput}
                        placeholder={
                          numericDomain.min !== null
                            ? String(numericDomain.min)
                            : "Min"
                        }
                        onChange={(e) => {
                          setError(null);
                          setMinInput(e.target.value);
                        }}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                    <label className="space-y-1 text-[11px] text-slate-300">
                      <span>Max</span>
                      <input
                        type="number"
                        step="any"
                        aria-label={`${slicer.title} maximum`}
                        value={maxInput}
                        placeholder={
                          numericDomain.max !== null
                            ? String(numericDomain.max)
                            : "Max"
                        }
                        onChange={(e) => {
                          setError(null);
                          setMaxInput(e.target.value);
                        }}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                  </div>

                  {hasNumericSlider && (
                    <div className="space-y-1.5 pt-1">
                      <input
                        type="range"
                        aria-label={`${slicer.title} minimum slider`}
                        min={numericDomain.min!}
                        max={numericDomain.max!}
                        step={sliderStep}
                        value={sliderMinVal}
                        onChange={(e) => {
                          setError(null);
                          const formatted = formatSliderNumber(e.target.value);
                          const next = Number(formatted);
                          setMinInput(formatted);
                          if (
                            maxInput.trim() !== "" &&
                            Number(maxInput) < next
                          ) {
                            setMaxInput(formatted);
                          }
                        }}
                        className="w-full accent-sky-500"
                      />
                      <input
                        type="range"
                        aria-label={`${slicer.title} maximum slider`}
                        min={numericDomain.min!}
                        max={numericDomain.max!}
                        step={sliderStep}
                        value={sliderMaxVal}
                        onChange={(e) => {
                          setError(null);
                          const formatted = formatSliderNumber(e.target.value);
                          const next = Number(formatted);
                          setMaxInput(formatted);
                          if (
                            minInput.trim() !== "" &&
                            Number(minInput) > next
                          ) {
                            setMinInput(formatted);
                          }
                        }}
                        className="w-full accent-sky-500"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={saving || !isActive}
                      onClick={() => void commitSelection(null)}
                      className="rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleApplyNumericRange}
                      className="rounded-md bg-sky-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}

              {slicer.mode === "dateRange" && (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1">
                    {RELATIVE_DATE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={saving}
                        onClick={() => handleDatePreset(preset.id)}
                        className="rounded-md border border-slate-700 bg-slate-950/70 px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-500/60 hover:bg-sky-500/15 hover:text-sky-200 disabled:opacity-40"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {FISCAL_DATE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={saving}
                        onClick={() => handleDatePreset(preset.id)}
                        className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200 hover:border-amber-400/60 hover:bg-amber-500/20 disabled:opacity-40"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {options?.kind === "dateRange" &&
                    options.min &&
                    options.max && (
                      <p className="text-[11px] text-slate-400">
                        Available: {options.min} – {options.max}
                      </p>
                    )}

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1 text-[11px] text-slate-300">
                      <span>Start</span>
                      <input
                        type="date"
                        aria-label={`${slicer.title} start date`}
                        value={startInput}
                        onChange={(e) => {
                          setError(null);
                          setStartInput(e.target.value);
                        }}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                    <label className="space-y-1 text-[11px] text-slate-300">
                      <span>End</span>
                      <input
                        type="date"
                        aria-label={`${slicer.title} end date`}
                        value={endInput}
                        onChange={(e) => {
                          setError(null);
                          setEndInput(e.target.value);
                        }}
                        className="w-full rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={saving || !isActive}
                      onClick={() => void commitSelection(null)}
                      className="rounded-md border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleApplyDateRange}
                      className="rounded-md bg-sky-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
