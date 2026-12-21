import type { DatasetSummary, Measure, ValueField } from "../../lib/ipc";
import {
  isMeasureValueField,
  type BarChartVisualConfig,
  type CartesianVisualConfig,
  type ComboVisualConfig,
  type DistributionVisualConfig,
  type ScatterVisualConfig,
} from "../../lib/visualFields";
import {
  AggregationPills,
  MultiValueWell,
  NumericDraftInput,
  SingleFieldWell,
  SortAndLimitControls,
  SortByToggle,
  type InspectorSectionProps,
} from "./InspectorWells";

export function BarChartInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<BarChartVisualConfig>) {
  const hasMeasure = Boolean(config.measureId);
  return (
    <div className="space-y-3">
      <SingleFieldWell
        label="X-Axis (Dimension)"
        placeholder="Click a field (or X) in Data pane"
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
        allowDateGranularity
        onChangeFieldRef={(dimension) =>
          onUpdateConfig({ ...config, dimension })
        }
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Y-Axis (Value)"
        placeholder="Click a field or Measure (or Y) in Data pane"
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

      <SortAndLimitControls
        visualId={visualId}
        sortDirection={config.sortDirection}
        limit={config.limit}
        onSortDirectionChange={(sortDirection) =>
          onUpdateConfig({ ...config, sortDirection })
        }
        onLimitChange={(limit) => onUpdateConfig({ ...config, limit })}
      />
    </div>
  );
}

export function CartesianInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<CartesianVisualConfig>) {
  const isHorizontal =
    config.kind === "clusteredBar" || config.kind === "stackedBar";

  return (
    <div className="space-y-3">
      <SingleFieldWell
        label={isHorizontal ? "Y-Axis (Category)" : "X-Axis"}
        placeholder={
          isHorizontal
            ? "Click a field (or Cat) in Data pane"
            : "Click a field (or X) in Data pane"
        }
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
        allowDateGranularity
        onChangeFieldRef={(dimension) =>
          onUpdateConfig({ ...config, dimension })
        }
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Legend (Series)"
        placeholder="Optional series split (or L)"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
        allowDateGranularity
        onChangeFieldRef={(legend) => onUpdateConfig({ ...config, legend })}
        onRemove={() => onUpdateConfig({ ...config, legend: null })}
      />

      <MultiValueWell
        label={isHorizontal ? "X-Axis (Values)" : "Y-Axis (Values)"}
        placeholder="Click fields or Measures (or V) to add values"
        active={activeWell === "values"}
        onActivate={() => onSelectWell("values")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        values={config.values}
        onChange={(values) => onUpdateConfig({ ...config, values })}
      />

      <SortByToggle
        sortBy={config.sortBy}
        onChange={(sortBy) => onUpdateConfig({ ...config, sortBy })}
      />

      <SortAndLimitControls
        visualId={visualId}
        sortDirection={config.sortDirection}
        limit={config.limit}
        onSortDirectionChange={(sortDirection) =>
          onUpdateConfig({ ...config, sortDirection })
        }
        onLimitChange={(limit) => onUpdateConfig({ ...config, limit })}
      />
    </div>
  );
}

export function ComboInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<ComboVisualConfig>) {
  return (
    <div className="space-y-3">
      <SingleFieldWell
        label="X-Axis"
        placeholder="Click a field (or X) in Data pane"
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
        allowDateGranularity
        onChangeFieldRef={(dimension) =>
          onUpdateConfig({ ...config, dimension })
        }
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Column Legend"
        placeholder="Optional series split for columns"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
        allowDateGranularity
        onChangeFieldRef={(legend) => onUpdateConfig({ ...config, legend })}
        onRemove={() => onUpdateConfig({ ...config, legend: null })}
      />

      <MultiValueWell
        label="Column Y-Axis"
        placeholder="Click fields or Measures (or Col) for bars"
        active={activeWell === "columnValues"}
        onActivate={() => onSelectWell("columnValues")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        values={config.columnValues}
        onChange={(columnValues) => onUpdateConfig({ ...config, columnValues })}
      />

      <MultiValueWell
        label="Line Y-Axis"
        placeholder="Click fields or Measures (or Ln) for overlay line"
        active={activeWell === "lineValues"}
        onActivate={() => onSelectWell("lineValues")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        values={config.lineValues}
        onChange={(lineValues) => onUpdateConfig({ ...config, lineValues })}
      />

      <SortByToggle
        sortBy={config.sortBy}
        onChange={(sortBy) => onUpdateConfig({ ...config, sortBy })}
      />

      <SortAndLimitControls
        visualId={visualId}
        sortDirection={config.sortDirection}
        limit={config.limit}
        onSortDirectionChange={(sortDirection) =>
          onUpdateConfig({ ...config, sortDirection })
        }
        onLimitChange={(limit) => onUpdateConfig({ ...config, limit })}
      />
    </div>
  );
}

export function DistributionInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<DistributionVisualConfig>) {
  const hasMeasure = Boolean(config.measureId);
  return (
    <div className="space-y-3">
      <SingleFieldWell
        label={config.kind === "funnel" ? "Stage" : "Category"}
        placeholder="Click a field (or Cat) in Data pane"
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
        allowDateGranularity
        onChangeFieldRef={(dimension) =>
          onUpdateConfig({ ...config, dimension })
        }
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      {config.kind === "treemap" && (
        <SingleFieldWell
          label="Details (Sub-group)"
          placeholder="Optional nested sub-group (or Sub)"
          active={activeWell === "legend"}
          onActivate={() => onSelectWell("legend")}
          datasets={datasets}
          fieldRef={config.legend}
          allowDateGranularity
          onChangeFieldRef={(legend) => onUpdateConfig({ ...config, legend })}
          onRemove={() => onUpdateConfig({ ...config, legend: null })}
        />
      )}

      <SingleFieldWell
        label="Values"
        placeholder="Click a field or Measure (or Val) in Data pane"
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

      <SortAndLimitControls
        visualId={visualId}
        sortDirection={config.sortDirection}
        limit={config.limit}
        onSortDirectionChange={(sortDirection) =>
          onUpdateConfig({ ...config, sortDirection })
        }
        onLimitChange={(limit) => onUpdateConfig({ ...config, limit })}
      />
    </div>
  );
}

function ScatterMetricWell({
  label,
  placeholder,
  active,
  onActivate,
  datasets,
  measures,
  brokenMeasureIds,
  grouped,
  valueField,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  grouped: boolean;
  valueField: ValueField | null;
  onChange: (next: ValueField | null) => void;
}) {
  const isMeasure = isMeasureValueField(valueField);
  return (
    <SingleFieldWell
      label={label}
      placeholder={placeholder}
      active={active}
      onActivate={onActivate}
      datasets={datasets}
      measures={measures}
      brokenMeasureIds={brokenMeasureIds}
      fieldRef={isMeasure ? null : (valueField?.field ?? null)}
      measureId={isMeasure ? (valueField?.measureId ?? null) : null}
      prefix={
        grouped && !isMeasure ? valueField?.aggregation.toUpperCase() : undefined
      }
      onRemove={() => onChange(null)}
    >
      {grouped && valueField && !isMeasure && (
        <AggregationPills
          datasets={datasets}
          fieldRef={valueField.field}
          value={valueField.aggregation}
          onChange={(aggregation) => onChange({ ...valueField, aggregation })}
        />
      )}
    </SingleFieldWell>
  );
}

export function ScatterInspectorSection({
  visualId,
  config,
  datasets,
  measures,
  brokenMeasureIds,
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<ScatterVisualConfig>) {
  const grouped = config.detail !== null;
  return (
    <div className="space-y-3">
      <ScatterMetricWell
        label="X-Axis"
        placeholder="Click a numeric field or Measure (or X)"
        active={activeWell === "xField"}
        onActivate={() => onSelectWell("xField")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        grouped={grouped}
        valueField={config.xField}
        onChange={(xField) => onUpdateConfig({ ...config, xField })}
      />

      <ScatterMetricWell
        label="Y-Axis"
        placeholder="Click a numeric field or Measure (or Y)"
        active={activeWell === "yField"}
        onActivate={() => onSelectWell("yField")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        grouped={grouped}
        valueField={config.yField}
        onChange={(yField) => onUpdateConfig({ ...config, yField })}
      />

      <ScatterMetricWell
        label="Size (Bubble)"
        placeholder="Optional bubble size field or Measure (or Sz)"
        active={activeWell === "sizeField"}
        onActivate={() => onSelectWell("sizeField")}
        datasets={datasets}
        measures={measures}
        brokenMeasureIds={brokenMeasureIds}
        grouped={grouped}
        valueField={config.sizeField}
        onChange={(sizeField) => onUpdateConfig({ ...config, sizeField })}
      />

      <SingleFieldWell
        label="Values / Detail"
        placeholder="Optional grouping entity (or D)"
        active={activeWell === "detail"}
        onActivate={() => onSelectWell("detail")}
        datasets={datasets}
        fieldRef={config.detail}
        allowDateGranularity
        onChangeFieldRef={(detail) => onUpdateConfig({ ...config, detail })}
        onRemove={() => onUpdateConfig({ ...config, detail: null })}
      />

      <SingleFieldWell
        label="Legend"
        placeholder="Optional color series"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
        allowDateGranularity
        onChangeFieldRef={(legend) => onUpdateConfig({ ...config, legend })}
        onRemove={() => onUpdateConfig({ ...config, legend: null })}
      />

      <NumericDraftInput
        label="Max Points"
        ariaLabel="Max Points"
        value={config.limit}
        min={1}
        max={1000}
        fallback={200}
        resetKey={visualId}
        onCommit={(limit) => onUpdateConfig({ ...config, limit })}
        inputClassName="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-xs text-slate-100"
      />
    </div>
  );
}
