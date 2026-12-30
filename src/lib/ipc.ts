import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export const DEFAULT_MAX_ROWS = 150_000;

export interface EngineHealth {
  duckdbVersion: string;
}

export interface DiscoveredSfOrg {
  alias: string | null;
  username: string;
  orgId: string;
  instanceUrl: string;
  apiVersion: string;
  isSandbox: boolean;
  connectedStatus: string | null;
}

export type OrgAuthStatus = "authenticated" | "unauthenticated";

export interface OrgConnection {
  id: string;
  name: string;
  orgId: string;
  instanceUrl: string;
  username: string;
  apiVersion: string;
  isSandbox: boolean;
  authStatus?: OrgAuthStatus;
}

export interface WorkbookFileStatus {
  path: string | null;
  name: string;
}

export interface ExportResult {
  path: string;
  rowsExported: number;
  sheetCount: number;
  truncated: boolean;
}

export interface PageSnapshotExportResult {
  path: string;
  width: number;
  height: number;
  bytesWritten: number;
}

export interface ReportPdfExportResult {
  path: string;
  pageCount: number;
  bytesWritten: number;
}

export interface WorkbookOpenResult {
  status: WorkbookFileStatus;
  isTemplate?: boolean;
  templateName?: string | null;
  matchedOrgCount: number;
  unauthenticatedOrgCount: number;
}

export interface QueryDefinition {
  id: string;
  name: string;
  orgConnectionId: string;
  soql: string;
  maxRows: number;
}

export interface SaveQueryInput {
  orgConnectionId: string;
  name: string;
  soql: string;
  maxRows: number | null;
}

export interface QuerySaveResult {
  query: QueryDefinition;
  warning: string | null;
}

export interface QueryRequest {
  queryId?: string | null;
  orgConnectionId: string;
  datasetName: string;
  soql: string;
  maxRows: number | null;
}

export interface QueryProgress {
  datasetName: string;
  rowsFetched: number;
  totalSize: number | null;
  page: number;
  done: boolean;
}

export interface DatasetColumn {
  name: string;
  duckdbType: string;
  salesforceType: string | null;
  isCalculated?: boolean;
}

export interface DatasetSummary {
  id: string;
  name: string;
  orgConnectionId: string;
  soql: string;
  maxRows: number;
  rowCount: number;
  columns: DatasetColumn[];
  isDerived?: boolean;
}

export interface DerivedTableDefinition {
  id: string;
  name: string;
  sql: string;
  lastError?: string | null;
}

export interface SaveDerivedTableInput {
  name: string;
  sql: string;
}

export interface DerivedTableSaveResult {
  definition: DerivedTableDefinition;
  summary: DatasetSummary;
}

export interface Measure {
  id: string;
  name: string;
  datasetId: string;
  expression: string;
  numberFormat: NumberFormat;
  decimals?: number | null;
}

export interface SaveMeasureInput {
  name: string;
  datasetId: string;
  expression: string;
  numberFormat: NumberFormat;
  decimals?: number | null;
}

export interface MeasureValidationResult {
  valid: boolean;
  resolvedSql?: string | null;
  error?: string | null;
}

export interface CalculatedColumn {
  id: string;
  datasetId: string;
  name: string;
  expression: string;
  lastError?: string | null;
}

export interface SaveCalculatedColumnInput {
  id?: string | null;
  datasetId: string;
  name: string;
  expression: string;
}

export interface CalculatedColumnValidationResult {
  valid: boolean;
  duckdbType?: string | null;
  error?: string | null;
}

export interface CalculatedColumnSaveResult {
  column: CalculatedColumn;
  dataset: DatasetSummary;
}

export interface DatasetPreview {
  dataset: DatasetSummary;
  offset: number;
  limit: number;
  rows: unknown[][];
}

export type FilterDirection = "single" | "bidirectional";

export interface Relationship {
  id: string;
  fromDatasetId: string;
  fromColumn: string;
  toDatasetId: string;
  toColumn: string;
  filterDirection: FilterDirection;
}

export interface RelationshipInput {
  fromDatasetId: string;
  fromColumn: string;
  toDatasetId: string;
  toColumn: string;
  filterDirection: FilterDirection;
}

export type BrokenReferenceKind =
  | "relationship"
  | "visual"
  | "derivedTable"
  | "measure"
  | "slicer"
  | "calculatedColumn"
  | "page";

export interface SchemaDriftWarning {
  targetKind: BrokenReferenceKind;
  targetId: string;
  datasetId: string;
  datasetName: string;
  missingColumn: string;
  message: string;
}

export interface RefreshFailure {
  queryId: string;
  datasetName: string;
  error: string;
}

export interface RefreshAllOutcome {
  refreshed: DatasetSummary[];
  failures: RefreshFailure[];
  warnings: SchemaDriftWarning[];
}

export type FiscalYearNaming = "endingYear" | "startingYear";

export interface FiscalCalendar {
  startMonth: number;
  yearNaming: FiscalYearNaming;
}

export const DEFAULT_FISCAL_CALENDAR: FiscalCalendar = {
  startMonth: 1,
  yearNaming: "endingYear",
};

export interface NodePosition {
  x: number;
  y: number;
}

export interface DataModelSnapshot {
  queries: QueryDefinition[];
  derivedTables?: DerivedTableDefinition[];
  measures?: Measure[];
  calculatedColumns?: CalculatedColumn[];
  datasets: DatasetSummary[];
  relationships: Relationship[];
  warnings: SchemaDriftWarning[];
  queryLimitWarning: string | null;
  fiscalCalendar?: FiscalCalendar;
  modelLayout?: Record<string, NodePosition>;
}

export interface SObjectSummary {
  name: string;
  label: string;
  custom: boolean;
}

export interface SObjectFieldSummary {
  name: string;
  label: string;
  fieldType: string;
  relationshipName: string | null;
  referenceTo: string[];
}

export interface SObjectSchema {
  name: string;
  fields: SObjectFieldSummary[];
}

export type DateGranularity =
  | "year"
  | "quarter"
  | "month"
  | "week"
  | "day"
  | "fiscalYear"
  | "fiscalQuarter";

export interface FieldRef {
  datasetId: string;
  column: string;
  dateGranularity?: DateGranularity | null;
}

export interface CrossFilter {
  sourceVisualId: string;
  field: FieldRef;
  value: string | null;
}

export type DrillThroughFilterCondition =
  | {
      kind: "datum";
      value: string | null;
    }
  | {
      kind: "slicer";
      selection: SlicerSelection;
    };

export interface DrillThroughFilter {
  field: FieldRef;
  condition: DrillThroughFilterCondition;
}

export type Aggregation = "sum" | "count" | "avg" | "min" | "max";
export type SortDirection = "asc" | "desc";
export type ChartSortBy = "value" | "category";
export type NumberFormat = "auto" | "number" | "currency" | "percent" | "compact";

export interface ValueField {
  field: FieldRef;
  aggregation: Aggregation;
  measureId?: string | null;
}

export interface GridLayout {
  colSpan: number;
  rowSpan: number;
}

export interface CartesianVisualFields {
  dimension: FieldRef | null;
  legend: FieldRef | null;
  values: ValueField[];
  sortBy: ChartSortBy;
  sortDirection: SortDirection;
  limit: number;
}

export interface DistributionVisualFields {
  dimension: FieldRef | null;
  valueField: FieldRef | null;
  measureId?: string | null;
  aggregation: Aggregation;
  sortDirection: SortDirection;
  limit: number;
}

export type VisualConfig =
  | {
      kind: "table";
      columns: FieldRef[];
      sortBy: FieldRef | null;
      sortDirection: SortDirection;
      pageSize: number;
      showTotals?: boolean;
    }
  | {
      kind: "barChart";
      dimension: FieldRef | null;
      valueField: FieldRef | null;
      measureId?: string | null;
      aggregation: Aggregation;
      sortDirection: SortDirection;
      limit: number;
    }
  | ({ kind: "clusteredColumn" } & CartesianVisualFields)
  | ({ kind: "stackedColumn" } & CartesianVisualFields)
  | ({ kind: "clusteredBar" } & CartesianVisualFields)
  | ({ kind: "stackedBar" } & CartesianVisualFields)
  | ({ kind: "line" } & CartesianVisualFields)
  | ({ kind: "area" } & CartesianVisualFields)
  | {
      kind: "combo";
      dimension: FieldRef | null;
      legend: FieldRef | null;
      columnValues: ValueField[];
      lineValues: ValueField[];
      sortBy: ChartSortBy;
      sortDirection: SortDirection;
      limit: number;
    }
  | {
      kind: "kpiCard";
      valueField: FieldRef | null;
      measureId?: string | null;
      aggregation: Aggregation;
      format: NumberFormat;
      decimals: number | null;
      prefix: string | null;
      suffix: string | null;
    }
  | ({ kind: "pie" } & DistributionVisualFields)
  | ({ kind: "donut" } & DistributionVisualFields)
  | ({ kind: "funnel" } & DistributionVisualFields)
  | ({
      kind: "treemap";
      legend: FieldRef | null;
    } & DistributionVisualFields)
  | {
      kind: "scatter";
      detail: FieldRef | null;
      legend: FieldRef | null;
      xField: ValueField | null;
      yField: ValueField | null;
      sizeField: ValueField | null;
      limit: number;
    }
  | {
      kind: "matrix";
      rows: FieldRef[];
      columns: FieldRef[];
      values: ValueField[];
      sortDirection: SortDirection;
      rowLimit: number;
      columnLimit: number;
      showRowTotals: boolean;
      showColumnTotals: boolean;
    };

export type VisualKind = VisualConfig["kind"];

export type TopNDirection = "top" | "bottom";

export type VisualFilterCondition =
  | {
      kind: "categorical";
      values: string[];
      includeNull: boolean;
      exclude: boolean;
    }
  | {
      kind: "numericRange";
      min?: number | null;
      max?: number | null;
    }
  | {
      kind: "dateRange";
      start?: string | null;
      end?: string | null;
    }
  | {
      kind: "topN";
      direction: TopNDirection;
      count: number;
      by: ValueField;
    };

export interface VisualFilter {
  id: string;
  field: FieldRef;
  condition: VisualFilterCondition;
}

export interface Visual {
  id: string;
  title: string;
  layout: GridLayout;
  config: VisualConfig;
  filters?: VisualFilter[];
}

export interface VisualInput {
  id?: string | null;
  title: string;
  layout: GridLayout;
  config: VisualConfig;
  filters?: VisualFilter[] | null;
}

export type SlicerMode = "categorical" | "numericRange" | "dateRange";

export type SlicerSelection =
  | {
      kind: "categorical";
      values: string[];
      includeNull: boolean;
    }
  | {
      kind: "numericRange";
      min?: number | null;
      max?: number | null;
    }
  | {
      kind: "dateRange";
      start?: string | null;
      end?: string | null;
    };

export interface PageSlicer {
  id: string;
  title: string;
  field: FieldRef;
  mode: SlicerMode;
  selection?: SlicerSelection | null;
}

export interface SlicerInput {
  id?: string | null;
  title: string;
  field: FieldRef;
  mode: SlicerMode;
  selection?: SlicerSelection | null;
}

export interface CategoricalSlicerOption {
  value: string;
  count: number;
}

export type SlicerOptions =
  | {
      kind: "categorical";
      options: CategoricalSlicerOption[];
      hasNull: boolean;
      nullCount: number;
      totalDistinct: number;
      truncated: boolean;
    }
  | {
      kind: "numericRange";
      min: number | null;
      max: number | null;
    }
  | {
      kind: "dateRange";
      min: string | null;
      max: string | null;
    };

export interface Page {
  id: string;
  name: string;
  visuals: Visual[];
  slicers?: PageSlicer[];
  drillThroughFields?: FieldRef[];
  drillThroughKeepFilters?: boolean;
}

export interface Report {
  id: string;
  name: string;
  pages: Page[];
}

export interface ReportHistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoDepth: number;
  redoDepth: number;
}

export interface ReportHistoryStep {
  reports: Report[];
  history: ReportHistoryState;
}

export interface VisualTableColumn {
  datasetId: string;
  datasetName: string;
  column: string;
  label: string;
  duckdbType: string;
  salesforceType: string | null;
}

export interface ChartSeries {
  name: string;
  legendValue: string | null;
  renderAs: "bar" | "line" | string;
  yAxisIndex: number;
  values: Array<number | null>;
  numberFormat?: NumberFormat | null;
  decimals?: number | null;
}

export interface ScatterPoint {
  label: string | null;
  x: number;
  y: number;
  size: number | null;
}

export interface ScatterSeries {
  name: string;
  legendValue: string | null;
  points: ScatterPoint[];
}

export interface MatrixValueSpec {
  label: string;
  field: FieldRef;
  aggregation: Aggregation;
  measureId?: string | null;
  numberFormat?: NumberFormat;
  decimals?: number | null;
}

export interface MatrixRow {
  rowKeys: string[];
  cells: Array<Array<number | null>>;
  rowTotals: Array<number | null>;
}

export type VisualData =
  | {
      kind: "incomplete";
      message: string;
    }
  | {
      kind: "table";
      columns: VisualTableColumn[];
      rows: unknown[][];
      totalRows: number;
      offset: number;
      limit: number;
      totals?: unknown[] | null;
      appliedFilterCount?: number;
    }
  | {
      kind: "barChart";
      dimensionLabel: string;
      valueLabel: string;
      categories: string[];
      values: Array<number | null>;
      numberFormat?: NumberFormat | null;
      decimals?: number | null;
      appliedFilterCount?: number;
    }
  | {
      kind: "seriesChart";
      dimensionLabel: string;
      legendLabel: string | null;
      valueLabels: string[];
      secondaryValueLabels: string[];
      categories: string[];
      series: ChartSeries[];
      appliedFilterCount?: number;
    }
  | {
      kind: "kpiCard";
      valueLabel: string;
      value: number | null;
      recordCount: number;
      format: NumberFormat;
      decimals: number | null;
      prefix: string | null;
      suffix: string | null;
      appliedFilterCount?: number;
    }
  | {
      kind: "scatter";
      xLabel: string;
      yLabel: string;
      sizeLabel: string | null;
      detailLabel: string | null;
      legendLabel: string | null;
      series: ScatterSeries[];
      xFormat?: NumberFormat | null;
      xDecimals?: number | null;
      yFormat?: NumberFormat | null;
      yDecimals?: number | null;
      sizeFormat?: NumberFormat | null;
      sizeDecimals?: number | null;
      appliedFilterCount?: number;
    }
  | {
      kind: "matrix";
      rowLabels: string[];
      columnLabels: string[];
      valueSpecs: MatrixValueSpec[];
      columnKeys: string[][];
      rows: MatrixRow[];
      columnTotals: Array<Array<number | null>>;
      grandTotals: Array<number | null>;
      totalRowGroups: number;
      totalColumnGroups: number;
      showRowTotals: boolean;
      showColumnTotals: boolean;
      appliedFilterCount?: number;
    };

export async function getEngineHealth(): Promise<EngineHealth> {
  return invoke<EngineHealth>("get_engine_health");
}

export async function discoverSfOrgs(): Promise<DiscoveredSfOrg[]> {
  return invoke<DiscoveredSfOrg[]>("discover_sf_orgs");
}

export async function importOrgConnection(
  org: DiscoveredSfOrg,
  name?: string,
): Promise<OrgConnection> {
  return invoke<OrgConnection>("import_org_connection", {
    org,
    name: name ?? null,
  });
}

export async function remapOrgConnection(
  orgConnectionId: string,
  org: DiscoveredSfOrg,
): Promise<OrgConnection> {
  return invoke<OrgConnection>("remap_org_connection", {
    orgConnectionId,
    org,
  });
}

export async function listOrgConnections(): Promise<OrgConnection[]> {
  return invoke<OrgConnection[]>("list_org_connections");
}

export async function getWorkbookStatus(): Promise<WorkbookFileStatus> {
  return invoke<WorkbookFileStatus>("get_workbook_status");
}

export async function getFiscalCalendar(): Promise<FiscalCalendar> {
  return invoke<FiscalCalendar>("get_fiscal_calendar");
}

export async function setFiscalCalendar(
  calendar: FiscalCalendar,
): Promise<FiscalCalendar> {
  return invoke<FiscalCalendar>("set_fiscal_calendar", { calendar });
}

export async function pickSaveWorkbookPath(
  defaultName?: string,
): Promise<string | null> {
  return invoke<string | null>("pick_save_workbook_path", {
    defaultName: defaultName ?? null,
  });
}

export async function pickExportTemplatePath(
  defaultName?: string,
): Promise<string | null> {
  return invoke<string | null>("pick_export_template_path", {
    defaultName: defaultName ?? null,
  });
}

export async function pickOpenWorkbookPath(): Promise<string | null> {
  return invoke<string | null>("pick_open_workbook_path");
}

export async function saveWorkbook(
  path?: string | null,
): Promise<WorkbookFileStatus> {
  return invoke<WorkbookFileStatus>("save_workbook", { path: path ?? null });
}

export async function exportTemplate(path: string): Promise<WorkbookFileStatus> {
  return invoke<WorkbookFileStatus>("export_template", { path });
}

export async function openWorkbook(path: string): Promise<WorkbookOpenResult> {
  return invoke<WorkbookOpenResult>("open_workbook", { path });
}

export async function getDataModelSnapshot(): Promise<DataModelSnapshot> {
  return invoke<DataModelSnapshot>("get_data_model_snapshot");
}

export async function createQuery(
  input: SaveQueryInput,
): Promise<QuerySaveResult> {
  return invoke<QuerySaveResult>("create_query", { input });
}

export async function updateQuery(
  queryId: string,
  input: SaveQueryInput,
): Promise<QueryDefinition> {
  return invoke<QueryDefinition>("update_query", { queryId, input });
}

export async function deleteQuery(queryId: string): Promise<void> {
  return invoke<void>("delete_query", { queryId });
}

export async function createDerivedTable(
  input: SaveDerivedTableInput,
): Promise<DerivedTableSaveResult> {
  return invoke<DerivedTableSaveResult>("create_derived_table", { input });
}

export async function updateDerivedTable(
  derivedTableId: string,
  input: SaveDerivedTableInput,
): Promise<DerivedTableSaveResult> {
  return invoke<DerivedTableSaveResult>("update_derived_table", {
    derivedTableId,
    input,
  });
}

export async function deleteDerivedTable(
  derivedTableId: string,
): Promise<void> {
  return invoke<void>("delete_derived_table", { derivedTableId });
}

export async function refreshDerivedTable(
  derivedTableId: string,
): Promise<DerivedTableSaveResult> {
  return invoke<DerivedTableSaveResult>("refresh_derived_table", {
    derivedTableId,
  });
}

export async function executeQuery(
  runId: string,
  request: QueryRequest,
): Promise<DatasetSummary> {
  return invoke<DatasetSummary>("execute_query", { runId, request });
}

export async function refreshDataset(
  runId: string,
  queryId: string,
): Promise<DatasetSummary> {
  return invoke<DatasetSummary>("refresh_dataset", { runId, queryId });
}

export async function refreshAllDatasets(
  runId: string,
): Promise<RefreshAllOutcome> {
  return invoke<RefreshAllOutcome>("refresh_all_datasets", { runId });
}

export async function cancelQuery(runId: string): Promise<boolean> {
  return invoke<boolean>("cancel_query", { runId });
}

export async function listDatasets(): Promise<DatasetSummary[]> {
  return invoke<DatasetSummary[]>("list_datasets");
}

export async function previewDataset(
  datasetId: string,
  offset: number,
  limit: number,
): Promise<DatasetPreview> {
  return invoke<DatasetPreview>("preview_dataset", {
    datasetId,
    offset,
    limit,
  });
}

export async function createRelationship(
  input: RelationshipInput,
): Promise<Relationship> {
  return invoke<Relationship>("create_relationship", { input });
}

export async function updateRelationship(
  relationshipId: string,
  input: RelationshipInput,
): Promise<Relationship> {
  return invoke<Relationship>("update_relationship", {
    relationshipId,
    input,
  });
}

export async function deleteRelationship(
  relationshipId: string,
): Promise<void> {
  return invoke<void>("delete_relationship", { relationshipId });
}

export async function saveModelLayout(
  layout: Record<string, NodePosition>,
): Promise<Record<string, NodePosition>> {
  return invoke<Record<string, NodePosition>>("save_model_layout", { layout });
}

export async function createMeasure(input: SaveMeasureInput): Promise<Measure> {
  return invoke<Measure>("create_measure", { input });
}

export async function updateMeasure(
  measureId: string,
  input: SaveMeasureInput,
): Promise<Measure> {
  return invoke<Measure>("update_measure", { measureId, input });
}

export async function deleteMeasure(measureId: string): Promise<void> {
  return invoke<void>("delete_measure", { measureId });
}

export async function validateMeasure(
  input: SaveMeasureInput,
  editingId?: string | null,
): Promise<MeasureValidationResult> {
  return invoke<MeasureValidationResult>("validate_measure", {
    input,
    editingId: editingId ?? null,
  });
}

export async function listOrgSObjects(
  orgConnectionId: string,
): Promise<SObjectSummary[]> {
  return invoke<SObjectSummary[]>("list_org_sobjects", { orgConnectionId });
}

export async function describeOrgSObject(
  orgConnectionId: string,
  sobject: string,
): Promise<SObjectSchema> {
  return invoke<SObjectSchema>("describe_org_sobject", {
    orgConnectionId,
    sobject,
  });
}

export async function listReports(): Promise<Report[]> {
  return invoke<Report[]>("list_reports");
}

export async function createReport(name: string): Promise<Report> {
  return invoke<Report>("create_report", { name });
}

export async function renameReport(
  reportId: string,
  name: string,
): Promise<Report> {
  return invoke<Report>("rename_report", { reportId, name });
}

export async function deleteReport(reportId: string): Promise<void> {
  return invoke<void>("delete_report", { reportId });
}

export async function createPage(
  reportId: string,
  name: string,
): Promise<Page> {
  return invoke<Page>("create_page", { reportId, name });
}

export async function renamePage(
  reportId: string,
  pageId: string,
  name: string,
): Promise<Page> {
  return invoke<Page>("rename_page", { reportId, pageId, name });
}

export async function reorderPages(
  reportId: string,
  pageIds: string[],
): Promise<Report> {
  return invoke<Report>("reorder_pages", { reportId, pageIds });
}

export async function deletePage(
  reportId: string,
  pageId: string,
): Promise<void> {
  return invoke<void>("delete_page", { reportId, pageId });
}

export async function updatePageDrillThrough(
  reportId: string,
  pageId: string,
  drillThroughFields: FieldRef[],
  drillThroughKeepFilters: boolean,
): Promise<ReportHistoryStep> {
  return invoke<ReportHistoryStep>("update_page_drill_through", {
    reportId,
    pageId,
    drillThroughFields,
    drillThroughKeepFilters,
  });
}

export async function saveVisual(
  reportId: string,
  pageId: string,
  visual: VisualInput,
): Promise<Visual> {
  return invoke<Visual>("save_visual", { reportId, pageId, visual });
}

export async function duplicateVisual(
  reportId: string,
  pageId: string,
  visualId: string,
): Promise<Visual> {
  return invoke<Visual>("duplicate_visual", { reportId, pageId, visualId });
}

export async function deleteVisual(
  reportId: string,
  pageId: string,
  visualId: string,
): Promise<void> {
  return invoke<void>("delete_visual", { reportId, pageId, visualId });
}

export async function reorderVisuals(
  reportId: string,
  pageId: string,
  visualIds: string[],
): Promise<Page> {
  return invoke<Page>("reorder_visuals", { reportId, pageId, visualIds });
}

export async function saveSlicer(
  reportId: string,
  pageId: string,
  slicer: SlicerInput,
): Promise<PageSlicer> {
  return invoke<PageSlicer>("save_slicer", { reportId, pageId, slicer });
}

export async function deleteSlicer(
  reportId: string,
  pageId: string,
  slicerId: string,
): Promise<void> {
  return invoke<void>("delete_slicer", { reportId, pageId, slicerId });
}

export async function clearPageSlicers(
  reportId: string,
  pageId: string,
): Promise<Page> {
  return invoke<Page>("clear_page_slicers", { reportId, pageId });
}

export async function getReportHistoryState(): Promise<ReportHistoryState> {
  return invoke<ReportHistoryState>("get_report_history_state");
}

export async function undoReportChange(): Promise<ReportHistoryStep> {
  return invoke<ReportHistoryStep>("undo_report_change");
}

export async function redoReportChange(): Promise<ReportHistoryStep> {
  return invoke<ReportHistoryStep>("redo_report_change");
}

export async function querySlicerOptions(
  reportId: string,
  pageId: string,
  slicerId: string,
  search?: string | null,
  limit?: number | null,
  drillThroughFilters: DrillThroughFilter[] = [],
): Promise<SlicerOptions> {
  return invoke<SlicerOptions>("query_slicer_options", {
    reportId,
    pageId,
    slicerId,
    search: search ?? null,
    limit: limit ?? null,
    ...(drillThroughFilters.length > 0 ? { drillThroughFilters } : {}),
  });
}

export async function queryFieldOptions(
  field: FieldRef,
  mode: SlicerMode,
  search?: string | null,
  limit?: number | null,
): Promise<SlicerOptions> {
  return invoke<SlicerOptions>("query_field_options", {
    field,
    mode,
    search: search ?? null,
    limit: limit ?? null,
  });
}

export async function queryVisual(
  reportId: string,
  pageId: string,
  visualId: string,
  offset: number,
  filters: CrossFilter[] = [],
  drillThroughFilters: DrillThroughFilter[] = [],
): Promise<VisualData> {
  return invoke<VisualData>("query_visual", {
    reportId,
    pageId,
    visualId,
    filters,
    offset,
    ...(drillThroughFilters.length > 0 ? { drillThroughFilters } : {}),
  });
}

export async function pickExportCsvPath(
  defaultName?: string | null,
): Promise<string | null> {
  return invoke<string | null>("pick_export_csv_path", {
    defaultName: defaultName ?? null,
  });
}

export async function pickExportXlsxPath(
  defaultName?: string | null,
): Promise<string | null> {
  return invoke<string | null>("pick_export_xlsx_path", {
    defaultName: defaultName ?? null,
  });
}

export async function pickExportPngPath(
  defaultName?: string | null,
): Promise<string | null> {
  return invoke<string | null>("pick_export_png_path", {
    defaultName: defaultName ?? null,
  });
}

export async function pickExportPdfPath(
  defaultName?: string | null,
): Promise<string | null> {
  return invoke<string | null>("pick_export_pdf_path", {
    defaultName: defaultName ?? null,
  });
}

export async function exportVisualCsv(
  reportId: string,
  pageId: string,
  visualId: string,
  path: string,
  filters: CrossFilter[] = [],
  drillThroughFilters: DrillThroughFilter[] = [],
): Promise<ExportResult> {
  return invoke<ExportResult>("export_visual_csv", {
    reportId,
    pageId,
    visualId,
    filters,
    path,
    ...(drillThroughFilters.length > 0 ? { drillThroughFilters } : {}),
  });
}

export async function exportVisualXlsx(
  reportId: string,
  pageId: string,
  visualId: string,
  path: string,
  filters: CrossFilter[] = [],
  drillThroughFilters: DrillThroughFilter[] = [],
): Promise<ExportResult> {
  return invoke<ExportResult>("export_visual_xlsx", {
    reportId,
    pageId,
    visualId,
    filters,
    path,
    ...(drillThroughFilters.length > 0 ? { drillThroughFilters } : {}),
  });
}

export async function exportPageXlsx(
  reportId: string,
  pageId: string,
  path: string,
  filters: CrossFilter[] = [],
  drillThroughFilters: DrillThroughFilter[] = [],
): Promise<ExportResult> {
  return invoke<ExportResult>("export_page_xlsx", {
    reportId,
    pageId,
    filters,
    path,
    ...(drillThroughFilters.length > 0 ? { drillThroughFilters } : {}),
  });
}

export async function exportPagePng(
  pngBase64: string,
  path: string,
): Promise<PageSnapshotExportResult> {
  return invoke<PageSnapshotExportResult>("export_page_png", {
    pngBase64,
    path,
  });
}

export async function exportPagePdf(
  imageBase64: string,
  title: string,
  path: string,
): Promise<PageSnapshotExportResult> {
  return invoke<PageSnapshotExportResult>("export_page_pdf", {
    imageBase64,
    title,
    path,
  });
}

export async function exportReportPdf(
  imagesBase64: string[],
  title: string,
  path: string,
): Promise<ReportPdfExportResult> {
  return invoke<ReportPdfExportResult>("export_report_pdf", {
    imagesBase64,
    title,
    path,
  });
}

export async function validateCalculatedColumn(
  input: SaveCalculatedColumnInput,
): Promise<CalculatedColumnValidationResult> {
  return invoke<CalculatedColumnValidationResult>(
    "validate_calculated_column",
    { input },
  );
}

export async function saveCalculatedColumn(
  input: SaveCalculatedColumnInput,
): Promise<CalculatedColumnSaveResult> {
  return invoke<CalculatedColumnSaveResult>("save_calculated_column", {
    input,
  });
}

export async function deleteCalculatedColumn(
  calculatedColumnId: string,
): Promise<void> {
  return invoke<void>("delete_calculated_column", { calculatedColumnId });
}

export async function onQueryProgress(
  handler: (progress: QueryProgress) => void,
): Promise<UnlistenFn> {
  return listen<QueryProgress>("query-progress", (event) => {
    handler(event.payload);
  });
}
