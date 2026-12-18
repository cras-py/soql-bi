import type {
  DatasetSummary,
  FieldRef,
  Visual,
  VisualConfig,
} from "./ipc";

export function isNumericDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return (
    upper === "BIGINT" || upper === "DOUBLE" || upper.startsWith("DECIMAL")
  );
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
      missing: true,
    };
  }
  return {
    datasetName: ds.name,
    columnName: col.name,
    duckdbType: col.duckdbType,
    missing: false,
  };
}

export function convertVisualKind(
  visual: Visual,
  nextKind: "barChart" | "table",
  datasets: DatasetSummary[],
): VisualConfig {
  if (visual.config.kind === nextKind) {
    return visual.config;
  }

  if (nextKind === "table" && visual.config.kind === "barChart") {
    const barConfig = visual.config;
    const columns: FieldRef[] = [];
    if (barConfig.dimension) {
      columns.push(barConfig.dimension);
    }
    if (
      barConfig.valueField &&
      !columns.some((c) => fieldRefMatches(c, barConfig.valueField))
    ) {
      columns.push(barConfig.valueField);
    }
    return {
      kind: "table",
      columns,
      sortBy: barConfig.valueField ?? columns[0] ?? null,
      sortDirection: barConfig.sortDirection,
      pageSize: 50,
    };
  }

  if (nextKind === "barChart" && visual.config.kind === "table") {
    const cols = visual.config.columns;
    const numericField =
      cols.find((ref) => {
        const meta = resolveFieldMeta(datasets, ref);
        return meta.duckdbType !== null && isNumericDuckDbType(meta.duckdbType);
      }) ?? null;
    const dimField =
      cols.find((ref) => !fieldRefMatches(ref, numericField)) ??
      cols[0] ??
      null;
    const valField = numericField ?? cols[1] ?? cols[0] ?? null;
    const valMeta = valField ? resolveFieldMeta(datasets, valField) : null;
    const isNum =
      valMeta?.duckdbType != null && isNumericDuckDbType(valMeta.duckdbType);

    return {
      kind: "barChart",
      dimension: dimField,
      valueField: valField,
      aggregation: isNum ? "sum" : "count",
      sortDirection: visual.config.sortDirection,
      limit: 25,
    };
  }

  return visual.config;
}
