import type { DatasetSummary, ValueField } from "../../lib/ipc";
import type {
  BarChartVisualConfig,
  CartesianVisualConfig,
  ComboVisualConfig,
  DistributionVisualConfig,
  ScatterVisualConfig,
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
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<BarChartVisualConfig>) {
  return (
    <div className="space-y-3">
      <SingleFieldWell
        label="X-Axis (Dimension)"
        placeholder="Click a field (or X) in Data pane"
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Y-Axis (Value)"
        placeholder="Click a field (or Y) in Data pane"
        active={activeWell === "valueField"}
        onActivate={() => onSelectWell("valueField")}
        datasets={datasets}
        fieldRef={config.valueField}
        prefix={config.aggregation.toUpperCase()}
        onRemove={() => onUpdateConfig({ ...config, valueField: null })}
      >
        <AggregationPills
          datasets={datasets}
          fieldRef={config.valueField}
          value={config.aggregation}
          onChange={(aggregation) => onUpdateConfig({ ...config, aggregation })}
        />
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
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Legend (Series)"
        placeholder="Optional series split (or L)"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
        onRemove={() => onUpdateConfig({ ...config, legend: null })}
      />

      <MultiValueWell
        label={isHorizontal ? "X-Axis (Values)" : "Y-Axis (Values)"}
        placeholder="Click fields (or V) to add one or more measures"
        active={activeWell === "values"}
        onActivate={() => onSelectWell("values")}
        datasets={datasets}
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
        onRemove={() => onUpdateConfig({ ...config, dimension: null })}
      />

      <SingleFieldWell
        label="Column Legend"
        placeholder="Optional series split for columns"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
        onRemove={() => onUpdateConfig({ ...config, legend: null })}
      />

      <MultiValueWell
        label="Column Y-Axis"
        placeholder="Click fields (or Col) for bars"
        active={activeWell === "columnValues"}
        onActivate={() => onSelectWell("columnValues")}
        datasets={datasets}
        values={config.columnValues}
        onChange={(columnValues) => onUpdateConfig({ ...config, columnValues })}
      />

      <MultiValueWell
        label="Line Y-Axis"
        placeholder="Click fields (or Ln) for overlay line"
        active={activeWell === "lineValues"}
        onActivate={() => onSelectWell("lineValues")}
        datasets={datasets}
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
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<DistributionVisualConfig>) {
  return (
    <div className="space-y-3">
      <SingleFieldWell
        label={config.kind === "funnel" ? "Stage" : "Category"}
        placeholder="Click a field (or Cat) in Data pane"
        active={activeWell === "dimension"}
        onActivate={() => onSelectWell("dimension")}
        datasets={datasets}
        fieldRef={config.dimension}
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
          onRemove={() => onUpdateConfig({ ...config, legend: null })}
        />
      )}

      <SingleFieldWell
        label="Values"
        placeholder="Click a field (or Val) in Data pane"
        active={activeWell === "valueField"}
        onActivate={() => onSelectWell("valueField")}
        datasets={datasets}
        fieldRef={config.valueField}
        prefix={config.aggregation.toUpperCase()}
        onRemove={() => onUpdateConfig({ ...config, valueField: null })}
      >
        <AggregationPills
          datasets={datasets}
          fieldRef={config.valueField}
          value={config.aggregation}
          onChange={(aggregation) => onUpdateConfig({ ...config, aggregation })}
        />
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
  grouped,
  valueField,
  onChange,
}: {
  label: string;
  placeholder: string;
  active: boolean;
  onActivate: () => void;
  datasets: DatasetSummary[];
  grouped: boolean;
  valueField: ValueField | null;
  onChange: (next: ValueField | null) => void;
}) {
  return (
    <SingleFieldWell
      label={label}
      placeholder={placeholder}
      active={active}
      onActivate={onActivate}
      datasets={datasets}
      fieldRef={valueField?.field ?? null}
      prefix={grouped ? valueField?.aggregation.toUpperCase() : undefined}
      onRemove={() => onChange(null)}
    >
      {grouped && valueField && (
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
  activeWell,
  onSelectWell,
  onUpdateConfig,
}: InspectorSectionProps<ScatterVisualConfig>) {
  const grouped = config.detail !== null;
  return (
    <div className="space-y-3">
      <ScatterMetricWell
        label="X-Axis"
        placeholder="Click a numeric field (or X)"
        active={activeWell === "xField"}
        onActivate={() => onSelectWell("xField")}
        datasets={datasets}
        grouped={grouped}
        valueField={config.xField}
        onChange={(xField) => onUpdateConfig({ ...config, xField })}
      />

      <ScatterMetricWell
        label="Y-Axis"
        placeholder="Click a numeric field (or Y)"
        active={activeWell === "yField"}
        onActivate={() => onSelectWell("yField")}
        datasets={datasets}
        grouped={grouped}
        valueField={config.yField}
        onChange={(yField) => onUpdateConfig({ ...config, yField })}
      />

      <ScatterMetricWell
        label="Size (Bubble)"
        placeholder="Optional bubble size field (or Sz)"
        active={activeWell === "sizeField"}
        onActivate={() => onSelectWell("sizeField")}
        datasets={datasets}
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
        onRemove={() => onUpdateConfig({ ...config, detail: null })}
      />

      <SingleFieldWell
        label="Legend"
        placeholder="Optional color series"
        active={activeWell === "legend"}
        onActivate={() => onSelectWell("legend")}
        datasets={datasets}
        fieldRef={config.legend}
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
