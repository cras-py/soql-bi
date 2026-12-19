import type {
  Aggregation,
  CartesianVisualFields,
  ChartSortBy,
  DatasetColumn,
  DatasetSummary,
  DistributionVisualFields,
  FieldRef,
  GridLayout,
  NumberFormat,
  SortDirection,
  ValueField,
  Visual,
  VisualConfig,
  VisualKind,
} from "./ipc";

export type BarWell = "dimension" | "valueField";

export type ActiveWell =
  | "dimension"
  | "legend"
  | "values"
  | "columnValues"
  | "lineValues"
  | "valueField"
  | "xField"
  | "yField"
  | "sizeField"
  | "detail"
  | "columns"
  | "rows"
  | "matrixColumns"
  | "matrixValues";

export interface DatasetField {
  field: FieldRef;
  column: DatasetColumn;
}

export type TableVisualConfig = Extract<VisualConfig, { kind: "table" }>;
export type BarChartVisualConfig = Extract<VisualConfig, { kind: "barChart" }>;
export type CartesianVisualKind =
  | "clusteredColumn"
  | "stackedColumn"
  | "clusteredBar"
  | "stackedBar"
  | "line"
  | "area";
export type CartesianVisualConfig = Extract<
  VisualConfig,
  { kind: CartesianVisualKind }
>;
export type DistributionVisualKind = "pie" | "donut" | "funnel" | "treemap";
export type DistributionVisualConfig = Extract<
  VisualConfig,
  { kind: DistributionVisualKind }
>;
export type ComboVisualConfig = Extract<VisualConfig, { kind: "combo" }>;
export type KpiCardVisualConfig = Extract<VisualConfig, { kind: "kpiCard" }>;
export type ScatterVisualConfig = Extract<VisualConfig, { kind: "scatter" }>;
export type MatrixVisualConfig = Extract<VisualConfig, { kind: "matrix" }>;

export interface VisualKindMeta {
  kind: Exclude<VisualKind, "barChart">;
  label: string;
  shortBadge: string;
  group: "core" | "summary" | "tabular";
  defaultLayout: GridLayout;
}

export const GALLERY_VISUAL_KINDS: VisualKindMeta[] = [
  {
    kind: "clusteredColumn",
    label: "Clustered Column",
    shortBadge: "Column",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "stackedColumn",
    label: "Stacked Column",
    shortBadge: "Stacked Col",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "clusteredBar",
    label: "Clustered Bar",
    shortBadge: "Bar",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "stackedBar",
    label: "Stacked Bar",
    shortBadge: "Stacked Bar",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "line",
    label: "Line",
    shortBadge: "Line",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "area",
    label: "Area",
    shortBadge: "Area",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "combo",
    label: "Combo",
    shortBadge: "Combo",
    group: "core",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "kpiCard",
    label: "KPI Card",
    shortBadge: "KPI",
    group: "summary",
    defaultLayout: { colSpan: 4, rowSpan: 1 },
  },
  {
    kind: "pie",
    label: "Pie",
    shortBadge: "Pie",
    group: "summary",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "donut",
    label: "Donut",
    shortBadge: "Donut",
    group: "summary",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "funnel",
    label: "Funnel",
    shortBadge: "Funnel",
    group: "summary",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "treemap",
    label: "Treemap",
    shortBadge: "Treemap",
    group: "summary",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "scatter",
    label: "Scatter",
    shortBadge: "Scatter",
    group: "summary",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "table",
    label: "Table",
    shortBadge: "Table",
    group: "tabular",
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  },
  {
    kind: "matrix",
    label: "Matrix",
    shortBadge: "Matrix",
    group: "tabular",
    defaultLayout: { colSpan: 8, rowSpan: 1 },
  },
];

export function getVisualKindMeta(kind: VisualKind): {
  label: string;
  shortBadge: string;
  defaultLayout: GridLayout;
} {
  if (kind === "barChart") {
    return {
      label: "Bar Chart",
      shortBadge: "Bar",
      defaultLayout: { colSpan: 6, rowSpan: 1 },
    };
  }
  const found = GALLERY_VISUAL_KINDS.find((m) => m.kind === kind);
  return (
    found ?? {
      label: kind,
      shortBadge: kind,
      defaultLayout: { colSpan: 6, rowSpan: 1 },
    }
  );
}

export function isCartesianConfig(
  config: VisualConfig,
): config is CartesianVisualConfig {
  return (
    config.kind === "clusteredColumn" ||
    config.kind === "stackedColumn" ||
    config.kind === "clusteredBar" ||
    config.kind === "stackedBar" ||
    config.kind === "line" ||
    config.kind === "area"
  );
}

export function isDistributionConfig(
  config: VisualConfig,
): config is DistributionVisualConfig {
  return (
    config.kind === "pie" ||
    config.kind === "donut" ||
    config.kind === "funnel" ||
    config.kind === "treemap"
  );
}

export function isNumericDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return (
    upper === "BIGINT" || upper === "DOUBLE" || upper.startsWith("DECIMAL")
  );
}

export function isDateDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return upper === "DATE" || upper === "TIMESTAMPTZ";
}

export function defaultAggregationForType(
  duckdbType: string | null | undefined,
): Aggregation {
  return duckdbType && isNumericDuckDbType(duckdbType) ? "sum" : "count";
}

export function fieldRefMatches(
  a: FieldRef | null | undefined,
  b: FieldRef | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.datasetId === b.datasetId &&
    a.column.toLowerCase() === b.column.toLowerCase()
  );
}

export interface ResolvedFieldMeta {
  datasetName: string;
  columnName: string;
  duckdbType: string | null;
  salesforceType: string | null;
  missing: boolean;
}

export function resolveFieldMeta(
  datasets: DatasetSummary[],
  ref: FieldRef,
): ResolvedFieldMeta {
  const ds = datasets.find((d) => d.id === ref.datasetId);
  if (!ds) {
    return {
      datasetName: ref.datasetId,
      columnName: ref.column,
      duckdbType: null,
      salesforceType: null,
      missing: true,
    };
  }
  const col = ds.columns.find(
    (c) => c.name.toLowerCase() === ref.column.toLowerCase(),
  );
  if (!col) {
    return {
      datasetName: ds.name,
      columnName: ref.column,
      duckdbType: null,
      salesforceType: null,
      missing: true,
    };
  }
  return {
    datasetName: ds.name,
    columnName: col.name,
    duckdbType: col.duckdbType,
    salesforceType: col.salesforceType,
    missing: false,
  };
}

export function createDefaultVisualConfig(kind: VisualKind): VisualConfig {
  switch (kind) {
    case "table":
      return {
        kind: "table",
        columns: [],
        sortBy: null,
        sortDirection: "desc",
        pageSize: 50,
        showTotals: true,
      };
    case "barChart":
      return {
        kind: "barChart",
        dimension: null,
        valueField: null,
        aggregation: "sum",
        sortDirection: "desc",
        limit: 25,
      };
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
      return {
        kind,
        dimension: null,
        legend: null,
        values: [],
        sortBy: "value",
        sortDirection: "desc",
        limit: 25,
      };
    case "line":
    case "area":
      return {
        kind,
        dimension: null,
        legend: null,
        values: [],
        sortBy: "category",
        sortDirection: "asc",
        limit: 50,
      };
    case "combo":
      return {
        kind: "combo",
        dimension: null,
        legend: null,
        columnValues: [],
        lineValues: [],
        sortBy: "value",
        sortDirection: "desc",
        limit: 25,
      };
    case "kpiCard":
      return {
        kind: "kpiCard",
        valueField: null,
        aggregation: "sum",
        format: "auto",
        decimals: null,
        prefix: null,
        suffix: null,
      };
    case "pie":
    case "donut":
    case "funnel":
      return {
        kind,
        dimension: null,
        valueField: null,
        aggregation: "sum",
        sortDirection: "desc",
        limit: 15,
      };
    case "treemap":
      return {
        kind: "treemap",
        dimension: null,
        legend: null,
        valueField: null,
        aggregation: "sum",
        sortDirection: "desc",
        limit: 25,
      };
    case "scatter":
      return {
        kind: "scatter",
        detail: null,
        legend: null,
        xField: null,
        yField: null,
        sizeField: null,
        limit: 200,
      };
    case "matrix":
      return {
        kind: "matrix",
        rows: [],
        columns: [],
        values: [],
        sortDirection: "desc",
        rowLimit: 100,
        columnLimit: 25,
        showRowTotals: true,
        showColumnTotals: true,
      };
  }
}

export function defaultActiveWellForConfig(config: VisualConfig): ActiveWell {
  switch (config.kind) {
    case "table":
      return "columns";
    case "barChart":
      return config.dimension ? "valueField" : "dimension";
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
    case "line":
    case "area":
      return config.dimension ? "values" : "dimension";
    case "combo":
      if (!config.dimension) return "dimension";
      return config.columnValues.length === 0 ? "columnValues" : "lineValues";
    case "kpiCard":
      return "valueField";
    case "pie":
    case "donut":
    case "funnel":
    case "treemap":
      return config.dimension ? "valueField" : "dimension";
    case "scatter":
      if (!config.xField) return "xField";
      if (!config.yField) return "yField";
      return "sizeField";
    case "matrix":
      if (config.rows.length === 0) return "rows";
      if (config.values.length === 0) return "matrixValues";
      return "matrixColumns";
  }
}

export function isCrossFilterValidForVisual(
  config: VisualConfig,
  filterField: FieldRef,
): boolean {
  switch (config.kind) {
    case "table":
      return config.columns.some((c) => fieldRefMatches(c, filterField));
    case "barChart":
    case "pie":
    case "donut":
    case "funnel":
    case "treemap":
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
    case "line":
    case "area":
    case "combo":
      return fieldRefMatches(config.dimension, filterField);
    case "scatter":
      return fieldRefMatches(config.detail ?? config.legend, filterField);
    case "matrix":
      return (
        config.rows.some((r) => fieldRefMatches(r, filterField)) ||
        config.columns.some((c) => fieldRefMatches(c, filterField))
      );
    case "kpiCard":
      return false;
  }
}

export function toggleTableColumn(
  config: TableVisualConfig,
  field: FieldRef,
): TableVisualConfig {
  const exists = config.columns.some((c) => fieldRefMatches(c, field));
  if (exists) {
    return removeTableColumn(config, field);
  }
  return {
    ...config,
    columns: [...config.columns, field],
  };
}

export function removeTableColumn(
  config: TableVisualConfig,
  field: FieldRef,
): TableVisualConfig {
  return {
    ...config,
    columns: config.columns.filter((c) => !fieldRefMatches(c, field)),
    sortBy: fieldRefMatches(config.sortBy, field) ? null : config.sortBy,
  };
}

export function moveTableColumn(
  config: TableVisualConfig,
  index: number,
  delta: number,
): TableVisualConfig {
  return { ...config, columns: moveListItem(config.columns, index, delta) };
}

export function toggleTableSort(
  config: TableVisualConfig,
  field: FieldRef,
): TableVisualConfig {
  const isSame = fieldRefMatches(config.sortBy, field);
  const nextDirection =
    isSame && config.sortDirection === "desc" ? "asc" : "desc";
  return {
    ...config,
    sortBy: field,
    sortDirection: nextDirection,
  };
}

export function moveListItem<T>(list: T[], index: number, delta: number): T[] {
  const nextIdx = index + delta;
  if (nextIdx < 0 || nextIdx >= list.length) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(index, 1);
  next.splice(nextIdx, 0, moved);
  return next;
}

export function addFieldIfMissing(
  list: FieldRef[],
  field: FieldRef,
): FieldRef[] {
  if (list.some((c) => fieldRefMatches(c, field))) {
    return list;
  }
  return [...list, field];
}

export function addValueField(
  list: ValueField[],
  target: DatasetField,
): ValueField[] {
  const agg = defaultAggregationForType(target.column.duckdbType);
  const exists = list.some(
    (v) => fieldRefMatches(v.field, target.field) && v.aggregation === agg,
  );
  if (exists) {
    return list;
  }
  return [...list, { field: target.field, aggregation: agg }];
}

export function assignBarWellField(
  config: BarChartVisualConfig,
  well: BarWell,
  target: DatasetField,
): BarChartVisualConfig {
  if (well === "dimension") {
    return { ...config, dimension: target.field };
  }
  const isNum = isNumericDuckDbType(target.column.duckdbType);
  return {
    ...config,
    valueField: target.field,
    aggregation: isNum
      ? config.aggregation === "count"
        ? "sum"
        : config.aggregation
      : "count",
  };
}

export function assignFieldToVisualWell(
  config: VisualConfig,
  well: ActiveWell,
  target: DatasetField,
): { config: VisualConfig; nextWell: ActiveWell } {
  const isNum = isNumericDuckDbType(target.column.duckdbType);
  const defaultAgg: Aggregation = isNum ? "sum" : "count";

  switch (config.kind) {
    case "table":
      return {
        config: toggleTableColumn(config, target.field),
        nextWell: "columns",
      };
    case "barChart": {
      const barWell: BarWell = well === "valueField" ? "valueField" : "dimension";
      return {
        config: assignBarWellField(config, barWell, target),
        nextWell: barWell === "dimension" ? "valueField" : "dimension",
      };
    }
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
    case "line":
    case "area": {
      if (well === "dimension") {
        const shouldSortCategory =
          (config.kind === "line" || config.kind === "area") &&
          isDateDuckDbType(target.column.duckdbType);
        return {
          config: {
            ...config,
            dimension: target.field,
            sortBy: shouldSortCategory ? "category" : config.sortBy,
            sortDirection: shouldSortCategory ? "asc" : config.sortDirection,
          },
          nextWell: "values",
        };
      }
      if (well === "legend") {
        return {
          config: { ...config, legend: target.field },
          nextWell: config.values.length === 0 ? "values" : "legend",
        };
      }
      return {
        config: { ...config, values: addValueField(config.values, target) },
        nextWell: "values",
      };
    }
    case "combo": {
      if (well === "dimension") {
        return {
          config: { ...config, dimension: target.field },
          nextWell:
            config.columnValues.length === 0 ? "columnValues" : "lineValues",
        };
      }
      if (well === "legend") {
        return {
          config: { ...config, legend: target.field },
          nextWell: "columnValues",
        };
      }
      if (well === "lineValues") {
        return {
          config: {
            ...config,
            lineValues: addValueField(config.lineValues, target),
          },
          nextWell: "lineValues",
        };
      }
      return {
        config: {
          ...config,
          columnValues: addValueField(config.columnValues, target),
        },
        nextWell: config.lineValues.length === 0 ? "lineValues" : "columnValues",
      };
    }
    case "kpiCard": {
      const nextAgg: Aggregation = isNum
        ? config.aggregation === "count"
          ? "sum"
          : config.aggregation
        : "count";
      const nextFormat: NumberFormat =
        config.format === "auto" &&
        target.column.salesforceType?.toLowerCase() === "currency"
          ? "currency"
          : config.format === "auto" &&
              target.column.salesforceType?.toLowerCase() === "percent"
            ? "percent"
            : config.format;
      return {
        config: {
          ...config,
          valueField: target.field,
          aggregation: nextAgg,
          format: nextFormat,
        },
        nextWell: "valueField",
      };
    }
    case "pie":
    case "donut":
    case "funnel": {
      if (well === "valueField") {
        return {
          config: {
            ...config,
            valueField: target.field,
            aggregation: isNum
              ? config.aggregation === "count"
                ? "sum"
                : config.aggregation
              : "count",
          },
          nextWell: "dimension",
        };
      }
      return {
        config: { ...config, dimension: target.field },
        nextWell: "valueField",
      };
    }
    case "treemap": {
      if (well === "legend") {
        return {
          config: { ...config, legend: target.field },
          nextWell: "valueField",
        };
      }
      if (well === "valueField") {
        return {
          config: {
            ...config,
            valueField: target.field,
            aggregation: isNum
              ? config.aggregation === "count"
                ? "sum"
                : config.aggregation
              : "count",
          },
          nextWell: "dimension",
        };
      }
      return {
        config: { ...config, dimension: target.field },
        nextWell: "valueField",
      };
    }
    case "scatter": {
      if (well === "detail") {
        return {
          config: { ...config, detail: target.field },
          nextWell: !config.xField ? "xField" : "yField",
        };
      }
      if (well === "legend") {
        return {
          config: { ...config, legend: target.field },
          nextWell: !config.xField ? "xField" : "yField",
        };
      }
      if (well === "yField") {
        return {
          config: {
            ...config,
            yField: { field: target.field, aggregation: defaultAgg },
          },
          nextWell: "sizeField",
        };
      }
      if (well === "sizeField") {
        return {
          config: {
            ...config,
            sizeField: { field: target.field, aggregation: defaultAgg },
          },
          nextWell: "detail",
        };
      }
      return {
        config: {
          ...config,
          xField: { field: target.field, aggregation: defaultAgg },
        },
        nextWell: "yField",
      };
    }
    case "matrix": {
      if (well === "rows") {
        return {
          config: { ...config, rows: addFieldIfMissing(config.rows, target.field) },
          nextWell: config.values.length === 0 ? "matrixValues" : "rows",
        };
      }
      if (well === "matrixColumns") {
        return {
          config: {
            ...config,
            columns: addFieldIfMissing(config.columns, target.field),
          },
          nextWell: config.values.length === 0 ? "matrixValues" : "matrixColumns",
        };
      }
      return {
        config: {
          ...config,
          values: addValueField(config.values, target),
        },
        nextWell: "matrixValues",
      };
    }
  }
}

interface ExtractedBindings {
  primaryDimension: FieldRef | null;
  secondaryDimension: FieldRef | null;
  scatterDetail: FieldRef | null;
  rowDimensions: FieldRef[];
  columnDimensions: FieldRef[];
  values: ValueField[];
  secondaryValues: ValueField[];
  scatterX: ValueField | null;
  scatterY: ValueField | null;
  scatterSize: ValueField | null;
  allFields: FieldRef[];
  sortBy: ChartSortBy | null;
  sortDirection: SortDirection;
  limit: number;
  pageSize: number;
  showTotals: boolean;
}

function pushUniqueRef(list: FieldRef[], ref: FieldRef | null | undefined) {
  if (!ref) return;
  if (!list.some((existing) => fieldRefMatches(existing, ref))) {
    list.push(ref);
  }
}

function extractBindings(
  config: VisualConfig,
  datasets: DatasetSummary[],
): ExtractedBindings {
  const allFields: FieldRef[] = [];
  const base: ExtractedBindings = {
    primaryDimension: null,
    secondaryDimension: null,
    scatterDetail: null,
    rowDimensions: [],
    columnDimensions: [],
    values: [],
    secondaryValues: [],
    scatterX: null,
    scatterY: null,
    scatterSize: null,
    allFields,
    sortBy: null,
    sortDirection: "desc",
    limit: 25,
    pageSize: 50,
    showTotals: true,
  };

  switch (config.kind) {
    case "table": {
      for (const c of config.columns) pushUniqueRef(allFields, c);
      const numericCols: FieldRef[] = [];
      const nonNumericCols: FieldRef[] = [];
      for (const ref of config.columns) {
        const meta = resolveFieldMeta(datasets, ref);
        if (meta.duckdbType && isNumericDuckDbType(meta.duckdbType)) {
          numericCols.push(ref);
        } else {
          nonNumericCols.push(ref);
        }
      }
      base.primaryDimension = nonNumericCols[0] ?? config.columns[0] ?? null;
      base.secondaryDimension = nonNumericCols[1] ?? null;
      base.scatterDetail = nonNumericCols[0] ?? null;
      base.rowDimensions = nonNumericCols.length > 0 ? [nonNumericCols[0]] : [];
      base.columnDimensions =
        nonNumericCols.length > 1 ? [nonNumericCols[1]] : [];
      if (numericCols.length > 0) {
        base.values = numericCols.map((field) => ({
          field,
          aggregation: "sum" as const,
        }));
      } else if (config.columns.length > 0) {
        const fallback = config.columns[1] ?? config.columns[0];
        base.values = [{ field: fallback, aggregation: "count" }];
      }
      base.sortDirection = config.sortDirection;
      base.pageSize = config.pageSize;
      base.showTotals = config.showTotals ?? true;
      break;
    }
    case "barChart": {
      pushUniqueRef(allFields, config.dimension);
      pushUniqueRef(allFields, config.valueField);
      base.primaryDimension = config.dimension;
      base.scatterDetail = config.dimension;
      if (config.dimension) base.rowDimensions = [config.dimension];
      if (config.valueField) {
        base.values = [
          { field: config.valueField, aggregation: config.aggregation },
        ];
      }
      base.sortDirection = config.sortDirection;
      base.limit = config.limit;
      break;
    }
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
    case "line":
    case "area": {
      pushUniqueRef(allFields, config.dimension);
      pushUniqueRef(allFields, config.legend);
      for (const v of config.values) pushUniqueRef(allFields, v.field);
      base.primaryDimension = config.dimension;
      base.secondaryDimension = config.legend;
      base.scatterDetail = config.dimension;
      if (config.dimension) base.rowDimensions = [config.dimension];
      if (config.legend) base.columnDimensions = [config.legend];
      base.values = [...config.values];
      base.sortBy = config.sortBy;
      base.sortDirection = config.sortDirection;
      base.limit = config.limit;
      break;
    }
    case "combo": {
      pushUniqueRef(allFields, config.dimension);
      pushUniqueRef(allFields, config.legend);
      for (const v of config.columnValues) pushUniqueRef(allFields, v.field);
      for (const v of config.lineValues) pushUniqueRef(allFields, v.field);
      base.primaryDimension = config.dimension;
      base.secondaryDimension = config.legend;
      base.scatterDetail = config.dimension;
      if (config.dimension) base.rowDimensions = [config.dimension];
      if (config.legend) base.columnDimensions = [config.legend];
      base.values = [...config.columnValues];
      base.secondaryValues = [...config.lineValues];
      base.sortBy = config.sortBy;
      base.sortDirection = config.sortDirection;
      base.limit = config.limit;
      break;
    }
    case "kpiCard": {
      pushUniqueRef(allFields, config.valueField);
      if (config.valueField) {
        base.values = [
          { field: config.valueField, aggregation: config.aggregation },
        ];
      }
      break;
    }
    case "pie":
    case "donut":
    case "funnel": {
      pushUniqueRef(allFields, config.dimension);
      pushUniqueRef(allFields, config.valueField);
      base.primaryDimension = config.dimension;
      base.scatterDetail = config.dimension;
      if (config.dimension) base.rowDimensions = [config.dimension];
      if (config.valueField) {
        base.values = [
          { field: config.valueField, aggregation: config.aggregation },
        ];
      }
      base.sortDirection = config.sortDirection;
      base.limit = config.limit;
      break;
    }
    case "treemap": {
      pushUniqueRef(allFields, config.dimension);
      pushUniqueRef(allFields, config.legend);
      pushUniqueRef(allFields, config.valueField);
      base.primaryDimension = config.dimension;
      base.secondaryDimension = config.legend;
      base.scatterDetail = config.dimension;
      if (config.dimension) base.rowDimensions = [config.dimension];
      if (config.legend) base.columnDimensions = [config.legend];
      if (config.valueField) {
        base.values = [
          { field: config.valueField, aggregation: config.aggregation },
        ];
      }
      base.sortDirection = config.sortDirection;
      base.limit = config.limit;
      break;
    }
    case "scatter": {
      pushUniqueRef(allFields, config.detail);
      pushUniqueRef(allFields, config.legend);
      pushUniqueRef(allFields, config.xField?.field);
      pushUniqueRef(allFields, config.yField?.field);
      pushUniqueRef(allFields, config.sizeField?.field);
      base.primaryDimension = config.detail ?? config.legend;
      base.secondaryDimension = config.detail ? config.legend : null;
      base.scatterDetail = config.detail;
      if (base.primaryDimension) base.rowDimensions = [base.primaryDimension];
      if (base.secondaryDimension)
        base.columnDimensions = [base.secondaryDimension];
      base.scatterX = config.xField;
      base.scatterY = config.yField;
      base.scatterSize = config.sizeField;
      const vals: ValueField[] = [];
      if (config.xField) vals.push(config.xField);
      if (config.yField) vals.push(config.yField);
      if (config.sizeField) vals.push(config.sizeField);
      base.values = vals;
      base.limit = config.limit;
      break;
    }
    case "matrix": {
      for (const r of config.rows) pushUniqueRef(allFields, r);
      for (const c of config.columns) pushUniqueRef(allFields, c);
      for (const v of config.values) pushUniqueRef(allFields, v.field);
      base.primaryDimension = config.rows[0] ?? config.columns[0] ?? null;
      base.secondaryDimension =
        config.rows.length > 0 ? (config.columns[0] ?? null) : null;
      base.scatterDetail = base.primaryDimension;
      base.rowDimensions = [...config.rows];
      base.columnDimensions = [...config.columns];
      base.values = [...config.values];
      base.sortDirection = config.sortDirection;
      break;
    }
  }

  return base;
}

export function convertVisualKind(
  visual: Visual,
  nextKind: VisualKind,
  datasets: DatasetSummary[],
): VisualConfig {
  if (visual.config.kind === nextKind) {
    return visual.config;
  }

  const b = extractBindings(visual.config, datasets);
  const combinedValues: ValueField[] = [...b.values, ...b.secondaryValues];
  const firstValue = combinedValues[0] ?? null;

  switch (nextKind) {
    case "table":
      return {
        kind: "table",
        columns: b.allFields,
        sortBy: firstValue?.field ?? b.allFields[0] ?? null,
        sortDirection: b.sortDirection,
        pageSize: b.pageSize,
        showTotals: b.showTotals,
      };
    case "barChart": {
      const valField = firstValue?.field ?? null;
      const valMeta = valField ? resolveFieldMeta(datasets, valField) : null;
      const agg =
        firstValue?.aggregation ??
        defaultAggregationForType(valMeta?.duckdbType);
      return {
        kind: "barChart",
        dimension: b.primaryDimension,
        valueField: valField,
        aggregation: agg,
        sortDirection: b.sortDirection,
        limit: Math.min(200, Math.max(1, b.limit)),
      };
    }
    case "clusteredColumn":
    case "stackedColumn":
    case "clusteredBar":
    case "stackedBar":
    case "line":
    case "area": {
      const dimMeta = b.primaryDimension
        ? resolveFieldMeta(datasets, b.primaryDimension)
        : null;
      const isLineOrArea = nextKind === "line" || nextKind === "area";
      const useDateCategorySort =
        isLineOrArea &&
        dimMeta?.duckdbType != null &&
        isDateDuckDbType(dimMeta.duckdbType);
      const sortBy: ChartSortBy = useDateCategorySort
        ? "category"
        : (b.sortBy ?? "value");
      const sortDirection: SortDirection = useDateCategorySort
        ? "asc"
        : b.sortDirection;
      const cartesian: CartesianVisualFields = {
        dimension: b.primaryDimension,
        legend: b.secondaryDimension,
        values: combinedValues,
        sortBy,
        sortDirection,
        limit: Math.min(200, Math.max(1, b.limit)),
      };
      return { kind: nextKind, ...cartesian };
    }
    case "combo": {
      let columnValues: ValueField[] = [];
      let lineValues: ValueField[] = [];
      if (b.secondaryValues.length > 0) {
        columnValues = [...b.values];
        lineValues = [...b.secondaryValues];
      } else if (b.values.length >= 2) {
        columnValues = b.values.slice(0, -1);
        lineValues = [b.values[b.values.length - 1]];
      } else {
        columnValues = [...b.values];
      }
      return {
        kind: "combo",
        dimension: b.primaryDimension,
        legend: b.secondaryDimension,
        columnValues,
        lineValues,
        sortBy: b.sortBy ?? "value",
        sortDirection: b.sortDirection,
        limit: Math.min(200, Math.max(1, b.limit)),
      };
    }
    case "kpiCard": {
      const valField = firstValue?.field ?? b.allFields[0] ?? null;
      const valMeta = valField ? resolveFieldMeta(datasets, valField) : null;
      const agg =
        firstValue?.aggregation ??
        defaultAggregationForType(valMeta?.duckdbType);
      const sfType = valMeta?.salesforceType?.toLowerCase();
      const format: NumberFormat =
        sfType === "currency"
          ? "currency"
          : sfType === "percent"
            ? "percent"
            : "auto";
      return {
        kind: "kpiCard",
        valueField: valField,
        aggregation: agg,
        format,
        decimals: null,
        prefix: null,
        suffix: null,
      };
    }
    case "pie":
    case "donut":
    case "funnel": {
      const dist: DistributionVisualFields = {
        dimension: b.primaryDimension,
        valueField: firstValue?.field ?? null,
        aggregation: firstValue?.aggregation ?? "sum",
        sortDirection: b.sortDirection,
        limit: Math.min(50, Math.max(1, b.limit)),
      };
      return { kind: nextKind, ...dist };
    }
    case "treemap":
      return {
        kind: "treemap",
        dimension: b.primaryDimension,
        legend: b.secondaryDimension,
        valueField: firstValue?.field ?? null,
        aggregation: firstValue?.aggregation ?? "sum",
        sortDirection: b.sortDirection,
        limit: Math.min(100, Math.max(1, b.limit)),
      };
    case "scatter": {
      const xField = b.scatterX ?? combinedValues[0] ?? null;
      const yField = b.scatterY ?? combinedValues[1] ?? null;
      const sizeField = b.scatterSize ?? combinedValues[2] ?? null;
      return {
        kind: "scatter",
        detail: b.scatterDetail,
        legend: b.secondaryDimension,
        xField,
        yField,
        sizeField,
        limit: 200,
      };
    }
    case "matrix":
      return {
        kind: "matrix",
        rows:
          b.rowDimensions.length > 0
            ? b.rowDimensions
            : b.primaryDimension
              ? [b.primaryDimension]
              : [],
        columns:
          b.columnDimensions.length > 0
            ? b.columnDimensions
            : b.secondaryDimension
              ? [b.secondaryDimension]
              : [],
        values: combinedValues,
        sortDirection: b.sortDirection,
        rowLimit: 100,
        columnLimit: 25,
        showRowTotals: true,
        showColumnTotals: true,
      };
  }
}

export function formatMeasureNumber(
  value: number | null | undefined,
  format: NumberFormat = "auto",
  decimals: number | null = null,
  prefix: string | null = null,
  suffix: string | null = null,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }

  let body: string;
  const maxFrac = decimals ?? (Math.abs(value) >= 100 ? 0 : 2);
  const minFrac = decimals ?? 0;

  switch (format) {
    case "currency":
      body = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: decimals ?? (Number.isInteger(value) ? 0 : 2),
        maximumFractionDigits: decimals ?? 2,
      }).format(value);
      break;
    case "percent":
      // Salesforce percent fields (e.g., Probability) use a 0–100 percentage-point scale.
      body = new Intl.NumberFormat("en-US", {
        style: "percent",
        minimumFractionDigits: minFrac,
        maximumFractionDigits: decimals ?? 1,
      }).format(value / 100);
      break;
    case "compact":
      body = new Intl.NumberFormat("en-US", {
        notation: "compact",
        minimumFractionDigits: decimals ?? 0,
        maximumFractionDigits: decimals ?? 1,
      }).format(value);
      break;
    case "number":
      body = new Intl.NumberFormat("en-US", {
        minimumFractionDigits: minFrac,
        maximumFractionDigits: decimals ?? 2,
      }).format(value);
      break;
    case "auto":
    default:
      body = new Intl.NumberFormat("en-US", {
        minimumFractionDigits: minFrac,
        maximumFractionDigits: maxFrac,
      }).format(value);
      break;
  }

  return `${prefix ?? ""}${body}${suffix ?? ""}`;
}
