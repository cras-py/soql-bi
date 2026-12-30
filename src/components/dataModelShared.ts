import type {
  CalculatedColumn,
  DatasetSummary,
  Measure,
  Relationship,
  RelationshipInput,
  SchemaDriftWarning,
} from "../lib/ipc";

export const MODEL_SELECT_CLASS =
  "w-full appearance-none rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-2.5 pr-7 text-xs text-slate-100 focus:border-sky-500 focus:outline-none";

export interface DataModelContentProps {
  datasets: DatasetSummary[];
  measures: Measure[];
  calculatedColumns: CalculatedColumn[];
  relationships: Relationship[];
  warnings: SchemaDriftWarning[];
  onCreateRelationship: (input: RelationshipInput) => Promise<void>;
  onUpdateRelationship: (
    relationshipId: string,
    input: RelationshipInput,
  ) => Promise<void>;
  onDeleteRelationship: (relationshipId: string) => Promise<void>;
  onEditDerivedTable?: (derivedTableId: string) => void;
  onNewMeasure?: (datasetId?: string) => void;
  onEditMeasure?: (measure: Measure) => void;
  onDeleteMeasure?: (measureId: string) => Promise<void>;
  onNewCalculatedColumn?: (datasetId?: string) => void;
  onEditCalculatedColumn?: (column: CalculatedColumn) => void;
  onDeleteCalculatedColumn?: (calculatedColumnId: string) => Promise<void>;
}

export function defaultRelationshipInput(
  datasets: DatasetSummary[],
): RelationshipInput {
  return {
    fromDatasetId: datasets[0]?.id ?? "",
    fromColumn: datasets[0]?.columns[0]?.name ?? "",
    toDatasetId: datasets[1]?.id ?? "",
    toColumn: datasets[1]?.columns[0]?.name ?? "",
    filterDirection: "single",
  };
}

export function syncRelationshipFormWithDatasets(
  prev: RelationshipInput,
  datasets: DatasetSummary[],
  datasetById: Map<string, DatasetSummary>,
): RelationshipInput {
  if (datasets.length < 2) return prev;
  const fromDs = datasetById.get(prev.fromDatasetId) ?? datasets[0];
  const toDs = datasetById.get(prev.toDatasetId) ?? datasets[1];
  const fromColValid = fromDs.columns.some(
    (c) => c.name.toLowerCase() === prev.fromColumn.toLowerCase(),
  );
  const toColValid = toDs.columns.some(
    (c) => c.name.toLowerCase() === prev.toColumn.toLowerCase(),
  );
  const nextFromCol = fromColValid
    ? prev.fromColumn
    : (fromDs.columns[0]?.name ?? "");
  const nextToCol = toColValid ? prev.toColumn : (toDs.columns[0]?.name ?? "");

  if (
    prev.fromDatasetId === fromDs.id &&
    prev.toDatasetId === toDs.id &&
    prev.fromColumn === nextFromCol &&
    prev.toColumn === nextToCol
  ) {
    return prev;
  }
  return {
    ...prev,
    fromDatasetId: fromDs.id,
    fromColumn: nextFromCol,
    toDatasetId: toDs.id,
    toColumn: nextToCol,
  };
}

export function columnOptionsFor(
  ds: DatasetSummary | undefined,
  selectedCol: string,
) {
  const cols = ds?.columns ?? [];
  const hasSelected =
    selectedCol === "" ||
    cols.some((c) => c.name.toLowerCase() === selectedCol.toLowerCase());
  return { cols, missingSelected: hasSelected ? null : selectedCol };
}
