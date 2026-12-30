import { useEffect, useRef, useState } from "react";
import { CalculatedColumnBadge } from "../CalculatedColumnBadge";
import {
  DEFAULT_FISCAL_CALENDAR,
  queryFieldOptions,
  type Aggregation,
  type DatasetSummary,
  type DateGranularity,
  type FieldRef,
  type FiscalCalendar,
  type Measure,
  type SlicerOptions,
  type TopNDirection,
  type ValueField,
  type VisualFilter,
  type VisualFilterCondition,
} from "../../lib/ipc";
import {
  computeRelativeDatePreset,
  defaultSlicerModeForType,
  FISCAL_DATE_PRESETS,
  RELATIVE_DATE_PRESETS,
} from "../../lib/slicerPresets";
import {
  countActiveVisualFilters,
  createMeasureValueField,
  DATE_GRANULARITIES,
  defaultAggregationForType,
  defaultVisualFilterConditionForMode,
  formatVisualFilterSummary,
  hasDuplicateActiveTopNFilter,
  isDateDuckDbType,
  isMeasureValueField,
  isNumericDuckDbType,
  isResolvedDateField,
  isVisualFilterActive,
  MAX_TOP_N_COUNT,
  pickDefaultTopNByField,
  resolvedDateGranularityLabel,
  resolveFieldMeta,
  resolveMeasureMeta,
  withDateGranularity,
  type VisualFilterMode,
} from "../../lib/visualFields";

interface VisualFiltersSectionProps {
  visualId: string;
  filters: VisualFilter[];
  datasets: DatasetSummary[];
  measures?: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  dataVersion: number;
  fiscalCalendar?: FiscalCalendar;
  onChange: (next: VisualFilter[]) => void;
}

const AGGREGATION_OPTIONS: Array<{ value: Aggregation; label: string }> = [
  { value: "sum", label: "SUM" },
  { value: "count", label: "COUNT" },
  { value: "avg", label: "AVG" },
  { value: "min", label: "MIN" },
  { value: "max", label: "MAX" },
];

function makeFilterId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `vf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function encodeRankByOptionValue(
  by: ValueField | null,
  datasets: DatasetSummary[],
): string {
  if (!by) return "";
  if (isMeasureValueField(by)) {
    return `measure::${by.measureId!.trim()}`;
  }
  if (by.field.datasetId && by.field.column) {
    // Canonicalize column casing against current schema so `<select>` matches the rendered `<option>`.
    const meta = resolveFieldMeta(datasets, by.field);
    return `col::${by.field.datasetId}::${meta.columnName}`;
  }
  return "";
}

function decodeRankByOptionValue(
  key: string,
  fallbackAgg: Aggregation,
  datasets: DatasetSummary[],
): ValueField | null {
  if (key.startsWith("measure::")) {
    const mid = key.slice("measure::".length).trim();
    return mid ? createMeasureValueField(mid) : null;
  }
  if (key.startsWith("col::")) {
    const rest = key.slice("col::".length);
    const sep = rest.indexOf("::");
    if (sep <= 0) return null;
    const datasetId = rest.slice(0, sep);
    const column = rest.slice(sep + 2);
    if (!datasetId || !column) return null;
    const field: FieldRef = { datasetId, column };
    const colMeta = resolveFieldMeta(datasets, field);
    const isNum =
      colMeta.duckdbType != null && isNumericDuckDbType(colMeta.duckdbType);
    const nextAgg: Aggregation = !isNum
      ? "count"
      : fallbackAgg === "count"
        ? defaultAggregationForType(colMeta.duckdbType)
        : fallbackAgg;
    return { field, aggregation: nextAgg };
  }
  return null;
}

function resolveTopNByDrift(
  by: ValueField,
  datasets: DatasetSummary[],
  measures: Measure[],
  brokenMeasureIds?: ReadonlySet<string>,
): { message: string; missingOptionLabel: string | null } | null {
  if (isMeasureValueField(by)) {
    const mid = by.measureId!.trim();
    const mMeta = resolveMeasureMeta(measures, datasets, mid);
    if (mMeta.missing) {
      return {
        message: `Measure \`${mid}\` used by this Top-N Visual Filter is missing.`,
        missingOptionLabel: `Missing Measure: ${mid}`,
      };
    }
    if (brokenMeasureIds?.has(mid)) {
      return {
        message: `Measure \`${mMeta.name}\` used by this Top-N Visual Filter has broken column references.`,
        missingOptionLabel: null,
      };
    }
    return null;
  }
  if (by.field.datasetId && by.field.column) {
    const byMeta = resolveFieldMeta(datasets, by.field);
    if (byMeta.missing) {
      return {
        message: `Ranking column \`${byMeta.columnName}\` is missing from \`${byMeta.datasetName}\` after refresh.`,
        missingOptionLabel: `Missing: ${byMeta.datasetName}.${byMeta.columnName}`,
      };
    }
  }
  return null;
}

function DateGroupingSelect({
  ariaLabel,
  value,
  onChange,
  bgClass = "bg-slate-950",
}: {
  ariaLabel: string;
  value: DateGranularity | null;
  onChange: (next: DateGranularity | null) => void;
  bgClass?: string;
}) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="text-[10px] text-slate-400">Date Grouping</span>
      <select
        aria-label={ariaLabel}
        value={value ?? ""}
        onChange={(e) =>
          onChange((e.target.value || null) as DateGranularity | null)
        }
        className={`rounded border border-slate-700 ${bgClass} px-2 py-1 text-[11px] text-slate-100`}
      >
        {DATE_GRANULARITIES.map((g) => (
          <option key={g.label} value={g.value ?? ""}>
            {g.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function VisualFiltersSection({
  visualId,
  filters,
  datasets,
  measures = [],
  brokenMeasureIds,
  dataVersion,
  fiscalCalendar = DEFAULT_FISCAL_CALENDAR,
  onChange,
}: VisualFiltersSectionProps) {
  const [adding, setAdding] = useState(false);
  const [selectedFieldKey, setSelectedFieldKey] = useState("");
  const [selectedMode, setSelectedMode] =
    useState<VisualFilterMode>("categorical");
  const [selectedGranularity, setSelectedGranularity] =
    useState<DateGranularity | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setAdding(false);
    setExpandedId(null);
  }, [visualId]);

  const activeCount = countActiveVisualFilters(filters);

  const findColumnByKey = (key: string) => {
    const sep = key.indexOf("::");
    if (sep <= 0) return null;
    const datasetId = key.slice(0, sep);
    const column = key.slice(sep + 2);
    const ds = datasets.find((d) => d.id === datasetId);
    const col = ds?.columns.find((c) => c.name === column);
    if (!ds || !col) return null;
    return { ds, col };
  };

  const handleOpenAdd = () => {
    if (!adding) {
      const firstDs = datasets.find((d) => d.columns.length > 0);
      if (firstDs) {
        const firstCol = firstDs.columns[0];
        setSelectedFieldKey(`${firstDs.id}::${firstCol.name}`);
        setSelectedMode(defaultSlicerModeForType(firstCol.duckdbType));
      } else {
        setSelectedFieldKey("");
        setSelectedMode("categorical");
      }
      setSelectedGranularity(null);
    }
    setAdding((prev) => !prev);
  };

  const handleFieldKeyChange = (key: string) => {
    setSelectedFieldKey(key);
    setSelectedGranularity(null);
    const match = findColumnByKey(key);
    if (match && selectedMode !== "topN") {
      setSelectedMode(defaultSlicerModeForType(match.col.duckdbType));
    }
  };

  const selectedColMeta = findColumnByKey(selectedFieldKey);
  const canNumeric = selectedColMeta
    ? isNumericDuckDbType(selectedColMeta.col.duckdbType)
    : false;
  const canDate = selectedColMeta
    ? isDateDuckDbType(selectedColMeta.col.duckdbType)
    : false;

  const candidateTopNField: FieldRef | null = selectedColMeta
    ? withDateGranularity(
        { datasetId: selectedColMeta.ds.id, column: selectedColMeta.col.name },
        selectedMode === "topN" && canDate ? selectedGranularity : null,
      )
    : null;
  const isDuplicateTopNTarget =
    selectedMode === "topN" &&
    candidateTopNField !== null &&
    hasDuplicateActiveTopNFilter(filters, candidateTopNField);

  const handleAddFilter = () => {
    const match = findColumnByKey(selectedFieldKey);
    if (!match || isDuplicateTopNTarget) return;
    const baseField: FieldRef = {
      datasetId: match.ds.id,
      column: match.col.name,
    };
    const field =
      selectedMode === "topN" && canDate
        ? withDateGranularity(baseField, selectedGranularity)
        : baseField;
    const defaultTopNBy =
      selectedMode === "topN"
        ? pickDefaultTopNByField(datasets, measures, match.ds.id)
        : undefined;
    const created: VisualFilter = {
      id: makeFilterId(),
      field,
      condition: defaultVisualFilterConditionForMode(
        selectedMode,
        defaultTopNBy,
      ),
    };
    onChange([...filters, created]);
    setExpandedId(created.id);
    setAdding(false);
  };

  const handleUpdateFilter = (
    filterId: string,
    nextCond: VisualFilterCondition,
    nextField?: FieldRef,
  ) => {
    onChange(
      filters.map((f) =>
        f.id === filterId
          ? { ...f, field: nextField ?? f.field, condition: nextCond }
          : f,
      ),
    );
  };

  const handleRemoveFilter = (filterId: string) => {
    if (expandedId === filterId) setExpandedId(null);
    onChange(filters.filter((f) => f.id !== filterId));
  };

  return (
    <section
      aria-label="Filters on this Visual"
      className="space-y-2 border-t border-slate-800 pt-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h4 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Filters on this Visual
          </h4>
          {activeCount > 0 && (
            <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-violet-200">
              {activeCount}
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={datasets.length === 0}
          onClick={handleOpenAdd}
          className="rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:border-sky-500/60 hover:text-sky-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {adding ? "Cancel" : "+ Add Filter"}
        </button>
      </div>

      {adding && (
        <div className="space-y-2 rounded-lg border border-sky-500/40 bg-slate-950/80 p-2.5">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] text-slate-400">Field</span>
            <select
              aria-label="Visual Filter Field"
              value={selectedFieldKey}
              onChange={(e) => handleFieldKeyChange(e.target.value)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
            >
              {datasets.map((ds) => (
                <optgroup key={ds.id} label={ds.name}>
                  {ds.columns.map((col) => (
                    <option
                      key={`${ds.id}::${col.name}`}
                      value={`${ds.id}::${col.name}`}
                    >
                      {ds.name}.{col.name}
                      {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>

          <div
            className="grid grid-cols-4 gap-1"
            role="group"
            aria-label="Visual Filter Type"
          >
            {(
              [
                { mode: "categorical" as const, label: "List", disabled: false },
                {
                  mode: "numericRange" as const,
                  label: "Number",
                  disabled: !canNumeric,
                },
                {
                  mode: "dateRange" as const,
                  label: "Date",
                  disabled: !canDate,
                },
                { mode: "topN" as const, label: "Top N", disabled: false },
              ]
            ).map((opt) => (
              <button
                key={opt.mode}
                type="button"
                disabled={opt.disabled}
                onClick={() => setSelectedMode(opt.mode)}
                className={`rounded py-1 text-[10px] font-medium transition ${
                  selectedMode === opt.mode
                    ? "bg-sky-600 text-white"
                    : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-30"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {selectedMode === "topN" && canDate && (
            <DateGroupingSelect
              ariaLabel="Visual Filter Date Grouping"
              value={selectedGranularity}
              onChange={setSelectedGranularity}
              bgClass="bg-slate-900"
            />
          )}

          {isDuplicateTopNTarget && (
            <p role="alert" className="text-[10px] text-amber-300">
              An active Top-N Visual Filter already exists for this field.
            </p>
          )}

          <button
            type="button"
            disabled={!selectedColMeta || isDuplicateTopNTarget}
            onClick={handleAddFilter}
            className="w-full rounded bg-sky-600 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Add Visual Filter
          </button>
        </div>
      )}

      {filters.length === 0 ? (
        <p className="text-[11px] italic text-slate-500">
          No Visual Filters. Add one to narrow only this Visual.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {filters.map((filter) => (
            <VisualFilterCard
              key={filter.id}
              filter={filter}
              allFilters={filters}
              datasets={datasets}
              measures={measures}
              brokenMeasureIds={brokenMeasureIds}
              dataVersion={dataVersion}
              fiscalCalendar={fiscalCalendar}
              expanded={expandedId === filter.id}
              onToggleExpand={() =>
                setExpandedId((prev) => (prev === filter.id ? null : filter.id))
              }
              onUpdate={(cond, nextField) =>
                handleUpdateFilter(filter.id, cond, nextField)
              }
              onRemove={() => handleRemoveFilter(filter.id)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function TopNFilterEditor({
  filter,
  condition,
  allFilters,
  datasets,
  measures,
  brokenMeasureIds,
  fieldLabel,
  isDateTarget,
  onUpdate,
}: {
  filter: VisualFilter;
  condition: Extract<VisualFilterCondition, { kind: "topN" }>;
  allFilters: VisualFilter[];
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  fieldLabel: string;
  isDateTarget: boolean;
  onUpdate: (next: VisualFilterCondition, nextField?: FieldRef) => void;
}) {
  const [directionDraft, setDirectionDraft] = useState<TopNDirection>(
    condition.direction,
  );
  const [countDraft, setCountDraft] = useState(String(condition.count));
  const [byDraft, setByDraft] = useState<ValueField | null>(condition.by);
  const [granularityDraft, setGranularityDraft] =
    useState<DateGranularity | null>(filter.field.dateGranularity ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDirectionDraft(condition.direction);
    setCountDraft(String(condition.count));
    setByDraft(condition.by);
    setGranularityDraft(filter.field.dateGranularity ?? null);
    setError(null);
  }, [condition, filter.field.dateGranularity]);

  const savedDrift = resolveTopNByDrift(
    condition.by,
    datasets,
    measures,
    brokenMeasureIds,
  );
  const draftDrift = byDraft
    ? resolveTopNByDrift(byDraft, datasets, measures, brokenMeasureIds)
    : null;
  const selectValue = encodeRankByOptionValue(byDraft, datasets);

  const byIsMeasure = isMeasureValueField(byDraft);
  const byColMeta =
    byDraft && !byIsMeasure && byDraft.field.datasetId && byDraft.field.column
      ? resolveFieldMeta(datasets, byDraft.field)
      : null;
  const byIsNumeric =
    byColMeta?.duckdbType != null && isNumericDuckDbType(byColMeta.duckdbType);

  const handleApply = () => {
    const trimmed = countDraft.trim();
    const parsedCount = Number(trimmed);
    if (
      !trimmed ||
      !Number.isInteger(parsedCount) ||
      parsedCount < 1 ||
      parsedCount > MAX_TOP_N_COUNT
    ) {
      setError(`Enter a whole number between 1 and ${MAX_TOP_N_COUNT}.`);
      return;
    }
    if (!byDraft || (!isMeasureValueField(byDraft) && (!byDraft.field.datasetId || !byDraft.field.column))) {
      setError("Select a ranking field or Measure.");
      return;
    }
    const nextField = isDateTarget
      ? withDateGranularity(filter.field, granularityDraft)
      : filter.field;
    if (hasDuplicateActiveTopNFilter(allFilters, nextField, filter.id)) {
      setError("Another active Top-N Visual Filter already targets this field.");
      return;
    }
    setError(null);
    onUpdate(
      {
        kind: "topN",
        direction: directionDraft,
        count: parsedCount,
        by: byDraft,
      },
      nextField,
    );
  };

  return (
    <>
      {savedDrift && (
        <p className="text-[10px] text-amber-200">{savedDrift.message}</p>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <div
          role="group"
          aria-label={`Top N direction for ${fieldLabel}`}
          className="grid grid-cols-2 gap-0.5 rounded border border-slate-800 bg-slate-950 p-0.5"
        >
          <button
            type="button"
            aria-pressed={directionDraft === "top"}
            onClick={() => setDirectionDraft("top")}
            className={`rounded py-1 text-[10px] font-medium ${
              directionDraft === "top"
                ? "bg-sky-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Top
          </button>
          <button
            type="button"
            aria-pressed={directionDraft === "bottom"}
            onClick={() => setDirectionDraft("bottom")}
            className={`rounded py-1 text-[10px] font-medium ${
              directionDraft === "bottom"
                ? "bg-sky-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Bottom
          </button>
        </div>
        <label className="flex items-center gap-1">
          <span className="text-[10px] text-slate-400">N</span>
          <input
            aria-label={`Count for ${fieldLabel}`}
            type="number"
            min={1}
            max={MAX_TOP_N_COUNT}
            step={1}
            value={countDraft}
            onChange={(e) => setCountDraft(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100"
          />
        </label>
      </div>

      {isDateTarget && (
        <DateGroupingSelect
          ariaLabel={`Date grouping for ${fieldLabel}`}
          value={granularityDraft}
          onChange={setGranularityDraft}
        />
      )}

      <label className="flex flex-col gap-0.5">
        <span className="text-[10px] text-slate-400">By Value</span>
        <select
          aria-label={`Rank by for ${fieldLabel}`}
          value={selectValue}
          onChange={(e) =>
            setByDraft(
              decodeRankByOptionValue(
                e.target.value,
                byDraft?.aggregation ?? "sum",
                datasets,
              ),
            )
          }
          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
        >
          {!selectValue && <option value="">Select value…</option>}
          {selectValue && draftDrift?.missingOptionLabel && (
            <option value={selectValue} disabled>
              {draftDrift.missingOptionLabel}
            </option>
          )}
          {measures.length > 0 && (
            <optgroup label="Measures">
              {measures.map((m) => (
                <option key={m.id} value={`measure::${m.id}`}>
                  {m.name} (Measure)
                </option>
              ))}
            </optgroup>
          )}
          {datasets.map((ds) => (
            <optgroup key={ds.id} label={ds.name}>
              {ds.columns.map((col) => (
                <option
                  key={`${ds.id}::${col.name}`}
                  value={`col::${ds.id}::${col.name}`}
                >
                  {ds.name}.{col.name}
                      {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>

      {byDraft && !byIsMeasure && selectValue && (
        <label className="flex flex-col gap-0.5">
          <span className="text-[10px] text-slate-400">Aggregation</span>
          <select
            aria-label={`Aggregation for ${fieldLabel}`}
            value={byDraft.aggregation}
            onChange={(e) =>
              setByDraft({
                ...byDraft,
                aggregation: e.target.value as Aggregation,
              })
            }
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
          >
            {AGGREGATION_OPTIONS.map((agg) => (
              <option
                key={agg.value}
                value={agg.value}
                disabled={!byIsNumeric && agg.value !== "count"}
              >
                {agg.label}
              </option>
            ))}
          </select>
        </label>
      )}

      <button
        type="button"
        onClick={handleApply}
        className="w-full rounded bg-sky-600 py-1 text-[10px] font-medium text-white hover:bg-sky-500"
      >
        Apply
      </button>

      {error && (
        <p role="alert" className="text-[10px] text-rose-300">
          {error}
        </p>
      )}
    </>
  );
}

function VisualFilterCard({
  filter,
  allFilters,
  datasets,
  measures,
  brokenMeasureIds,
  dataVersion,
  fiscalCalendar,
  expanded,
  onToggleExpand,
  onUpdate,
  onRemove,
}: {
  filter: VisualFilter;
  allFilters: VisualFilter[];
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  dataVersion: number;
  fiscalCalendar: FiscalCalendar;
  expanded: boolean;
  onToggleExpand: () => void;
  onUpdate: (next: VisualFilterCondition, nextField?: FieldRef) => void;
  onRemove: () => void;
}) {
  const meta = resolveFieldMeta(datasets, filter.field);
  const fieldLabel = `${meta.datasetName}.${meta.columnName}`;
  const granLabel = resolvedDateGranularityLabel(meta, filter.field);
  const isDateTarget = isResolvedDateField(meta);
  const active = isVisualFilterActive(filter);
  const summary = formatVisualFilterSummary(filter, datasets, measures);

  const hasDrift =
    meta.missing ||
    (filter.condition.kind === "topN" &&
      resolveTopNByDrift(
        filter.condition.by,
        datasets,
        measures,
        brokenMeasureIds,
      ) !== null);

  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<SlicerOptions | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minDraft, setMinDraft] = useState("");
  const [maxDraft, setMaxDraft] = useState("");
  const [startDraft, setStartDraft] = useState("");
  const [endDraft, setEndDraft] = useState("");
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (filter.condition.kind === "numericRange") {
      setMinDraft(
        filter.condition.min !== null && filter.condition.min !== undefined
          ? String(filter.condition.min)
          : "",
      );
      setMaxDraft(
        filter.condition.max !== null && filter.condition.max !== undefined
          ? String(filter.condition.max)
          : "",
      );
    } else if (filter.condition.kind === "dateRange") {
      setStartDraft(filter.condition.start ?? "");
      setEndDraft(filter.condition.end ?? "");
    }
    setError(null);
  }, [filter.condition, expanded]);

  useEffect(() => {
    if (!expanded || meta.missing || filter.condition.kind === "topN") return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    const searchArg =
      filter.condition.kind === "categorical" && search.trim().length > 0
        ? search.trim()
        : null;

    queryFieldOptions(filter.field, filter.condition.kind, searchArg)
      .then((res) => {
        if (reqSeqRef.current === seq) setOptions(res);
      })
      .catch((err: unknown) => {
        if (reqSeqRef.current === seq) {
          setOptions(null);
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (reqSeqRef.current === seq) setLoading(false);
      });
  }, [
    expanded,
    meta.missing,
    filter.field,
    filter.condition.kind,
    dataVersion,
    search,
  ]);

  const handleToggleCategoricalValue = (val: string) => {
    if (filter.condition.kind !== "categorical") return;
    const exists = filter.condition.values.includes(val);
    const nextValues = exists
      ? filter.condition.values.filter((v) => v !== val)
      : [...filter.condition.values, val];
    onUpdate({ ...filter.condition, values: nextValues });
  };

  const handleApplyNumeric = () => {
    const min = minDraft.trim() === "" ? null : Number(minDraft);
    const max = maxDraft.trim() === "" ? null : Number(maxDraft);
    if (
      (min !== null && !Number.isFinite(min)) ||
      (max !== null && !Number.isFinite(max))
    ) {
      setError("Enter valid numbers.");
      return;
    }
    if (min !== null && max !== null && min > max) {
      setError("Minimum cannot exceed maximum.");
      return;
    }
    setError(null);
    onUpdate({ kind: "numericRange", min, max });
  };

  const handleApplyDate = (startVal = startDraft, endVal = endDraft) => {
    const start = startVal.trim() || null;
    const end = endVal.trim() || null;
    if (start && end && start > end) {
      setError("Start date cannot be after end date.");
      return;
    }
    setError(null);
    onUpdate({ kind: "dateRange", start, end });
  };

  return (
    <li
      className={`rounded-lg border transition ${
        hasDrift
          ? "border-amber-500/60 bg-amber-500/10"
          : active
            ? "border-violet-500/50 bg-violet-500/10"
            : "border-slate-800 bg-slate-950/60"
      }`}
    >
      <div className="flex items-center justify-between gap-1 px-2.5 py-1.5">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          className="min-w-0 flex-1 text-left"
        >
          <div className="flex items-center gap-1 truncate text-[11px]">
            {meta.isCalculated && <CalculatedColumnBadge />}
            <span className="text-slate-400">{meta.datasetName}.</span>
            <span className="font-mono font-medium text-slate-100">
              {meta.columnName}
            </span>
            {granLabel && (
              <span className="text-[10px] text-sky-300">({granLabel})</span>
            )}
            {hasDrift && (
              <span className="text-[10px] text-amber-300">(missing)</span>
            )}
          </div>
          <p className="truncate text-[10px] text-slate-400">{summary}</p>
        </button>
        <button
          type="button"
          aria-label={`Remove Visual Filter ${fieldLabel}`}
          onClick={onRemove}
          className="shrink-0 rounded px-1 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-rose-300"
        >
          ×
        </button>
      </div>

      {expanded && (
        <div className="space-y-2 border-t border-slate-800/80 px-2.5 py-2 text-[11px]">
          {meta.missing ? (
            <p className="text-[10px] text-amber-200">
              Column `{meta.columnName}` is missing from `{meta.datasetName}`
              after refresh. Remove this Visual Filter or restore the column.
            </p>
          ) : filter.condition.kind === "topN" ? (
            <TopNFilterEditor
              filter={filter}
              condition={filter.condition}
              allFilters={allFilters}
              datasets={datasets}
              measures={measures}
              brokenMeasureIds={brokenMeasureIds}
              fieldLabel={fieldLabel}
              isDateTarget={isDateTarget}
              onUpdate={onUpdate}
            />
          ) : filter.condition.kind === "categorical" ? (
            (() => {
              const catCond = filter.condition;
              return (
                <>
                  <div
                    role="group"
                    aria-label={`Filter mode for ${fieldLabel}`}
                    className="grid grid-cols-2 gap-1 rounded border border-slate-800 bg-slate-950 p-0.5"
                  >
                    <button
                      type="button"
                      aria-pressed={!catCond.exclude}
                      onClick={() => onUpdate({ ...catCond, exclude: false })}
                      className={`rounded py-0.5 text-[10px] font-medium ${
                        !catCond.exclude
                          ? "bg-sky-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Include
                    </button>
                    <button
                      type="button"
                      aria-pressed={catCond.exclude}
                      onClick={() => onUpdate({ ...catCond, exclude: true })}
                      className={`rounded py-0.5 text-[10px] font-medium ${
                        catCond.exclude
                          ? "bg-rose-600 text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      Exclude
                    </button>
                  </div>

                  <input
                    type="text"
                    aria-label={`Search values for ${fieldLabel}`}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search values…"
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />

                  {loading && !options ? (
                    <p className="text-[10px] text-slate-500">
                      Loading values…
                    </p>
                  ) : options?.kind === "categorical" ? (
                    <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5">
                      {options.options.map((opt) => {
                        const checked = catCond.values.includes(opt.value);
                        return (
                          <label
                            key={opt.value}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-slate-800/60"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  handleToggleCategoricalValue(opt.value)
                                }
                                className="accent-sky-500"
                              />
                              <span className="truncate text-slate-200">
                                {opt.value}
                              </span>
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-500">
                              {opt.count}
                            </span>
                          </label>
                        );
                      })}
                      {options.hasNull && (
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded px-1 py-0.5 hover:bg-slate-800/60">
                          <span className="flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={catCond.includeNull}
                              onChange={(e) =>
                                onUpdate({
                                  ...catCond,
                                  includeNull: e.target.checked,
                                })
                              }
                              className="accent-sky-500"
                            />
                            <span className="italic text-slate-300">
                              (Blank)
                            </span>
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            {options.nullCount}
                          </span>
                        </label>
                      )}
                    </div>
                  ) : null}

                  {active && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdate({
                          kind: "categorical",
                          values: [],
                          includeNull: false,
                          exclude: catCond.exclude,
                        })
                      }
                      className="text-[10px] text-slate-400 hover:text-sky-300"
                    >
                      Clear selection
                    </button>
                  )}
                </>
              );
            })()
          ) : filter.condition.kind === "numericRange" ? (
            <>
              {options?.kind === "numericRange" &&
                (options.min !== null || options.max !== null) && (
                  <p className="font-mono text-[10px] text-slate-500">
                    Range: {options.min ?? "–"} to {options.max ?? "–"}
                  </p>
                )}
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">Min</span>
                  <input
                    aria-label={`Minimum for ${fieldLabel}`}
                    type="number"
                    value={minDraft}
                    onChange={(e) => setMinDraft(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">Max</span>
                  <input
                    aria-label={`Maximum for ${fieldLabel}`}
                    type="number"
                    value={maxDraft}
                    onChange={(e) => setMaxDraft(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100"
                  />
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleApplyNumeric}
                  className="flex-1 rounded bg-sky-600 py-1 text-[10px] font-medium text-white hover:bg-sky-500"
                >
                  Apply
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMinDraft("");
                    setMaxDraft("");
                    setError(null);
                    onUpdate({ kind: "numericRange", min: null, max: null });
                  }}
                  className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                >
                  Clear
                </button>
              </div>
            </>
          ) : (
            <>
              {options?.kind === "dateRange" &&
                (options.min || options.max) && (
                  <p className="font-mono text-[10px] text-slate-500">
                    Dates: {options.min ?? "–"} to {options.max ?? "–"}
                  </p>
                )}
              <div className="grid grid-cols-2 gap-1.5">
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">Start</span>
                  <input
                    aria-label={`Start date for ${fieldLabel}`}
                    type="date"
                    value={startDraft}
                    onChange={(e) => setStartDraft(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-slate-100"
                  />
                </label>
                <label className="flex flex-col gap-0.5">
                  <span className="text-[10px] text-slate-400">End</span>
                  <input
                    aria-label={`End date for ${fieldLabel}`}
                    type="date"
                    value={endDraft}
                    onChange={(e) => setEndDraft(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10px] text-slate-100"
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-1">
                {[...RELATIVE_DATE_PRESETS, ...FISCAL_DATE_PRESETS].map(
                  (preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        const range = computeRelativeDatePreset(
                          preset.id,
                          new Date(),
                          fiscalCalendar,
                        );
                        setStartDraft(range.start);
                        setEndDraft(range.end);
                        handleApplyDate(range.start, range.end);
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[9px] text-slate-300 hover:border-sky-500/50 hover:text-sky-200"
                    >
                      {preset.label}
                    </button>
                  ),
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleApplyDate()}
                  className="flex-1 rounded bg-sky-600 py-1 text-[10px] font-medium text-white hover:bg-sky-500"
                >
                  Apply
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setStartDraft("");
                    setEndDraft("");
                    setError(null);
                    onUpdate({ kind: "dateRange", start: null, end: null });
                  }}
                  className="rounded border border-slate-700 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
                >
                  Clear
                </button>
              </div>
            </>
          )}

          {error && (
            <p role="alert" className="text-[10px] text-rose-300">
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
