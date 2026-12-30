import { useEffect, useState, type ReactNode } from "react";
import { CalculatedColumnBadge } from "../CalculatedColumnBadge";
import type {
  Aggregation,
  ChartSortBy,
  DatasetSummary,
  DateGranularity,
  FieldRef,
  GridLayout,
  Measure,
  NumberFormat,
  SortDirection,
  ValueField,
  VisualConfig,
} from "../../lib/ipc";
import {
  DATE_GRANULARITIES,
  isMeasureValueField,
  isNumericDuckDbType,
  isResolvedDateField,
  moveListItem,
  resolvedDateGranularityLabel,
  resolveFieldMeta,
  resolveMeasureMeta,
  withDateGranularity,
  type ActiveWell,
  type ResolvedFieldMeta,
} from "../../lib/visualFields";

export interface InspectorSectionProps<T extends VisualConfig> {
  visualId: string;
  config: T;
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  activeWell: ActiveWell;
  onSelectWell: (well: ActiveWell) => void;
  onUpdateConfig: (config: VisualConfig) => void;
}

export const AGGREGATIONS: Array<{ value: Aggregation; label: string }> = [
  { value: "sum", label: "SUM" },
  { value: "count", label: "CNT" },
  { value: "avg", label: "AVG" },
  { value: "min", label: "MIN" },
  { value: "max", label: "MAX" },
];

export const NUMBER_FORMATS: Array<{ value: NumberFormat; label: string }> = [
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

export function DateGranularityPills({
  meta,
  fieldRef,
  onChange,
}: {
  meta: ResolvedFieldMeta;
  fieldRef: FieldRef;
  onChange: (granularity: DateGranularity | null) => void;
}) {
  if (!isResolvedDateField(meta)) {
    return null;
  }
  const current = fieldRef.dateGranularity ?? null;
  return (
    <div
      role="group"
      aria-label={`Date grouping for ${meta.datasetName}.${meta.columnName}`}
      className="mt-1.5 grid grid-cols-4 gap-0.5"
    >
      {DATE_GRANULARITIES.map((opt) => {
        const active = current === opt.value;
        return (
          <button
            key={opt.label}
            type="button"
            title={`Group by ${opt.label}`}
            aria-pressed={active}
            onClick={(e) => {
              e.stopPropagation();
              onChange(opt.value);
            }}
            className={`rounded py-0.5 text-[9px] font-semibold transition ${
              active
                ? "bg-sky-600 text-white"
                : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            {opt.shortLabel}
          </button>
        );
      })}
    </div>
  );
}

export function SingleFieldWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  measures = [],
  brokenMeasureIds,
  fieldRef,
  measureId = null,
  prefix,
  onRemove,
  allowDateGranularity = false,
  onChangeFieldRef,
  children,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  measures?: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  fieldRef: FieldRef | null;
  measureId?: string | null;
  prefix?: string;
  onRemove: () => void;
  allowDateGranularity?: boolean;
  onChangeFieldRef?: (next: FieldRef) => void;
  children?: ReactNode;
}) {
  const resolvedMeta =
    !measureId && fieldRef ? resolveFieldMeta(datasets, fieldRef) : null;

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
      {measureId ? (
        <MeasureChip
          datasets={datasets}
          measures={measures}
          broken={Boolean(brokenMeasureIds?.has(measureId))}
          measureId={measureId}
          onRemove={onRemove}
        />
      ) : fieldRef && resolvedMeta ? (
        <>
          <FieldChip
            meta={resolvedMeta}
            fieldRef={fieldRef}
            prefix={prefix}
            showDateGranularity={allowDateGranularity}
            onRemove={onRemove}
          />
          {allowDateGranularity && onChangeFieldRef && (
            <DateGranularityPills
              meta={resolvedMeta}
              fieldRef={fieldRef}
              onChange={(gran) =>
                onChangeFieldRef(withDateGranularity(fieldRef, gran))
              }
            />
          )}
        </>
      ) : (
        <p className="mt-1.5 text-[11px] italic text-slate-500">
          {placeholder}
        </p>
      )}
      {children}
    </div>
  );
}

export function MultiFieldWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  fields,
  allowDateGranularity = false,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  fields: FieldRef[];
  allowDateGranularity?: boolean;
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
            const granLabel = allowDateGranularity
              ? resolvedDateGranularityLabel(meta, ref)
              : null;
            return (
              <li
                key={`${ref.datasetId}-${ref.column}-${idx}`}
                className={`rounded-md border px-2 py-1 text-[11px] ${
                  meta.missing
                    ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                    : "border-sky-500/40 bg-sky-500/15 text-sky-100"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="min-w-0 truncate">
                    {meta.isCalculated && (
                      <CalculatedColumnBadge className="mr-1" />
                    )}
                    <span className="text-slate-300">{meta.datasetName}.</span>
                    <span className="font-mono font-medium">
                      {meta.columnName}
                    </span>
                    {granLabel && (
                      <span className="ml-1 text-[10px] text-sky-300">
                        ({granLabel})
                      </span>
                    )}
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
                </div>
                {allowDateGranularity && (
                  <DateGranularityPills
                    meta={meta}
                    fieldRef={ref}
                    onChange={(gran) =>
                      onChange(
                        fields.map((item, i) =>
                          i === idx ? withDateGranularity(item, gran) : item,
                        ),
                      )
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function MultiValueWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  measures,
  brokenMeasureIds,
  values,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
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
            if (isMeasureValueField(vf) && vf.measureId) {
              const mMeta = resolveMeasureMeta(measures, datasets, vf.measureId);
              const isBroken = Boolean(brokenMeasureIds?.has(vf.measureId));
              const isAlert = mMeta.missing || isBroken;
              return (
                <li
                  key={`m-${vf.measureId}-${idx}`}
                  className={`rounded-md border p-1.5 text-[11px] ${
                    isAlert
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
                      : "border-emerald-500/40 bg-emerald-500/15 text-emerald-100"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="min-w-0 truncate">
                      <span
                        className={`mr-1 font-semibold ${isAlert ? "text-amber-300" : "text-emerald-300"}`}
                      >
                        Σ
                      </span>
                      <span className="font-medium">{mMeta.name}</span>
                      {mMeta.datasetName && (
                        <span className="ml-1 text-[10px] text-slate-400">
                          ({mMeta.datasetName})
                        </span>
                      )}
                      {mMeta.missing ? (
                        <span className="ml-1 text-[10px]">(missing)</span>
                      ) : isBroken ? (
                        <span className="ml-1 text-[10px]">(broken)</span>
                      ) : null}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label={`Move ${mMeta.name} up`}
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
                        aria-label={`Move ${mMeta.name} down`}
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
                        aria-label={`Remove ${mMeta.name} value`}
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
                </li>
              );
            }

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
                    {meta.isCalculated && (
                      <CalculatedColumnBadge className="mr-1" />
                    )}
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

export function AggregationPills({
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

export function SortByToggle({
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

export function NumericDraftInput({
  label,
  ariaLabel,
  value,
  min,
  max,
  fallback,
  resetKey,
  onCommit,
  inputClassName = "rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100",
}: {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  fallback: number;
  resetKey: string;
  onCommit: (next: number) => void;
  inputClassName?: string;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [resetKey, value]);

  const commit = () => {
    const parsed = Math.min(
      max,
      Math.max(min, Number.parseInt(draft, 10) || fallback),
    );
    setDraft(String(parsed));
    if (parsed !== value) {
      onCommit(parsed);
    }
  };

  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </span>
      <input
        aria-label={ariaLabel}
        type="number"
        min={min}
        max={max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
        className={inputClassName}
      />
    </label>
  );
}

export function SortDirectionToggle({
  label,
  ariaLabel,
  value,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  value: SortDirection;
  onChange: (dir: SortDirection) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </span>
      <div
        role="group"
        aria-label={ariaLabel}
        className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-slate-950 p-0.5"
      >
        <button
          type="button"
          onClick={() => onChange("desc")}
          className={`rounded py-1 text-[10px] font-medium ${
            value === "desc"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          High
        </button>
        <button
          type="button"
          onClick={() => onChange("asc")}
          className={`rounded py-1 text-[10px] font-medium ${
            value === "asc"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Low
        </button>
      </div>
    </div>
  );
}

export function SortAndLimitControls({
  visualId,
  sortDirection,
  limit,
  onSortDirectionChange,
  onLimitChange,
}: {
  visualId: string;
  sortDirection: SortDirection;
  limit: number;
  onSortDirectionChange: (dir: SortDirection) => void;
  onLimitChange: (limit: number) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <SortDirectionToggle
        label="Sort"
        ariaLabel="Chart Sort Direction"
        value={sortDirection}
        onChange={onSortDirectionChange}
      />

      <NumericDraftInput
        label="Top N"
        ariaLabel="Top N Groups"
        value={limit}
        min={1}
        max={200}
        fallback={25}
        resetKey={visualId}
        onCommit={onLimitChange}
      />
    </div>
  );
}

export function LayoutControls({
  layout,
  onChange,
}: {
  layout: GridLayout;
  onChange: (layout: GridLayout) => void;
}) {
  return (
    <div className="space-y-2 border-t border-slate-800 pt-3">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        Visual Layout
      </span>
      <div className="grid grid-cols-4 gap-1">
        {WIDTH_OPTIONS.map((opt) => (
          <button
            key={opt.span}
            type="button"
            onClick={() => onChange({ ...layout, colSpan: opt.span })}
            className={`rounded py-1 text-[10px] font-medium ${
              layout.colSpan === opt.span
                ? "bg-sky-600 text-white"
                : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-100"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-3 gap-1">
        {[1, 2, 3].map((rows) => (
          <button
            key={rows}
            type="button"
            onClick={() => onChange({ ...layout, rowSpan: rows })}
            className={`rounded py-1 text-[10px] font-medium ${
              layout.rowSpan === rows
                ? "bg-sky-600 text-white"
                : "border border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-100"
            }`}
          >
            Height {rows}×
          </button>
        ))}
      </div>
    </div>
  );
}

function MeasureChip({
  datasets,
  measures,
  broken = false,
  measureId,
  onRemove,
}: {
  datasets: DatasetSummary[];
  measures: Measure[];
  broken?: boolean;
  measureId: string;
  onRemove: () => void;
}) {
  const meta = resolveMeasureMeta(measures, datasets, measureId);
  const isAlert = meta.missing || broken;
  return (
    <div
      className={`mt-1.5 flex items-center justify-between gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
        isAlert
          ? "border-amber-500/60 bg-amber-500/15 text-amber-200"
          : "border-emerald-500/40 bg-emerald-500/15 text-emerald-100"
      }`}
    >
      <span className="min-w-0 truncate">
        <span
          className={`mr-1 font-semibold ${isAlert ? "text-amber-300" : "text-emerald-300"}`}
        >
          Σ
        </span>
        <span className="font-medium">{meta.name}</span>
        {meta.datasetName && (
          <span className="ml-1 text-[10px] text-slate-400">
            ({meta.datasetName})
          </span>
        )}
        {meta.missing ? (
          <span className="ml-1 text-[10px]">(missing)</span>
        ) : broken ? (
          <span className="ml-1 text-[10px]">(broken)</span>
        ) : null}
      </span>
      <button
        type="button"
        aria-label={`Clear ${meta.name}`}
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

function FieldChip({
  meta,
  fieldRef,
  prefix,
  showDateGranularity = false,
  onRemove,
}: {
  meta: ResolvedFieldMeta;
  fieldRef: FieldRef;
  prefix?: string;
  showDateGranularity?: boolean;
  onRemove: () => void;
}) {
  const granLabel = showDateGranularity
    ? resolvedDateGranularityLabel(meta, fieldRef)
    : null;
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
        {meta.isCalculated && <CalculatedColumnBadge className="mr-1" />}
        <span className="text-slate-300">{meta.datasetName}.</span>
        <span className="font-mono font-medium">{meta.columnName}</span>
        {granLabel && (
          <span className="ml-1 text-[10px] text-sky-300">({granLabel})</span>
        )}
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
