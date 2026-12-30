import type {
  Aggregation,
  CartesianVisualFields,
  ChartSortBy,
  DatasetColumn,
  DatasetSummary,
  DateGranularity,
  DistributionVisualFields,
  FieldRef,
  GridLayout,
  Measure,
  NumberFormat,
  SlicerMode,
  SortDirection,
  ValueField,
  Visual,
  VisualConfig,
  VisualFilter,
  VisualFilterCondition,
  VisualKind,
} from "./ipc";

export const EMPTY_FIELD_REF: FieldRef = { datasetId: "", column: "" };

export function createMeasureValueField(measureId: string): ValueField {
  return { field: EMPTY_FIELD_REF, aggregation: "sum", measureId };
}

export function isMeasureValueField(
  vf: ValueField | null | undefined,
): boolean {
  return Boolean(vf?.measureId && vf.measureId.trim().length > 0);
}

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

type ConfigByKind = {
  table: TableVisualConfig;
  barChart: BarChartVisualConfig;
  clusteredColumn: Extract<VisualConfig, { kind: "clusteredColumn" }>;
  stackedColumn: Extract<VisualConfig, { kind: "stackedColumn" }>;
  clusteredBar: Extract<VisualConfig, { kind: "clusteredBar" }>;
  stackedBar: Extract<VisualConfig, { kind: "stackedBar" }>;
  line: Extract<VisualConfig, { kind: "line" }>;
  area: Extract<VisualConfig, { kind: "area" }>;
  combo: ComboVisualConfig;
  kpiCard: KpiCardVisualConfig;
  pie: Extract<VisualConfig, { kind: "pie" }>;
  donut: Extract<VisualConfig, { kind: "donut" }>;
  funnel: Extract<VisualConfig, { kind: "funnel" }>;
  treemap: Extract<VisualConfig, { kind: "treemap" }>;
  scatter: ScatterVisualConfig;
  matrix: MatrixVisualConfig;
};

type ConfigForKind<K extends VisualKind> = ConfigByKind[K];

export interface VisualKindMeta {
  kind: Exclude<VisualKind, "barChart">;
  label: string;
  shortBadge: string;
  group: "core" | "summary" | "tabular";
  defaultLayout: GridLayout;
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

export interface VisualKindDescriptor<K extends VisualKind = VisualKind> {
  kind: K;
  label: string;
  shortBadge: string;
  group: "core" | "summary" | "tabular";
  inGallery: boolean;
  isCartesian: boolean;
  isDistribution: boolean;
  defaultLayout: GridLayout;
  createDefaultConfig: () => ConfigForKind<K>;
  defaultActiveWell: (config: ConfigForKind<K>) => ActiveWell;
  isCrossFilterValid: (
    config: ConfigForKind<K>,
    filterField: FieldRef,
  ) => boolean;
  assignWell: (
    config: ConfigForKind<K>,
    well: ActiveWell,
    target: DatasetField,
  ) => { config: ConfigForKind<K>; nextWell: ActiveWell };
  extractBindings: (
    config: ConfigForKind<K>,
    datasets: DatasetSummary[],
  ) => ExtractedBindings;
  fromBindings: (
    bindings: ExtractedBindings,
    datasets: DatasetSummary[],
  ) => ConfigForKind<K>;
}

type VisualKindRegistry = {
  [K in VisualKind]: VisualKindDescriptor<K>;
};

function emptyBindings(): ExtractedBindings {
  return {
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
    allFields: [],
    sortBy: null,
    sortDirection: "desc",
    limit: 25,
    pageSize: 50,
    showTotals: true,
  };
}

function pushUniqueRef(list: FieldRef[], ref: FieldRef | null | undefined) {
  if (!ref) return;
  if (!list.some((existing) => fieldRefMatches(existing, ref))) {
    list.push(ref);
  }
}

function nextSingleAggregation(
  current: Aggregation,
  isNumeric: boolean,
): Aggregation {
  if (!isNumeric) return "count";
  return current === "count" ? "sum" : current;
}

function makeCartesianDescriptor<K extends CartesianVisualKind>(
  kind: K,
  label: string,
  shortBadge: string,
  trendDefaults = false,
): VisualKindDescriptor<K> {
  const build = (fields: CartesianVisualFields): ConfigForKind<K> =>
    ({ kind, ...fields }) as unknown as ConfigForKind<K>;

  return {
    kind,
    label,
    shortBadge,
    group: "core",
    inGallery: true,
    isCartesian: true,
    isDistribution: false,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () =>
      build({
        dimension: null,
        legend: null,
        values: [],
        sortBy: trendDefaults ? "category" : "value",
        sortDirection: trendDefaults ? "asc" : "desc",
        limit: trendDefaults ? 50 : 25,
      }),
    defaultActiveWell: (cfg) => (cfg.dimension ? "values" : "dimension"),
    isCrossFilterValid: (cfg, filterField) =>
      fieldRefMatchesWithGranularity(cfg.dimension, filterField),
    assignWell: (cfg, well, target) => {
      if (well === "dimension") {
        const shouldSortCategory =
          trendDefaults && isDateDuckDbType(target.column.duckdbType);
        return {
          config: {
            ...cfg,
            dimension: target.field,
            sortBy: shouldSortCategory ? "category" : cfg.sortBy,
            sortDirection: shouldSortCategory ? "asc" : cfg.sortDirection,
          },
          nextWell: "values",
        };
      }
      if (well === "legend") {
        return {
          config: { ...cfg, legend: target.field },
          nextWell: cfg.values.length === 0 ? "values" : "legend",
        };
      }
      return {
        config: { ...cfg, values: addValueField(cfg.values, target) },
        nextWell: "values",
      };
    },
    extractBindings: (cfg) => {
      const base = emptyBindings();
      pushUniqueRef(base.allFields, cfg.dimension);
      pushUniqueRef(base.allFields, cfg.legend);
      for (const v of cfg.values) {
        if (!isMeasureValueField(v)) pushUniqueRef(base.allFields, v.field);
      }
      base.primaryDimension = cfg.dimension;
      base.secondaryDimension = cfg.legend;
      base.scatterDetail = cfg.dimension;
      if (cfg.dimension) base.rowDimensions = [cfg.dimension];
      if (cfg.legend) base.columnDimensions = [cfg.legend];
      base.values = [...cfg.values];
      base.sortBy = cfg.sortBy;
      base.sortDirection = cfg.sortDirection;
      base.limit = cfg.limit;
      return base;
    },
    fromBindings: (b, datasets) => {
      const dimMeta = b.primaryDimension
        ? resolveFieldMeta(datasets, b.primaryDimension)
        : null;
      const useDateCategorySort =
        trendDefaults &&
        dimMeta?.duckdbType != null &&
        isDateDuckDbType(dimMeta.duckdbType);
      return build({
        dimension: b.primaryDimension,
        legend: b.secondaryDimension,
        values: [...b.values, ...b.secondaryValues],
        sortBy: useDateCategorySort ? "category" : (b.sortBy ?? "value"),
        sortDirection: useDateCategorySort ? "asc" : b.sortDirection,
        limit: Math.min(200, Math.max(1, b.limit)),
      });
    },
  };
}

function makeDistributionDescriptor<
  K extends Exclude<DistributionVisualKind, "treemap">,
>(kind: K, label: string): VisualKindDescriptor<K> {
  const build = (fields: DistributionVisualFields): ConfigForKind<K> =>
    ({ kind, ...fields }) as unknown as ConfigForKind<K>;

  return {
    kind,
    label,
    shortBadge: label,
    group: "summary",
    inGallery: true,
    isCartesian: false,
    isDistribution: true,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () =>
      build({
        dimension: null,
        valueField: null,
        aggregation: "sum",
        sortDirection: "desc",
        limit: 15,
      }),
    defaultActiveWell: (cfg) => (cfg.dimension ? "valueField" : "dimension"),
    isCrossFilterValid: (cfg, filterField) =>
      fieldRefMatchesWithGranularity(cfg.dimension, filterField),
    assignWell: (cfg, well, target) => {
      const isNum = isNumericDuckDbType(target.column.duckdbType);
      if (well === "valueField") {
        return {
          config: {
            ...cfg,
            valueField: target.field,
            measureId: null,
            aggregation: nextSingleAggregation(cfg.aggregation, isNum),
          },
          nextWell: "dimension",
        };
      }
      return {
        config: { ...cfg, dimension: target.field },
        nextWell: "valueField",
      };
    },
    extractBindings: (cfg) => extractDistributionBindings(cfg, null),
    fromBindings: (b) => build(distributionFieldsFromBindings(b, 50)),
  };
}

function extractDistributionBindings(
  cfg: DistributionVisualFields,
  legend: FieldRef | null,
): ExtractedBindings {
  const base = emptyBindings();
  pushUniqueRef(base.allFields, cfg.dimension);
  pushUniqueRef(base.allFields, legend);
  if (!cfg.measureId) {
    pushUniqueRef(base.allFields, cfg.valueField);
  }
  base.primaryDimension = cfg.dimension;
  base.secondaryDimension = legend;
  base.scatterDetail = cfg.dimension;
  if (cfg.dimension) base.rowDimensions = [cfg.dimension];
  if (legend) base.columnDimensions = [legend];
  if (cfg.measureId) {
    base.values = [createMeasureValueField(cfg.measureId)];
  } else if (cfg.valueField) {
    base.values = [{ field: cfg.valueField, aggregation: cfg.aggregation }];
  }
  base.sortDirection = cfg.sortDirection;
  base.limit = cfg.limit;
  return base;
}

function distributionFieldsFromBindings(
  b: ExtractedBindings,
  maxLimit: number,
): DistributionVisualFields {
  const firstValue = b.values[0] ?? b.secondaryValues[0] ?? null;
  if (firstValue && isMeasureValueField(firstValue)) {
    return {
      dimension: b.primaryDimension,
      valueField: null,
      measureId: firstValue.measureId ?? null,
      aggregation: "sum",
      sortDirection: b.sortDirection,
      limit: Math.min(maxLimit, Math.max(1, b.limit)),
    };
  }
  return {
    dimension: b.primaryDimension,
    valueField: firstValue?.field ?? null,
    measureId: null,
    aggregation: firstValue?.aggregation ?? "sum",
    sortDirection: b.sortDirection,
    limit: Math.min(maxLimit, Math.max(1, b.limit)),
  };
}

export const VISUAL_KIND_DESCRIPTORS: VisualKindRegistry = {
  clusteredColumn: makeCartesianDescriptor(
    "clusteredColumn",
    "Clustered Column",
    "Column",
  ),
  stackedColumn: makeCartesianDescriptor(
    "stackedColumn",
    "Stacked Column",
    "Stacked Col",
  ),
  clusteredBar: makeCartesianDescriptor(
    "clusteredBar",
    "Clustered Bar",
    "Bar",
  ),
  stackedBar: makeCartesianDescriptor(
    "stackedBar",
    "Stacked Bar",
    "Stacked Bar",
  ),
  line: makeCartesianDescriptor("line", "Line", "Line", true),
  area: makeCartesianDescriptor("area", "Area", "Area", true),
  combo: {
    kind: "combo",
    label: "Combo",
    shortBadge: "Combo",
    group: "core",
    inGallery: true,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "combo",
      dimension: null,
      legend: null,
      columnValues: [],
      lineValues: [],
      sortBy: "value",
      sortDirection: "desc",
      limit: 25,
    }),
    defaultActiveWell: (c) => {
      if (!c.dimension) return "dimension";
      return c.columnValues.length === 0 ? "columnValues" : "lineValues";
    },
    isCrossFilterValid: (c, filterField) =>
      fieldRefMatchesWithGranularity(c.dimension, filterField),
    assignWell: (c, well, target) => {
      if (well === "dimension") {
        return {
          config: { ...c, dimension: target.field },
          nextWell:
            c.columnValues.length === 0 ? "columnValues" : "lineValues",
        };
      }
      if (well === "legend") {
        return {
          config: { ...c, legend: target.field },
          nextWell: "columnValues",
        };
      }
      if (well === "lineValues") {
        return {
          config: {
            ...c,
            lineValues: addValueField(c.lineValues, target),
          },
          nextWell: "lineValues",
        };
      }
      return {
        config: {
          ...c,
          columnValues: addValueField(c.columnValues, target),
        },
        nextWell: c.lineValues.length === 0 ? "lineValues" : "columnValues",
      };
    },
    extractBindings: (c) => {
      const base = emptyBindings();
      pushUniqueRef(base.allFields, c.dimension);
      pushUniqueRef(base.allFields, c.legend);
      for (const v of c.columnValues) {
        if (!isMeasureValueField(v)) pushUniqueRef(base.allFields, v.field);
      }
      for (const v of c.lineValues) {
        if (!isMeasureValueField(v)) pushUniqueRef(base.allFields, v.field);
      }
      base.primaryDimension = c.dimension;
      base.secondaryDimension = c.legend;
      base.scatterDetail = c.dimension;
      if (c.dimension) base.rowDimensions = [c.dimension];
      if (c.legend) base.columnDimensions = [c.legend];
      base.values = [...c.columnValues];
      base.secondaryValues = [...c.lineValues];
      base.sortBy = c.sortBy;
      base.sortDirection = c.sortDirection;
      base.limit = c.limit;
      return base;
    },
    fromBindings: (b) => {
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
    },
  },
  kpiCard: {
    kind: "kpiCard",
    label: "KPI Card",
    shortBadge: "KPI",
    group: "summary",
    inGallery: true,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 4, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "kpiCard",
      valueField: null,
      aggregation: "sum",
      format: "auto",
      decimals: null,
      prefix: null,
      suffix: null,
    }),
    defaultActiveWell: () => "valueField",
    isCrossFilterValid: () => false,
    assignWell: (c, _well, target) => {
      const isNum = isNumericDuckDbType(target.column.duckdbType);
      const sfType = target.column.salesforceType?.toLowerCase();
      const nextFormat: NumberFormat =
        c.format === "auto" && sfType === "currency"
          ? "currency"
          : c.format === "auto" && sfType === "percent"
            ? "percent"
            : c.format;
      return {
        config: {
          ...c,
          valueField: target.field,
          measureId: null,
          aggregation: nextSingleAggregation(c.aggregation, isNum),
          format: nextFormat,
        },
        nextWell: "valueField",
      };
    },
    extractBindings: (c) => {
      const base = emptyBindings();
      if (!c.measureId) {
        pushUniqueRef(base.allFields, c.valueField);
      }
      if (c.measureId) {
        base.values = [createMeasureValueField(c.measureId)];
      } else if (c.valueField) {
        base.values = [{ field: c.valueField, aggregation: c.aggregation }];
      }
      return base;
    },
    fromBindings: (b, datasets) => {
      const firstValue = b.values[0] ?? b.secondaryValues[0] ?? null;
      if (firstValue && isMeasureValueField(firstValue)) {
        return {
          kind: "kpiCard",
          valueField: null,
          measureId: firstValue.measureId ?? null,
          aggregation: "sum",
          format: "auto",
          decimals: null,
          prefix: null,
          suffix: null,
        };
      }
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
        measureId: null,
        aggregation: agg,
        format,
        decimals: null,
        prefix: null,
        suffix: null,
      };
    },
  },
  pie: makeDistributionDescriptor("pie", "Pie"),
  donut: makeDistributionDescriptor("donut", "Donut"),
  funnel: makeDistributionDescriptor("funnel", "Funnel"),
  treemap: {
    kind: "treemap",
    label: "Treemap",
    shortBadge: "Treemap",
    group: "summary",
    inGallery: true,
    isCartesian: false,
    isDistribution: true,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "treemap",
      dimension: null,
      legend: null,
      valueField: null,
      aggregation: "sum",
      sortDirection: "desc",
      limit: 25,
    }),
    defaultActiveWell: (cfg) => (cfg.dimension ? "valueField" : "dimension"),
    isCrossFilterValid: (cfg, filterField) =>
      fieldRefMatchesWithGranularity(cfg.dimension, filterField),
    assignWell: (cfg, well, target) => {
      const isNum = isNumericDuckDbType(target.column.duckdbType);
      if (well === "legend") {
        return {
          config: { ...cfg, legend: target.field },
          nextWell: "valueField",
        };
      }
      if (well === "valueField") {
        return {
          config: {
            ...cfg,
            valueField: target.field,
            measureId: null,
            aggregation: nextSingleAggregation(cfg.aggregation, isNum),
          },
          nextWell: "dimension",
        };
      }
      return {
        config: { ...cfg, dimension: target.field },
        nextWell: "valueField",
      };
    },
    extractBindings: (cfg) => extractDistributionBindings(cfg, cfg.legend),
    fromBindings: (b) => ({
      kind: "treemap",
      ...distributionFieldsFromBindings(b, 100),
      legend: b.secondaryDimension,
    }),
  },
  scatter: {
    kind: "scatter",
    label: "Scatter",
    shortBadge: "Scatter",
    group: "summary",
    inGallery: true,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "scatter",
      detail: null,
      legend: null,
      xField: null,
      yField: null,
      sizeField: null,
      limit: 200,
    }),
    defaultActiveWell: (s) => {
      if (!s.xField) return "xField";
      if (!s.yField) return "yField";
      return "sizeField";
    },
    isCrossFilterValid: (s, filterField) =>
      fieldRefMatchesWithGranularity(s.detail ?? s.legend, filterField),
    assignWell: (s, well, target) => {
      const defaultAgg = defaultAggregationForType(target.column.duckdbType);
      if (well === "detail") {
        return {
          config: { ...s, detail: target.field },
          nextWell: !s.xField ? "xField" : "yField",
        };
      }
      if (well === "legend") {
        return {
          config: { ...s, legend: target.field },
          nextWell: !s.xField ? "xField" : "yField",
        };
      }
      if (well === "yField") {
        return {
          config: {
            ...s,
            yField: { field: target.field, aggregation: defaultAgg },
          },
          nextWell: "sizeField",
        };
      }
      if (well === "sizeField") {
        return {
          config: {
            ...s,
            sizeField: { field: target.field, aggregation: defaultAgg },
          },
          nextWell: "detail",
        };
      }
      return {
        config: {
          ...s,
          xField: { field: target.field, aggregation: defaultAgg },
        },
        nextWell: "yField",
      };
    },
    extractBindings: (s) => {
      const base = emptyBindings();
      pushUniqueRef(base.allFields, s.detail);
      pushUniqueRef(base.allFields, s.legend);
      if (!isMeasureValueField(s.xField))
        pushUniqueRef(base.allFields, s.xField?.field);
      if (!isMeasureValueField(s.yField))
        pushUniqueRef(base.allFields, s.yField?.field);
      if (!isMeasureValueField(s.sizeField))
        pushUniqueRef(base.allFields, s.sizeField?.field);
      base.primaryDimension = s.detail ?? s.legend;
      base.secondaryDimension = s.detail ? s.legend : null;
      base.scatterDetail = s.detail;
      if (base.primaryDimension) base.rowDimensions = [base.primaryDimension];
      if (base.secondaryDimension)
        base.columnDimensions = [base.secondaryDimension];
      base.scatterX = s.xField;
      base.scatterY = s.yField;
      base.scatterSize = s.sizeField;
      const vals: ValueField[] = [];
      if (s.xField) vals.push(s.xField);
      if (s.yField) vals.push(s.yField);
      if (s.sizeField) vals.push(s.sizeField);
      base.values = vals;
      base.limit = s.limit;
      return base;
    },
    fromBindings: (b) => {
      const combined = [...b.values, ...b.secondaryValues];
      return {
        kind: "scatter",
        detail: b.scatterDetail,
        legend: b.secondaryDimension,
        xField: b.scatterX ?? combined[0] ?? null,
        yField: b.scatterY ?? combined[1] ?? null,
        sizeField: b.scatterSize ?? combined[2] ?? null,
        limit: 200,
      };
    },
  },
  table: {
    kind: "table",
    label: "Table",
    shortBadge: "Table",
    group: "tabular",
    inGallery: true,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "table",
      columns: [],
      sortBy: null,
      sortDirection: "desc",
      pageSize: 50,
      showTotals: true,
    }),
    defaultActiveWell: () => "columns",
    isCrossFilterValid: (t, filterField) =>
      t.columns.some((c) => fieldRefMatches(c, filterField)),
    assignWell: (t, _well, target) => ({
      config: toggleTableColumn(t, target.field),
      nextWell: "columns",
    }),
    extractBindings: (t, datasets) => {
      const base = emptyBindings();
      for (const c of t.columns) pushUniqueRef(base.allFields, c);
      const numericCols: FieldRef[] = [];
      const nonNumericCols: FieldRef[] = [];
      for (const ref of t.columns) {
        const meta = resolveFieldMeta(datasets, ref);
        if (meta.duckdbType && isNumericDuckDbType(meta.duckdbType)) {
          numericCols.push(ref);
        } else {
          nonNumericCols.push(ref);
        }
      }
      base.primaryDimension = nonNumericCols[0] ?? t.columns[0] ?? null;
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
      } else if (t.columns.length > 0) {
        const fallback = t.columns[1] ?? t.columns[0];
        base.values = [{ field: fallback, aggregation: "count" }];
      }
      base.sortDirection = t.sortDirection;
      base.pageSize = t.pageSize;
      base.showTotals = t.showTotals ?? true;
      return base;
    },
    fromBindings: (b) => {
      const firstValue = b.values[0] ?? b.secondaryValues[0] ?? null;
      const sortCandidate =
        firstValue && !isMeasureValueField(firstValue)
          ? firstValue.field
          : (b.allFields[0] ?? null);
      return {
        kind: "table",
        columns: b.allFields,
        sortBy: sortCandidate,
        sortDirection: b.sortDirection,
        pageSize: b.pageSize,
        showTotals: b.showTotals,
      };
    },
  },
  matrix: {
    kind: "matrix",
    label: "Matrix",
    shortBadge: "Matrix",
    group: "tabular",
    inGallery: true,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 8, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "matrix",
      rows: [],
      columns: [],
      values: [],
      sortDirection: "desc",
      rowLimit: 100,
      columnLimit: 25,
      showRowTotals: true,
      showColumnTotals: true,
    }),
    defaultActiveWell: (m) => {
      if (m.rows.length === 0) return "rows";
      if (m.values.length === 0) return "matrixValues";
      return "matrixColumns";
    },
    isCrossFilterValid: (m, filterField) =>
      m.rows.some((r) => fieldRefMatchesWithGranularity(r, filterField)) ||
      m.columns.some((c) => fieldRefMatchesWithGranularity(c, filterField)),
    assignWell: (m, well, target) => {
      if (well === "rows") {
        return {
          config: { ...m, rows: addFieldIfMissing(m.rows, target.field) },
          nextWell: m.values.length === 0 ? "matrixValues" : "rows",
        };
      }
      if (well === "matrixColumns") {
        return {
          config: {
            ...m,
            columns: addFieldIfMissing(m.columns, target.field),
          },
          nextWell: m.values.length === 0 ? "matrixValues" : "matrixColumns",
        };
      }
      return {
        config: { ...m, values: addValueField(m.values, target) },
        nextWell: "matrixValues",
      };
    },
    extractBindings: (m) => {
      const base = emptyBindings();
      for (const r of m.rows) pushUniqueRef(base.allFields, r);
      for (const c of m.columns) pushUniqueRef(base.allFields, c);
      for (const v of m.values) {
        if (!isMeasureValueField(v)) pushUniqueRef(base.allFields, v.field);
      }
      base.primaryDimension = m.rows[0] ?? m.columns[0] ?? null;
      base.secondaryDimension =
        m.rows.length > 0 ? (m.columns[0] ?? null) : null;
      base.scatterDetail = base.primaryDimension;
      base.rowDimensions = [...m.rows];
      base.columnDimensions = [...m.columns];
      base.values = [...m.values];
      base.sortDirection = m.sortDirection;
      return base;
    },
    fromBindings: (b) => ({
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
      values: [...b.values, ...b.secondaryValues],
      sortDirection: b.sortDirection,
      rowLimit: 100,
      columnLimit: 25,
      showRowTotals: true,
      showColumnTotals: true,
    }),
  },
  barChart: {
    kind: "barChart",
    label: "Bar Chart",
    shortBadge: "Bar",
    group: "core",
    inGallery: false,
    isCartesian: false,
    isDistribution: false,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
    createDefaultConfig: () => ({
      kind: "barChart",
      dimension: null,
      valueField: null,
      aggregation: "sum",
      sortDirection: "desc",
      limit: 25,
    }),
    defaultActiveWell: (c) => (c.dimension ? "valueField" : "dimension"),
    isCrossFilterValid: (c, filterField) =>
      fieldRefMatchesWithGranularity(c.dimension, filterField),
    assignWell: (c, well, target) => {
      const barWell: BarWell =
        well === "valueField" ? "valueField" : "dimension";
      return {
        config: assignBarWellField(c, barWell, target),
        nextWell: barWell === "dimension" ? "valueField" : "dimension",
      };
    },
    extractBindings: (c) => {
      const base = emptyBindings();
      pushUniqueRef(base.allFields, c.dimension);
      if (!c.measureId) {
        pushUniqueRef(base.allFields, c.valueField);
      }
      base.primaryDimension = c.dimension;
      base.scatterDetail = c.dimension;
      if (c.dimension) base.rowDimensions = [c.dimension];
      if (c.measureId) {
        base.values = [createMeasureValueField(c.measureId)];
      } else if (c.valueField) {
        base.values = [{ field: c.valueField, aggregation: c.aggregation }];
      }
      base.sortDirection = c.sortDirection;
      base.limit = c.limit;
      return base;
    },
    fromBindings: (b, datasets) => {
      const firstValue = b.values[0] ?? b.secondaryValues[0] ?? null;
      if (firstValue && isMeasureValueField(firstValue)) {
        return {
          kind: "barChart",
          dimension: b.primaryDimension,
          valueField: null,
          measureId: firstValue.measureId ?? null,
          aggregation: "sum",
          sortDirection: b.sortDirection,
          limit: Math.min(200, Math.max(1, b.limit)),
        };
      }
      const valField = firstValue?.field ?? null;
      const valMeta = valField ? resolveFieldMeta(datasets, valField) : null;
      const agg =
        firstValue?.aggregation ??
        defaultAggregationForType(valMeta?.duckdbType);
      return {
        kind: "barChart",
        dimension: b.primaryDimension,
        valueField: valField,
        measureId: null,
        aggregation: agg,
        sortDirection: b.sortDirection,
        limit: Math.min(200, Math.max(1, b.limit)),
      };
    },
  },
};

function descriptorFor<K extends VisualKind>(
  kind: K,
): VisualKindDescriptor<K> {
  return VISUAL_KIND_DESCRIPTORS[kind];
}

export const GALLERY_VISUAL_KINDS: VisualKindMeta[] = Object.values(
  VISUAL_KIND_DESCRIPTORS,
).flatMap((d) =>
  d.inGallery && d.kind !== "barChart"
    ? [
        {
          kind: d.kind,
          label: d.label,
          shortBadge: d.shortBadge,
          group: d.group,
          defaultLayout: d.defaultLayout,
        },
      ]
    : [],
);

export function getVisualKindMeta(kind: VisualKind): {
  label: string;
  shortBadge: string;
  defaultLayout: GridLayout;
} {
  const desc = VISUAL_KIND_DESCRIPTORS[kind];
  if (desc) {
    return {
      label: desc.label,
      shortBadge: desc.shortBadge,
      defaultLayout: desc.defaultLayout,
    };
  }
  return {
    label: kind,
    shortBadge: kind,
    defaultLayout: { colSpan: 6, rowSpan: 1 },
  };
}

export function isCartesianConfig(
  config: VisualConfig,
): config is CartesianVisualConfig {
  return VISUAL_KIND_DESCRIPTORS[config.kind].isCartesian;
}

export function isDistributionConfig(
  config: VisualConfig,
): config is DistributionVisualConfig {
  return VISUAL_KIND_DESCRIPTORS[config.kind].isDistribution;
}

export function isNumericDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return (
    upper === "BIGINT" || upper === "DOUBLE" || upper.startsWith("DECIMAL")
  );
}

export function isDateDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return upper === "DATE" || upper.startsWith("TIMESTAMP");
}

export function defaultAggregationForType(
  duckdbType: string | null | undefined,
): Aggregation {
  return duckdbType && isNumericDuckDbType(duckdbType) ? "sum" : "count";
}

export const DATE_GRANULARITIES: Array<{
  value: DateGranularity | null;
  label: string;
  shortLabel: string;
}> = [
  { value: null, label: "Raw", shortLabel: "Raw" },
  { value: "year", label: "Year", shortLabel: "Yr" },
  { value: "quarter", label: "Quarter", shortLabel: "Qtr" },
  { value: "month", label: "Month", shortLabel: "Mo" },
  { value: "week", label: "Week", shortLabel: "Wk" },
  { value: "day", label: "Day", shortLabel: "Day" },
  { value: "fiscalYear", label: "Fiscal Year", shortLabel: "FY" },
  { value: "fiscalQuarter", label: "Fiscal Quarter", shortLabel: "FQ" },
];

export function dateGranularityLabel(
  granularity: DateGranularity | null | undefined,
): string | null {
  if (!granularity) return null;
  const found = DATE_GRANULARITIES.find((g) => g.value === granularity);
  return found ? found.label : null;
}

export function withDateGranularity(
  ref: FieldRef,
  granularity: DateGranularity | null,
): FieldRef {
  if (!granularity) {
    return { datasetId: ref.datasetId, column: ref.column };
  }
  return {
    datasetId: ref.datasetId,
    column: ref.column,
    dateGranularity: granularity,
  };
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

export function fieldRefMatchesWithGranularity(
  a: FieldRef | null | undefined,
  b: FieldRef | null | undefined,
): boolean {
  return (
    fieldRefMatches(a, b) &&
    (a?.dateGranularity ?? null) === (b?.dateGranularity ?? null)
  );
}

export function isResolvedDateField(meta: ResolvedFieldMeta): boolean {
  return (
    !meta.missing &&
    meta.duckdbType != null &&
    isDateDuckDbType(meta.duckdbType)
  );
}

export function resolvedDateGranularityLabel(
  meta: ResolvedFieldMeta,
  ref: FieldRef,
): string | null {
  return isResolvedDateField(meta)
    ? dateGranularityLabel(ref.dateGranularity)
    : null;
}

export const MAX_TOP_N_COUNT = 500;

export type VisualFilterMode = SlicerMode | "topN";

export function isVisualFilterActive(filter: VisualFilter): boolean {
  const c = filter.condition;
  switch (c.kind) {
    case "categorical":
      return c.values.length > 0 || c.includeNull;
    case "numericRange":
      return (
        (typeof c.min === "number" && Number.isFinite(c.min)) ||
        (typeof c.max === "number" && Number.isFinite(c.max))
      );
    case "dateRange":
      return Boolean(c.start?.trim()) || Boolean(c.end?.trim());
    case "topN":
      return (
        Number.isInteger(c.count) &&
        c.count >= 1 &&
        (isMeasureValueField(c.by) ||
          (Boolean(c.by.field.datasetId.trim()) &&
            Boolean(c.by.field.column.trim())))
      );
  }
}

export function countActiveVisualFilters(
  filters: VisualFilter[] | undefined,
): number {
  if (!filters || filters.length === 0) return 0;
  return filters.filter(isVisualFilterActive).length;
}

export function pickDefaultTopNByField(
  datasets: DatasetSummary[],
  measures: Measure[] = [],
  preferredDatasetId?: string,
): ValueField {
  const preferredDs = preferredDatasetId
    ? datasets.find((d) => d.id === preferredDatasetId)
    : undefined;
  const preferredNum = preferredDs?.columns.find((c) =>
    isNumericDuckDbType(c.duckdbType),
  );
  if (preferredDs && preferredNum) {
    return {
      field: { datasetId: preferredDs.id, column: preferredNum.name },
      aggregation: "sum",
    };
  }
  for (const ds of datasets) {
    const numCol = ds.columns.find((c) => isNumericDuckDbType(c.duckdbType));
    if (numCol) {
      return {
        field: { datasetId: ds.id, column: numCol.name },
        aggregation: "sum",
      };
    }
  }
  if (measures.length > 0) {
    return createMeasureValueField(measures[0].id);
  }
  const fallbackDs =
    preferredDs && preferredDs.columns.length > 0
      ? preferredDs
      : datasets.find((d) => d.columns.length > 0);
  if (fallbackDs && fallbackDs.columns.length > 0) {
    return {
      field: { datasetId: fallbackDs.id, column: fallbackDs.columns[0].name },
      aggregation: "count",
    };
  }
  return { field: EMPTY_FIELD_REF, aggregation: "sum" };
}

export function hasDuplicateActiveTopNFilter(
  filters: VisualFilter[],
  candidateField: FieldRef,
  excludeFilterId?: string,
): boolean {
  return filters.some(
    (f) =>
      f.id !== excludeFilterId &&
      f.condition.kind === "topN" &&
      isVisualFilterActive(f) &&
      fieldRefMatchesWithGranularity(f.field, candidateField),
  );
}

export function defaultVisualFilterConditionForMode(
  mode: VisualFilterMode,
  defaultTopNBy?: ValueField,
): VisualFilterCondition {
  switch (mode) {
    case "categorical":
      return { kind: "categorical", values: [], includeNull: false, exclude: false };
    case "numericRange":
      return { kind: "numericRange", min: null, max: null };
    case "dateRange":
      return { kind: "dateRange", start: null, end: null };
    case "topN":
      return {
        kind: "topN",
        direction: "top",
        count: 10,
        by: defaultTopNBy ?? { field: EMPTY_FIELD_REF, aggregation: "sum" },
      };
  }
}

export function formatVisualFilterSummary(
  filter: VisualFilter,
  datasets?: DatasetSummary[],
  measures?: Measure[],
): string {
  const c = filter.condition;
  switch (c.kind) {
    case "categorical": {
      const items = [...c.values, ...(c.includeNull ? ["(Blank)"] : [])];
      if (items.length === 0) return "All (inactive)";
      const verb = c.exclude ? "Excludes" : "Includes";
      if (items.length <= 2) return `${verb} ${items.join(", ")}`;
      return `${verb} ${items.length} values`;
    }
    case "numericRange": {
      const hasMin = typeof c.min === "number" && Number.isFinite(c.min);
      const hasMax = typeof c.max === "number" && Number.isFinite(c.max);
      if (hasMin && hasMax) return `${c.min} – ${c.max}`;
      if (hasMin) return `≥ ${c.min}`;
      if (hasMax) return `≤ ${c.max}`;
      return "Any number (inactive)";
    }
    case "dateRange": {
      const start = c.start?.trim() || null;
      const end = c.end?.trim() || null;
      if (start && end) return `${start} .. ${end}`;
      if (start) return `From ${start}`;
      if (end) return `Through ${end}`;
      return "Any date (inactive)";
    }
    case "topN": {
      if (!isVisualFilterActive(filter)) {
        return "Top N (inactive)";
      }
      const dirLabel = c.direction === "bottom" ? "Bottom" : "Top";
      const effectiveCount = Math.min(MAX_TOP_N_COUNT, c.count);
      let byLabel: string;
      if (isMeasureValueField(c.by)) {
        const mid = c.by.measureId!.trim();
        const found = measures?.find((m) => m.id === mid);
        byLabel = found ? found.name : mid;
      } else {
        const colName = datasets
          ? resolveFieldMeta(datasets, c.by.field).columnName
          : c.by.field.column;
        byLabel = `${c.by.aggregation.toUpperCase()}(${colName})`;
      }
      return `${dirLabel} ${effectiveCount} by ${byLabel}`;
    }
  }
}

export interface ResolvedFieldMeta {
  datasetName: string;
  columnName: string;
  duckdbType: string | null;
  salesforceType: string | null;
  isCalculated: boolean;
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
      isCalculated: false,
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
      isCalculated: false,
      missing: true,
    };
  }
  return {
    datasetName: ds.name,
    columnName: col.name,
    duckdbType: col.duckdbType,
    salesforceType: col.salesforceType,
    isCalculated: Boolean(col.isCalculated),
    missing: false,
  };
}

export function createDefaultVisualConfig(kind: VisualKind): VisualConfig {
  return descriptorFor(kind).createDefaultConfig();
}

export function defaultActiveWellForConfig(config: VisualConfig): ActiveWell {
  const desc = descriptorFor(config.kind) as VisualKindDescriptor<VisualKind>;
  return desc.defaultActiveWell(config as never);
}

export function isCrossFilterValidForVisual(
  config: VisualConfig,
  filterField: FieldRef,
): boolean {
  const desc = descriptorFor(config.kind) as VisualKindDescriptor<VisualKind>;
  return desc.isCrossFilterValid(config as never, filterField);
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

export interface ResolvedMeasureMeta {
  id: string;
  name: string;
  datasetName: string;
  numberFormat: NumberFormat;
  decimals: number | null;
  missing: boolean;
}

export function resolveMeasureMeta(
  measures: Measure[],
  datasets: DatasetSummary[],
  measureId: string,
): ResolvedMeasureMeta {
  const m = measures.find((item) => item.id === measureId);
  if (!m) {
    return {
      id: measureId,
      name: measureId,
      datasetName: "",
      numberFormat: "auto",
      decimals: null,
      missing: true,
    };
  }
  const ds = datasets.find((d) => d.id === m.datasetId);
  return {
    id: m.id,
    name: m.name,
    datasetName: ds?.name ?? m.datasetId,
    numberFormat: m.numberFormat,
    decimals: m.decimals ?? null,
    missing: false,
  };
}

export function addMeasureValueField(
  list: ValueField[],
  measureId: string,
): ValueField[] {
  if (list.some((v) => v.measureId === measureId)) {
    return list;
  }
  return [...list, createMeasureValueField(measureId)];
}

export function assignMeasureToVisualWell(
  config: VisualConfig,
  well: ActiveWell,
  measure: Measure,
): { config: VisualConfig; nextWell: ActiveWell } | null {
  if (config.kind === "table") {
    return null;
  }
  if (isCartesianConfig(config)) {
    return {
      config: {
        ...config,
        values: addMeasureValueField(config.values, measure.id),
      },
      nextWell: config.dimension ? "values" : "dimension",
    };
  }
  if (config.kind === "combo") {
    if (well === "lineValues") {
      return {
        config: {
          ...config,
          lineValues: addMeasureValueField(config.lineValues, measure.id),
        },
        nextWell: "lineValues",
      };
    }
    return {
      config: {
        ...config,
        columnValues: addMeasureValueField(config.columnValues, measure.id),
      },
      nextWell: config.lineValues.length === 0 ? "lineValues" : "columnValues",
    };
  }
  if (config.kind === "kpiCard") {
    return {
      config: {
        ...config,
        valueField: null,
        measureId: measure.id,
        format: "auto",
        decimals: null,
      },
      nextWell: "valueField",
    };
  }
  if (isDistributionConfig(config)) {
    return {
      config: {
        ...config,
        valueField: null,
        measureId: measure.id,
      },
      nextWell: "dimension",
    };
  }
  if (config.kind === "barChart") {
    return {
      config: {
        ...config,
        valueField: null,
        measureId: measure.id,
      },
      nextWell: "dimension",
    };
  }
  if (config.kind === "scatter") {
    const vf = createMeasureValueField(measure.id);
    const targetWell: "xField" | "yField" | "sizeField" =
      well === "xField" || well === "yField" || well === "sizeField"
        ? well
        : !config.xField
          ? "xField"
          : !config.yField
            ? "yField"
            : !config.sizeField
              ? "sizeField"
              : "xField";
    if (targetWell === "yField") {
      return {
        config: { ...config, yField: vf },
        nextWell: config.detail ? "sizeField" : "detail",
      };
    }
    if (targetWell === "sizeField") {
      return {
        config: { ...config, sizeField: vf },
        nextWell: "detail",
      };
    }
    return {
      config: { ...config, xField: vf },
      nextWell: config.yField
        ? config.detail
          ? "sizeField"
          : "detail"
        : "yField",
    };
  }
  if (config.kind === "matrix") {
    return {
      config: {
        ...config,
        values: addMeasureValueField(config.values, measure.id),
      },
      nextWell: config.rows.length === 0 ? "rows" : "matrixValues",
    };
  }
  return null;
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
    measureId: null,
    aggregation: nextSingleAggregation(config.aggregation, isNum),
  };
}

export function assignFieldToVisualWell(
  config: VisualConfig,
  well: ActiveWell,
  target: DatasetField,
): { config: VisualConfig; nextWell: ActiveWell } {
  const desc = descriptorFor(config.kind) as VisualKindDescriptor<VisualKind>;
  return desc.assignWell(config as never, well, target);
}

export function convertVisualKind(
  visual: Visual,
  nextKind: VisualKind,
  datasets: DatasetSummary[],
): VisualConfig {
  if (visual.config.kind === nextKind) {
    return visual.config;
  }
  const srcDesc = descriptorFor(
    visual.config.kind,
  ) as VisualKindDescriptor<VisualKind>;
  const bindings = srcDesc.extractBindings(visual.config as never, datasets);
  return descriptorFor(nextKind).fromBindings(bindings, datasets);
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
