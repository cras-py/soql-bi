import { useEffect, useState } from "react";
import { CalculatedColumnBadge } from "../CalculatedColumnBadge";
import {
  fieldRefMatches,
  moveTableColumn,
  removeTableColumn,
  resolveFieldMeta,
  toggleTableSort,
  type KpiCardVisualConfig,
  type MatrixVisualConfig,
  type TableVisualConfig,
} from "../../lib/visualFields";
import {
  AggregationPills,
  MultiFieldWell,
  MultiValueWell,
  NUMBER_FORMATS,
  NumericDraftInput,
  SingleFieldWell,
  SortDirectionToggle,
  type InspectorSectionProps,
} from "./InspectorWells";

export function KpiCardInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<KpiCardVisualConfig>) {
  const [prefixDraft, setPrefixDraft] = useState(config.prefix ?? "");
  const [suffixDraft, setSuffixDraft] = useState(config.suffix ?? "");
  const hasMeasure = Boolean(config.measureId);
  const boundMeasure = hasMeasure
    ? measures.find((m) => m.id === config.measureId) ?? null
    : null;

  useEffect(() => {
    setPrefixDraft(config.prefix ?? "");
    setSuffixDraft(config.suffix ?? "");
  }, [visualId, config.prefix, config.suffix]);

  const commitAffixes = () => {
    const nextPrefix = prefixDraft || null;
    const nextSuffix = suffixDraft || null;
    if (nextPrefix !== config.prefix || nextSuffix !== config.suffix) {
      onUpdateConfig({ ...config, prefix: nextPrefix, suffix: nextSuffix });
    }
  };

  return (
    <div className="space-y-3">
      <SingleFieldWell
        label="Value"
        placeholder="Click a field or Measure in Data pane"
        active={activeWell === "valueField"}
        onActivate={() => onSelectWell("valueField")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        fieldRef={config.valueField}
        measureId={config.measureId ?? null}
        prefix={hasMeasure ? undefined : config.aggregation.toUpperCase()}
        onRemove={() =>
          onUpdateConfig({ ...config, valueField: null, measureId: null })
        }
      >
        {!hasMeasure && (
          <AggregationPills
            datasets={datasets}
            fieldRef={config.valueField}
            value={config.aggregation}
            onChange={(aggregation) =>
              onUpdateConfig({ ...config, aggregation })
            }
          />
        )}
      </SingleFieldWell>

      <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Formatting
          </span>
          {boundMeasure &&
            config.format === "auto" &&
            boundMeasure.numberFormat !== "auto" && (
              <span className="text-[10px] text-emerald-300/90">
                Inherits {boundMeasure.numberFormat}
              </span>
            )}
        </div>
        <div
          role="group"
          aria-label="KPI Format"
          className="grid grid-cols-3 gap-1"
        >
          {NUMBER_FORMATS.map((fmt) => (
            <button
              key={fmt.value}
              type="button"
              onClick={() => onUpdateConfig({ ...config, format: fmt.value })}
              className={`rounded py-1 text-[10px] font-medium transition ${
                config.format === fmt.value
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
                  onUpdateConfig({ ...config, decimals: opt.value })
                }
                className={`rounded py-1 text-[10px] font-medium transition ${
                  config.decimals === opt.value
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
              onBlur={commitAffixes}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitAffixes();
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
              onBlur={commitAffixes}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitAffixes();
                }
              }}
              placeholder="e.g. ARR"
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
            />
          </label>
        </div>
      </div>
    </div>
  );
}

export function MatrixInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<MatrixVisualConfig>) {
  return (
    <div className="space-y-3">
      <MultiFieldWell
        label="Rows"
        placeholder="Click fields (or R) to group rows"
        active={activeWell === "rows"}
        onActivate={() => onSelectWell("rows")}
        datasets={datasets}
        fields={config.rows}
        allowDateGranularity
        onChange={(rows) => onUpdateConfig({ ...config, rows })}
      />

      <MultiFieldWell
        label="Columns"
        placeholder="Click fields (or C) to pivot columns"
        active={activeWell === "matrixColumns"}
        onActivate={() => onSelectWell("matrixColumns")}
        datasets={datasets}
        fields={config.columns}
        allowDateGranularity
        onChange={(columns) => onUpdateConfig({ ...config, columns })}
      />

      <MultiValueWell
        label="Values"
        placeholder="Click fields or Measures (or V) for pivot values"
        active={activeWell === "matrixValues"}
        onActivate={() => onSelectWell("matrixValues")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        values={config.values}
        onChange={(values) => onUpdateConfig({ ...config, values })}
      />

      <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
        <label className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300">
          <span>Show Row Totals</span>
          <input
            type="checkbox"
            checked={config.showRowTotals}
            onChange={(e) =>
              onUpdateConfig({ ...config, showRowTotals: e.target.checked })
            }
            className="accent-sky-500"
          />
        </label>
        <label className="flex cursor-pointer items-center justify-between text-[11px] text-slate-300">
          <span>Show Column Totals</span>
          <input
            type="checkbox"
            checked={config.showColumnTotals}
            onChange={(e) =>
              onUpdateConfig({ ...config, showColumnTotals: e.target.checked })
            }
            className="accent-sky-500"
          />
        </label>
      </div>

      <SortDirectionToggle
        label="Row Sort"
        ariaLabel="Matrix Row Sort Direction"
        value={config.sortDirection}
        onChange={(sortDirection) =>
          onUpdateConfig({ ...config, sortDirection })
        }
      />

      <div className="grid grid-cols-2 gap-2">
        <NumericDraftInput
          label="Max Rows"
          ariaLabel="Matrix Max Rows"
          value={config.rowLimit}
          min={1}
          max={500}
          fallback={100}
          resetKey={visualId}
          onCommit={(rowLimit) => onUpdateConfig({ ...config, rowLimit })}
        />
        <NumericDraftInput
          label="Max Cols"
          ariaLabel="Matrix Max Columns"
          value={config.columnLimit}
          min={1}
          max={50}
          fallback={25}
          resetKey={visualId}
          onCommit={(columnLimit) => onUpdateConfig({ ...config, columnLimit })}
        />
      </div>
    </div>
  );
}

export function TableInspectorSection({
  visualId,
  config,
  datasets,
  onUpdateConfig,
}: Omit<
  InspectorSectionProps<TableVisualConfig>,
  "activeWell" | "onSelectWell" | "measures"
>) {
  const sortMeta = config.sortBy
    ? resolveFieldMeta(datasets, config.sortBy)
    : null;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Columns ({config.columns.length})
        </span>
        {config.columns.length === 0 ? (
          <p className="mt-1.5 text-[11px] italic text-slate-500">
            Check fields from any Dataset in the Data pane
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {config.columns.map((colRef, idx) => {
              const meta = resolveFieldMeta(datasets, colRef);
              const isSorted = fieldRefMatches(config.sortBy, colRef);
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
                    {meta.isCalculated && (
                      <CalculatedColumnBadge className="mr-1" />
                    )}
                    <span className="text-slate-400">{meta.datasetName}.</span>
                    <span className="font-mono font-medium">
                      {meta.columnName}
                    </span>
                    {meta.missing && (
                      <span className="ml-1 text-[10px]">(missing)</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title="Sort by this column"
                      aria-label={`Sort by ${meta.datasetName}.${meta.columnName}`}
                      onClick={() =>
                        onUpdateConfig(toggleTableSort(config, colRef))
                      }
                      className={`rounded px-1 text-[10px] ${
                        isSorted
                          ? "text-sky-400"
                          : "text-slate-500 hover:text-slate-200"
                      }`}
                    >
                      {isSorted
                        ? config.sortDirection === "asc"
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
                        onUpdateConfig(moveTableColumn(config, idx, -1))
                      }
                      className="rounded px-1 text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      title="Move column down"
                      aria-label={`Move ${meta.datasetName}.${meta.columnName} down`}
                      disabled={idx === config.columns.length - 1}
                      onClick={() =>
                        onUpdateConfig(moveTableColumn(config, idx, 1))
                      }
                      className="rounded px-1 text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${meta.datasetName}.${meta.columnName}`}
                      onClick={() =>
                        onUpdateConfig(removeTableColumn(config, colRef))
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
          checked={config.showTotals ?? false}
          onChange={(e) =>
            onUpdateConfig({ ...config, showTotals: e.target.checked })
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
            Sort: <span className="text-slate-400">{sortMeta.datasetName}.</span>
            <span className="font-mono text-sky-300">
              {sortMeta.columnName}
            </span>
            {sortMeta.missing ? " (missing)" : ` (${config.sortDirection})`}
          </span>
          <button
            type="button"
            aria-label="Clear Table sort"
            onClick={() => onUpdateConfig({ ...config, sortBy: null })}
            className="shrink-0 text-[10px] text-slate-300 hover:text-rose-300"
          >
            Clear
          </button>
        </div>
      )}

      <NumericDraftInput
        label="Rows per Page"
        ariaLabel="Rows per Page"
        value={config.pageSize}
        min={5}
        max={500}
        fallback={50}
        resetKey={visualId}
        onCommit={(pageSize) => onUpdateConfig({ ...config, pageSize })}
        inputClassName="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
      />
    </div>
  );
}
