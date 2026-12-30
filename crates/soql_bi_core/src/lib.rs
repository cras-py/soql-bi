use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use duckdb::Connection;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub mod calculated_columns;
pub mod data_model;
pub mod derived_tables;
pub mod duckdb_loader;
pub mod export;
pub mod join_planner;
pub mod measures;
pub mod page_snapshot;
pub mod reporting;
pub mod salesforce;
pub mod sf_cli;
pub mod soql;
mod sql_lexer;
pub mod workbook;

pub use calculated_columns::{
    CalculatedColumn, CalculatedColumnSaveResult, CalculatedColumnValidationResult,
    SaveCalculatedColumnInput,
};
pub use data_model::{
    BrokenReferenceKind, DataModelSnapshot, FilterDirection, NodePosition, RefreshAllOutcome,
    RefreshFailure, Relationship, RelationshipInput, SchemaDriftWarning,
    DEFAULT_REFRESH_CONCURRENCY, MAX_REFRESH_CONCURRENCY, SOFT_QUERY_LIMIT,
};
pub use derived_tables::{DerivedTableDefinition, DerivedTableSaveResult, SaveDerivedTableInput};
pub use export::{sanitize_xlsx_sheet_name, ExportResult, MAX_EXPORT_ROWS};
pub use join_planner::{FilterPredicate, FilterSpec};
pub use measures::{Measure, MeasureValidationResult, SaveMeasureInput};
pub use page_snapshot::{
    build_landscape_pdf_from_image, build_landscape_pdf_from_images, write_page_pdf,
    write_page_pdf_base64, write_page_png, write_page_png_base64, write_report_pdf,
    write_report_pdf_base64, PageSnapshotExportResult, ReportPdfExportResult,
    LANDSCAPE_PDF_HEIGHT_PT, LANDSCAPE_PDF_WIDTH_PT,
};
pub use reporting::{
    date_bucket_to_iso_range, date_bucket_to_iso_range_with_calendar, Aggregation,
    CategoricalSlicerOption, ChartSeries, ChartSortBy, CrossFilter, DateGranularity,
    DrillThroughFilter, DrillThroughFilterCondition, FieldRef, FiscalCalendar, FiscalYearNaming,
    GridLayout, MatrixRow, MatrixValueSpec, NumberFormat, Page, PageSlicer, Report, ScatterPoint,
    ScatterSeries, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection, SortDirection,
    TopNDirection, ValueField, Visual, VisualConfig, VisualData, VisualFilter,
    VisualFilterCondition, VisualInput, VisualTableColumn, MAX_TOP_N_COUNT,
};
pub use sf_cli::{discover_sf_orgs, CliRunner, DiscoveredSfOrg, SystemSfCliRunner};
pub use workbook::{
    WorkbookFileStatus, WorkbookManifest, WorkbookOpenResult, WORKBOOK_FORMAT_VERSION,
};

pub const DEFAULT_MAX_ROWS: usize = 150_000;
pub const MAX_REPORT_UNDO_HISTORY: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportHistoryState {
    pub can_undo: bool,
    pub can_redo: bool,
    pub undo_depth: usize,
    pub redo_depth: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportHistoryStep {
    pub reports: Vec<Report>,
    pub history: ReportHistoryState,
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("analytical engine error: {0}")]
    Engine(#[from] duckdb::Error),

    #[error("Salesforce CLI error: {0}")]
    SfCli(String),

    #[error("Salesforce API error ({status}): {message}")]
    SalesforceApi { status: u16, message: String },

    #[error("invalid SOQL query: {0}")]
    InvalidSoql(String),

    #[error(
        "child subqueries inside SELECT are not supported in v1; create a separate Query and link the Datasets with a Relationship instead"
    )]
    ChildSubqueryNotSupported,

    #[error("query cancelled")]
    Cancelled,

    #[error(
        "query reached the {limit}-row safety cap ({fetched} rows fetched); raise the query row cap or add a WHERE/LIMIT filter"
    )]
    RowLimitExceeded { limit: usize, fetched: usize },

    #[error("org connection not found: {0}")]
    OrgConnectionNotFound(String),

    #[error("query not found: {0}")]
    QueryNotFound(String),

    #[error("dataset not found: {0}")]
    DatasetNotFound(String),

    #[error("relationship not found: {0}")]
    RelationshipNotFound(String),

    #[error("invalid relationship: {0}")]
    InvalidRelationship(String),

    #[error("{0}")]
    RelationshipCycle(String),

    #[error("report not found: {0}")]
    ReportNotFound(String),

    #[error("page not found: {0}")]
    PageNotFound(String),

    #[error("visual not found: {0}")]
    VisualNotFound(String),

    #[error("invalid report: {0}")]
    InvalidReport(String),

    #[error("invalid page: {0}")]
    InvalidPage(String),

    #[error("invalid visual configuration: {0}")]
    InvalidVisual(String),

    #[error("column `{column}` is missing from Dataset `{dataset_name}` (schema drift)")]
    VisualColumnMissing {
        dataset_name: String,
        column: String,
    },

    #[error("Org Connection `{org_name}`{} is not authenticated on this machine; remap it to a local sf CLI org before refreshing", if org_id.is_empty() { String::new() } else { format!(" ({org_id})") })]
    OrgConnectionUnauthenticated { org_name: String, org_id: String },

    #[error("Workbook I/O error: {0}")]
    WorkbookIo(String),

    #[error("invalid .soqlbi workbook: {0}")]
    InvalidWorkbook(String),

    #[error("no destination path set for this Workbook; use Save As first")]
    NoWorkbookPath,

    #[error("invalid Derived Table: {0}")]
    InvalidDerivedTable(String),

    #[error("Derived Table not found: {0}")]
    DerivedTableNotFound(String),

    #[error("{0}")]
    DerivedTableCycle(String),

    #[error("invalid Measure: {0}")]
    InvalidMeasure(String),

    #[error("Measure not found: {0}")]
    MeasureNotFound(String),

    #[error("{0}")]
    MeasureCycle(String),

    #[error("invalid Slicer: {0}")]
    InvalidSlicer(String),

    #[error("Slicer not found: {0}")]
    SlicerNotFound(String),

    #[error("export error: {0}")]
    Export(String),

    #[error("invalid Fiscal Calendar: {0}")]
    InvalidFiscalCalendar(String),

    #[error("invalid Calculated Column: {0}")]
    InvalidCalculatedColumn(String),

    #[error("Calculated Column not found: {0}")]
    CalculatedColumnNotFound(String),

    #[error("{0}")]
    CalculatedColumnCycle(String),

    #[error("invalid Data Model layout: {0}")]
    InvalidModelLayout(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub duckdb_version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OrgAuthStatus {
    #[default]
    Authenticated,
    Unauthenticated,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrgConnection {
    pub id: String,
    pub name: String,
    pub org_id: String,
    pub instance_url: String,
    pub username: String,
    pub api_version: String,
    pub is_sandbox: bool,
    #[serde(default)]
    pub auth_status: OrgAuthStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryDefinition {
    pub id: String,
    pub name: String,
    pub org_connection_id: String,
    pub soql: String,
    pub max_rows: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveQueryInput {
    pub org_connection_id: String,
    pub name: String,
    pub soql: String,
    pub max_rows: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuerySaveResult {
    pub query: QueryDefinition,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryRequest {
    #[serde(default)]
    pub query_id: Option<String>,
    pub org_connection_id: String,
    pub dataset_name: String,
    pub soql: String,
    pub max_rows: Option<usize>,
}

impl From<QueryDefinition> for QueryRequest {
    fn from(query: QueryDefinition) -> Self {
        Self {
            query_id: Some(query.id),
            org_connection_id: query.org_connection_id,
            dataset_name: query.name,
            soql: query.soql,
            max_rows: Some(query.max_rows),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryProgress {
    pub dataset_name: String,
    pub rows_fetched: usize,
    pub total_size: Option<usize>,
    pub page: usize,
    pub done: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetColumn {
    pub name: String,
    pub duckdb_type: String,
    pub salesforce_type: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_calculated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetSummary {
    pub id: String,
    pub name: String,
    pub org_connection_id: String,
    pub soql: String,
    pub max_rows: usize,
    pub row_count: usize,
    pub columns: Vec<DatasetColumn>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_derived: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetPreview {
    pub dataset: DatasetSummary,
    pub offset: usize,
    pub limit: usize,
    pub rows: Vec<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SObjectSummary {
    pub name: String,
    pub label: String,
    pub custom: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SObjectFieldSummary {
    pub name: String,
    pub label: String,
    pub field_type: String,
    pub relationship_name: Option<String>,
    pub reference_to: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SObjectSchema {
    pub name: String,
    pub fields: Vec<SObjectFieldSummary>,
}

/// Fetched and flattened SOQL payload ready to be materialized into DuckDB.
pub struct FetchedQueryData {
    pub query_id: Option<String>,
    pub org_connection_id: String,
    pub dataset_name: String,
    pub soql: String,
    pub max_rows: usize,
    pub dataset: soql::FlattenedDataset,
    pub describes: HashMap<String, salesforce::DescribeField>,
}

/// A single refresh job pairing a saved Query with its resolved OrgConnection.
#[derive(Debug, Clone)]
pub struct RefreshJob {
    pub query: QueryDefinition,
    pub org: OrgConnection,
}

/// Outcome of fetching a batch of Queries concurrently before DuckDB materialization.
pub struct FetchedRefreshBatch {
    pub fetched: Vec<FetchedQueryData>,
    pub failures: Vec<RefreshFailure>,
}

#[derive(Debug, Clone)]
pub(crate) struct StoredDataset {
    pub(crate) summary: DatasetSummary,
    pub(crate) duckdb_table_name: String,
}

pub struct WorkbookSession {
    pub(crate) conn: Connection,
    pub(crate) org_connections: HashMap<String, OrgConnection>,
    pub(crate) queries: HashMap<String, QueryDefinition>,
    pub(crate) query_order: Vec<String>,
    pub(crate) derived_tables: HashMap<String, DerivedTableDefinition>,
    pub(crate) derived_table_order: Vec<String>,
    pub(crate) measures: HashMap<String, Measure>,
    pub(crate) measure_order: Vec<String>,
    pub(crate) calculated_columns: HashMap<String, CalculatedColumn>,
    pub(crate) calculated_column_order: Vec<String>,
    pub(crate) datasets: HashMap<String, StoredDataset>,
    pub(crate) dataset_order: Vec<String>,
    pub(crate) relationships: Vec<Relationship>,
    pub(crate) reports: Vec<Report>,
    pub(crate) fiscal_calendar: FiscalCalendar,
    pub(crate) model_layout: HashMap<String, NodePosition>,
    report_undo_stack: VecDeque<Vec<Report>>,
    report_redo_stack: Vec<Vec<Report>>,
    pub(crate) current_workbook_path: Option<PathBuf>,
    sobjects_cache: HashMap<String, Vec<SObjectSummary>>,
    schema_cache: HashMap<(String, String), SObjectSchema>,
}

impl WorkbookSession {
    pub fn open_in_memory() -> Result<Self, CoreError> {
        let conn = Connection::open_in_memory()?;
        Ok(Self {
            conn,
            org_connections: HashMap::new(),
            queries: HashMap::new(),
            query_order: Vec::new(),
            derived_tables: HashMap::new(),
            derived_table_order: Vec::new(),
            measures: HashMap::new(),
            measure_order: Vec::new(),
            calculated_columns: HashMap::new(),
            calculated_column_order: Vec::new(),
            datasets: HashMap::new(),
            dataset_order: Vec::new(),
            relationships: Vec::new(),
            reports: Vec::new(),
            fiscal_calendar: FiscalCalendar::default(),
            model_layout: HashMap::new(),
            report_undo_stack: VecDeque::new(),
            report_redo_stack: Vec::new(),
            current_workbook_path: None,
            sobjects_cache: HashMap::new(),
            schema_cache: HashMap::new(),
        })
    }

    pub fn workbook_status(&self) -> WorkbookFileStatus {
        WorkbookFileStatus::from_path(self.current_workbook_path.as_deref())
    }

    pub fn fiscal_calendar(&self) -> FiscalCalendar {
        self.fiscal_calendar
    }

    pub fn set_fiscal_calendar(
        &mut self,
        calendar: FiscalCalendar,
    ) -> Result<FiscalCalendar, CoreError> {
        let validated = calendar.validated()?;
        self.fiscal_calendar = validated;
        Ok(validated)
    }

    pub fn save_workbook(&mut self, path: Option<&Path>) -> Result<WorkbookFileStatus, CoreError> {
        let target: PathBuf = match path {
            Some(p) => p.to_path_buf(),
            None => self
                .current_workbook_path
                .clone()
                .ok_or(CoreError::NoWorkbookPath)?,
        };
        let status = workbook::save_workbook_to_path(self, &target)?;
        self.current_workbook_path = Some(target);
        Ok(status)
    }

    pub fn export_template(&self, path: &Path) -> Result<WorkbookFileStatus, CoreError> {
        workbook::export_template_to_path(self, path)
    }

    pub fn open_workbook(
        path: &Path,
        cli: &dyn CliRunner,
    ) -> Result<(Self, WorkbookOpenResult), CoreError> {
        workbook::open_workbook_from_path(path, cli)
    }

    pub fn engine_health(&self) -> Result<EngineHealth, CoreError> {
        let duckdb_version: String = self
            .conn
            .query_row("SELECT version()", [], |row| row.get(0))?;

        Ok(EngineHealth { duckdb_version })
    }

    pub fn import_org_connection(
        &mut self,
        name: Option<String>,
        org: DiscoveredSfOrg,
    ) -> OrgConnection {
        let display_name = name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .or_else(|| org.alias.clone())
            .unwrap_or_else(|| org.username.clone());

        if let Some(existing) = self
            .org_connections
            .values_mut()
            .find(|c| c.org_id == org.org_id && c.username == org.username)
        {
            existing.name = display_name;
            existing.instance_url = org.instance_url;
            existing.api_version = org.api_version;
            existing.is_sandbox = org.is_sandbox;
            existing.auth_status = OrgAuthStatus::Authenticated;
            return existing.clone();
        }

        let conn = OrgConnection {
            id: uuid::Uuid::new_v4().to_string(),
            name: display_name,
            org_id: org.org_id,
            instance_url: org.instance_url,
            username: org.username,
            api_version: org.api_version,
            is_sandbox: org.is_sandbox,
            auth_status: OrgAuthStatus::Authenticated,
        };
        self.org_connections.insert(conn.id.clone(), conn.clone());
        conn
    }

    pub fn remap_org_connection(
        &mut self,
        org_connection_id: &str,
        org: DiscoveredSfOrg,
    ) -> Result<OrgConnection, CoreError> {
        if let Some(status) = org.connected_status.as_deref() {
            if !status.eq_ignore_ascii_case("connected") {
                return Err(CoreError::SfCli(format!(
                    "local org `{}` is not connected ({status}); authenticate it with `sf org login web` first",
                    org.username
                )));
            }
        }
        let existing = self
            .org_connections
            .get_mut(org_connection_id)
            .ok_or_else(|| CoreError::OrgConnectionNotFound(org_connection_id.to_string()))?;
        existing.org_id = org.org_id;
        existing.instance_url = org.instance_url;
        existing.username = org.username;
        existing.api_version = org.api_version;
        existing.is_sandbox = org.is_sandbox;
        existing.auth_status = OrgAuthStatus::Authenticated;
        let updated = existing.clone();

        // Clear any cached schema metadata for this Org Connection after remapping.
        self.sobjects_cache.remove(org_connection_id);
        self.schema_cache
            .retain(|(conn_id, _), _| conn_id != org_connection_id);

        Ok(updated)
    }

    pub fn list_org_connections(&self) -> Vec<OrgConnection> {
        let mut list: Vec<OrgConnection> = self.org_connections.values().cloned().collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    pub fn get_org_connection(&self, id: &str) -> Result<OrgConnection, CoreError> {
        self.org_connections
            .get(id)
            .cloned()
            .ok_or_else(|| CoreError::OrgConnectionNotFound(id.to_string()))
    }

    // --- Query management ---

    fn has_table_name_conflict(&self, name: &str, exclude_id: Option<&str>) -> bool {
        let query_conflict = self
            .queries
            .values()
            .any(|q| Some(q.id.as_str()) != exclude_id && q.name.eq_ignore_ascii_case(name));
        let derived_conflict = self
            .derived_tables
            .values()
            .any(|dt| Some(dt.id.as_str()) != exclude_id && dt.name.eq_ignore_ascii_case(name));
        let dataset_conflict = self.datasets.values().any(|d| {
            Some(d.summary.id.as_str()) != exclude_id && d.summary.name.eq_ignore_ascii_case(name)
        });
        query_conflict || derived_conflict || dataset_conflict
    }

    fn validate_query_input(
        &self,
        input: &SaveQueryInput,
        editing_id: Option<&str>,
    ) -> Result<(String, String, usize), CoreError> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(CoreError::InvalidSoql("Query name cannot be empty".into()));
        }
        if !self.org_connections.contains_key(&input.org_connection_id) {
            return Err(CoreError::OrgConnectionNotFound(
                input.org_connection_id.clone(),
            ));
        }
        if self.has_table_name_conflict(&name, editing_id) {
            return Err(CoreError::InvalidSoql(format!(
                "a Dataset or Derived Table named `{name}` already exists"
            )));
        }

        let parsed = soql::parse_and_validate_soql(&input.soql)?;
        Ok((
            name,
            parsed.normalized,
            input.max_rows.unwrap_or(DEFAULT_MAX_ROWS),
        ))
    }

    pub fn create_query(&mut self, input: SaveQueryInput) -> Result<QuerySaveResult, CoreError> {
        let (name, soql, max_rows) = self.validate_query_input(&input, None)?;
        let query = QueryDefinition {
            id: uuid::Uuid::new_v4().to_string(),
            name,
            org_connection_id: input.org_connection_id,
            soql,
            max_rows,
        };
        self.query_order.push(query.id.clone());
        self.queries.insert(query.id.clone(), query.clone());

        let warning = data_model::query_limit_warning(self.queries.len());
        Ok(QuerySaveResult { query, warning })
    }

    pub fn update_query(
        &mut self,
        query_id: &str,
        input: SaveQueryInput,
    ) -> Result<QueryDefinition, CoreError> {
        if !self.queries.contains_key(query_id) {
            return Err(CoreError::QueryNotFound(query_id.to_string()));
        }
        let (name, soql, max_rows) = self.validate_query_input(&input, Some(query_id))?;

        let renamed = self
            .queries
            .get(query_id)
            .map(|q| !q.name.eq_ignore_ascii_case(&name))
            .unwrap_or(false);

        let updated = QueryDefinition {
            id: query_id.to_string(),
            name: name.clone(),
            org_connection_id: input.org_connection_id.clone(),
            soql: soql.clone(),
            max_rows,
        };
        self.queries.insert(query_id.to_string(), updated.clone());

        if let Some(ds) = self.datasets.get_mut(query_id) {
            ds.summary.name = name;
            ds.summary.org_connection_id = input.org_connection_id;
            ds.summary.soql = soql;
            ds.summary.max_rows = max_rows;
        }

        if renamed {
            self.re_materialize_derived_tables(None);
        }

        Ok(updated)
    }

    pub fn delete_query(&mut self, query_id: &str) -> Result<(), CoreError> {
        if self.queries.remove(query_id).is_none() {
            return Err(CoreError::QueryNotFound(query_id.to_string()));
        }
        self.query_order.retain(|id| id != query_id);

        if let Some(stored) = self.datasets.remove(query_id) {
            self.dataset_order.retain(|id| id != query_id);
            let drop_sql = format!(
                "DROP TABLE IF EXISTS {}",
                duckdb_loader::quote_ident(&stored.duckdb_table_name)
            );
            let _ = self.conn.execute(&drop_sql, []);
        }
        self.model_layout.remove(query_id);

        self.re_materialize_derived_tables(None);
        Ok(())
    }

    pub fn list_queries(&self) -> Vec<QueryDefinition> {
        self.query_order
            .iter()
            .filter_map(|id| self.queries.get(id).cloned())
            .collect()
    }

    pub fn get_query(&self, query_id: &str) -> Result<QueryDefinition, CoreError> {
        self.queries
            .get(query_id)
            .cloned()
            .ok_or_else(|| CoreError::QueryNotFound(query_id.to_string()))
    }

    pub fn build_refresh_jobs(&self) -> Result<Vec<RefreshJob>, CoreError> {
        let mut jobs = Vec::with_capacity(self.query_order.len());
        for query in self.list_queries() {
            let org = self.get_org_connection(&query.org_connection_id)?;
            jobs.push(RefreshJob { query, org });
        }
        Ok(jobs)
    }

    // --- Query execution & refresh ---

    pub fn execute_query<F>(
        &mut self,
        cli: &dyn CliRunner,
        request: QueryRequest,
        cancel: Arc<AtomicBool>,
        on_progress: F,
    ) -> Result<DatasetSummary, CoreError>
    where
        F: FnMut(QueryProgress),
    {
        let org = self.get_org_connection(&request.org_connection_id)?;
        let fetched = fetch_query_data(&org, cli, request, &cancel, on_progress)?;
        if cancel.load(Ordering::SeqCst) {
            return Err(CoreError::Cancelled);
        }
        self.store_fetched_dataset(fetched)
    }

    pub fn refresh_dataset<F>(
        &mut self,
        cli: &dyn CliRunner,
        query_id: &str,
        cancel: Arc<AtomicBool>,
        on_progress: F,
    ) -> Result<DatasetSummary, CoreError>
    where
        F: FnMut(QueryProgress),
    {
        let query = self.get_query(query_id)?;
        self.execute_query(cli, query.into(), cancel, on_progress)
    }

    pub fn refresh_all_datasets<F>(
        &mut self,
        cli: &dyn CliRunner,
        concurrency: usize,
        cancel: Arc<AtomicBool>,
        on_progress: F,
    ) -> Result<RefreshAllOutcome, CoreError>
    where
        F: Fn(QueryProgress) + Send + Sync,
    {
        let jobs = self.build_refresh_jobs()?;
        let batch = fetch_refresh_batch(jobs, cli, concurrency, &cancel, on_progress)?;
        self.apply_refresh_batch(batch)
    }

    pub fn apply_refresh_batch(
        &mut self,
        batch: FetchedRefreshBatch,
    ) -> Result<RefreshAllOutcome, CoreError> {
        let mut refreshed = Vec::with_capacity(batch.fetched.len());
        let mut failures = batch.failures;

        for fetched in batch.fetched {
            let qid = fetched.query_id.clone().unwrap_or_default();
            let dname = fetched.dataset_name.clone();
            match self.store_fetched_dataset_inner(fetched) {
                Ok(summary) => refreshed.push(summary),
                Err(err) => failures.push(RefreshFailure {
                    query_id: qid,
                    dataset_name: dname,
                    error: err.to_string(),
                }),
            }
        }

        self.re_materialize_derived_tables(None);

        let warnings = self.schema_drift_warnings();
        Ok(RefreshAllOutcome {
            refreshed,
            failures,
            warnings,
        })
    }

    pub fn store_fetched_dataset(
        &mut self,
        fetched: FetchedQueryData,
    ) -> Result<DatasetSummary, CoreError> {
        let summary = self.store_fetched_dataset_inner(fetched)?;
        self.re_materialize_derived_tables(None);
        Ok(summary)
    }

    fn store_fetched_dataset_inner(
        &mut self,
        fetched: FetchedQueryData,
    ) -> Result<DatasetSummary, CoreError> {
        // Prevent colliding with an existing Derived Table name.
        if self
            .derived_tables
            .values()
            .any(|dt| dt.name.eq_ignore_ascii_case(&fetched.dataset_name))
        {
            return Err(CoreError::InvalidSoql(format!(
                "a Derived Table named `{}` already exists",
                fetched.dataset_name
            )));
        }

        // Prevent renaming an existing Query via Run Query to collide with another Query's name.
        if let Some(ref qid) = fetched.query_id {
            if self
                .queries
                .values()
                .any(|q| &q.id != qid && q.name.eq_ignore_ascii_case(&fetched.dataset_name))
            {
                return Err(CoreError::InvalidSoql(format!(
                    "a Query named `{}` already exists",
                    fetched.dataset_name
                )));
            }
        }

        let existing_id = fetched
            .query_id
            .clone()
            .filter(|id| self.queries.contains_key(id) || self.datasets.contains_key(id))
            .or_else(|| {
                self.queries
                    .values()
                    .find(|q| q.name.eq_ignore_ascii_case(&fetched.dataset_name))
                    .map(|q| q.id.clone())
            })
            .or_else(|| {
                self.datasets
                    .values()
                    .find(|d| {
                        !d.summary.is_derived
                            && d.summary.name.eq_ignore_ascii_case(&fetched.dataset_name)
                    })
                    .map(|d| d.summary.id.clone())
            });

        let (dataset_id, duckdb_table_name) = match existing_id {
            Some(id) => {
                let tbl = self
                    .datasets
                    .get(&id)
                    .map(|d| d.duckdb_table_name.clone())
                    .unwrap_or_else(|| format!("ds_{}", id.replace('-', "_")));
                (id, tbl)
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                let tbl = format!("ds_{}", id.replace('-', "_"));
                (id, tbl)
            }
        };

        // Keep QueryDefinition synchronized 1:1 with the Dataset.
        let query_def = QueryDefinition {
            id: dataset_id.clone(),
            name: fetched.dataset_name.clone(),
            org_connection_id: fetched.org_connection_id.clone(),
            soql: fetched.soql.clone(),
            max_rows: fetched.max_rows,
        };
        if !self.queries.contains_key(&dataset_id) {
            self.query_order.push(dataset_id.clone());
        }
        self.queries.insert(dataset_id.clone(), query_def);

        let loaded = duckdb_loader::load_dataset_into_duckdb(
            &self.conn,
            &duckdb_table_name,
            &fetched.dataset,
            &fetched.describes,
        )?;

        let summary = DatasetSummary {
            id: dataset_id.clone(),
            name: fetched.dataset_name,
            org_connection_id: fetched.org_connection_id,
            soql: fetched.soql,
            max_rows: fetched.max_rows,
            row_count: loaded.row_count,
            columns: loaded.columns,
            is_derived: false,
        };

        if !self.datasets.contains_key(&dataset_id) {
            self.dataset_order.push(dataset_id.clone());
        }
        self.datasets.insert(
            dataset_id.clone(),
            StoredDataset {
                summary,
                duckdb_table_name: loaded.duckdb_table_name,
            },
        );

        // Deterministically re-materialize any Calculated Columns on this raw Dataset.
        // Never fails the SOQL refresh: broken or colliding Calculated Columns record `last_error`.
        self.re_materialize_dataset_calculated_columns(&dataset_id);

        Ok(self.datasets[&dataset_id].summary.clone())
    }

    // --- Calculated Columns ---

    pub fn list_calculated_columns(&self) -> Vec<CalculatedColumn> {
        self.calculated_column_order
            .iter()
            .filter_map(|id| self.calculated_columns.get(id).cloned())
            .collect()
    }

    fn calculated_columns_for_dataset(&self, dataset_id: &str) -> Vec<CalculatedColumn> {
        self.calculated_column_order
            .iter()
            .filter_map(|id| self.calculated_columns.get(id))
            .filter(|cc| cc.dataset_id == dataset_id)
            .cloned()
            .collect()
    }

    pub fn validate_calculated_column(
        &self,
        input: &SaveCalculatedColumnInput,
    ) -> CalculatedColumnValidationResult {
        let Some(stored) = self.datasets.get(&input.dataset_id) else {
            return CalculatedColumnValidationResult {
                valid: false,
                duckdb_type: None,
                error: Some(CoreError::DatasetNotFound(input.dataset_id.clone()).to_string()),
            };
        };
        let candidate_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let candidate = CalculatedColumn {
            id: candidate_id,
            dataset_id: input.dataset_id.clone(),
            name: input.name.trim().to_string(),
            expression: input.expression.trim().to_string(),
            last_error: None,
        };
        let siblings = self.calculated_columns_for_dataset(&input.dataset_id);
        match calculated_columns::validate_calculated_column_candidate(
            &self.conn, stored, &candidate, &siblings, true,
        ) {
            Ok(duckdb_type) => CalculatedColumnValidationResult {
                valid: true,
                duckdb_type: Some(duckdb_type),
                error: None,
            },
            Err(err) => CalculatedColumnValidationResult {
                valid: false,
                duckdb_type: None,
                error: Some(err.to_string()),
            },
        }
    }

    pub fn save_calculated_column(
        &mut self,
        input: SaveCalculatedColumnInput,
    ) -> Result<CalculatedColumnSaveResult, CoreError> {
        let editing_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if let Some(ref id) = editing_id {
            let existing = self
                .calculated_columns
                .get(id)
                .ok_or_else(|| CoreError::CalculatedColumnNotFound(id.clone()))?;
            if existing.dataset_id != input.dataset_id {
                return Err(CoreError::InvalidCalculatedColumn(
                    "cannot move a Calculated Column to a different Dataset; delete and recreate it instead"
                        .into(),
                ));
            }
        }

        let stored = self
            .datasets
            .get(&input.dataset_id)
            .ok_or_else(|| CoreError::DatasetNotFound(input.dataset_id.clone()))?;

        let clean_name = calculated_columns::validate_calculated_column_name(&input.name)?;
        let normalized_expr =
            calculated_columns::validate_calculated_column_expression(&input.expression)?;
        let col_id = editing_id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let candidate = CalculatedColumn {
            id: col_id.clone(),
            dataset_id: input.dataset_id.clone(),
            name: clean_name,
            expression: normalized_expr,
            last_error: None,
        };

        let siblings = self.calculated_columns_for_dataset(&input.dataset_id);
        calculated_columns::validate_calculated_column_candidate(
            &self.conn, stored, &candidate, &siblings, false,
        )?;

        let mut next_dataset_cols: Vec<CalculatedColumn> = siblings
            .into_iter()
            .map(|c| if c.id == col_id { candidate.clone() } else { c })
            .collect();
        if editing_id.is_none() {
            next_dataset_cols.push(candidate.clone());
        }

        let outcome = calculated_columns::materialize_dataset_calculated_columns(
            &self.conn,
            stored,
            &next_dataset_cols,
            Some(&col_id),
        )?;

        if editing_id.is_none() {
            self.calculated_column_order.push(col_id.clone());
        }
        self.calculated_columns
            .insert(col_id.clone(), candidate.clone());
        for (id, err) in outcome.errors_by_id {
            if let Some(cc) = self.calculated_columns.get_mut(&id) {
                cc.last_error = err;
            }
        }
        if let Some(ds) = self.datasets.get_mut(&input.dataset_id) {
            ds.summary.columns = outcome.columns;
        }

        self.re_materialize_derived_tables(None);

        Ok(CalculatedColumnSaveResult {
            column: self.calculated_columns[&col_id].clone(),
            dataset: self.datasets[&input.dataset_id].summary.clone(),
        })
    }

    pub fn delete_calculated_column(
        &mut self,
        calculated_column_id: &str,
    ) -> Result<(), CoreError> {
        let removed = self
            .calculated_columns
            .remove(calculated_column_id)
            .ok_or_else(|| CoreError::CalculatedColumnNotFound(calculated_column_id.to_string()))?;
        self.calculated_column_order
            .retain(|id| id != calculated_column_id);

        self.re_materialize_dataset_calculated_columns(&removed.dataset_id);
        self.re_materialize_derived_tables(None);
        Ok(())
    }

    pub(crate) fn re_materialize_dataset_calculated_columns(&mut self, dataset_id: &str) {
        let Some(stored) = self.datasets.get(dataset_id).cloned() else {
            return;
        };
        if stored.summary.is_derived {
            return;
        }
        let ds_calc_cols = self.calculated_columns_for_dataset(dataset_id);
        if ds_calc_cols.is_empty() && !stored.summary.columns.iter().any(|c| c.is_calculated) {
            return;
        }

        match calculated_columns::materialize_dataset_calculated_columns(
            &self.conn,
            &stored,
            &ds_calc_cols,
            None,
        ) {
            Ok(outcome) => {
                for (id, err) in outcome.errors_by_id {
                    if let Some(cc) = self.calculated_columns.get_mut(&id) {
                        cc.last_error = err;
                    }
                }
                if let Some(ds) = self.datasets.get_mut(dataset_id) {
                    ds.summary.columns = outcome.columns;
                }
            }
            Err(err) => {
                for cc in ds_calc_cols {
                    if let Some(slot) = self.calculated_columns.get_mut(&cc.id) {
                        slot.last_error = Some(err.to_string());
                    }
                }
            }
        }
    }

    pub(crate) fn re_materialize_all_calculated_columns(&mut self) {
        let dataset_ids: Vec<String> = self
            .dataset_order
            .iter()
            .filter(|id| {
                self.datasets
                    .get(*id)
                    .is_some_and(|d| !d.summary.is_derived)
            })
            .cloned()
            .collect();
        for dataset_id in dataset_ids {
            self.re_materialize_dataset_calculated_columns(&dataset_id);
        }
    }

    // --- Derived Tables ---

    pub fn list_derived_tables(&self) -> Vec<DerivedTableDefinition> {
        self.derived_table_order
            .iter()
            .filter_map(|id| self.derived_tables.get(id).cloned())
            .collect()
    }

    fn visible_tables_excluding(&self, excluded_id: &str) -> Vec<(String, String)> {
        self.dataset_order
            .iter()
            .filter(|id| id.as_str() != excluded_id)
            .filter_map(|id| {
                let stored = self.datasets.get(id)?;
                if stored.summary.columns.is_empty() {
                    return None;
                }
                Some((
                    stored.summary.name.clone(),
                    stored.duckdb_table_name.clone(),
                ))
            })
            .collect()
    }

    fn validate_derived_table_input(
        &self,
        input: &SaveDerivedTableInput,
        editing_id: Option<&str>,
    ) -> Result<(String, String), CoreError> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err(CoreError::InvalidDerivedTable(
                "Derived Table name cannot be empty".into(),
            ));
        }
        if self.has_table_name_conflict(&name, editing_id) {
            return Err(CoreError::InvalidDerivedTable(format!(
                "a Dataset or Derived Table named `{name}` already exists"
            )));
        }
        let normalized_sql = derived_tables::validate_derived_table_sql(&input.sql)?;
        Ok((name, normalized_sql))
    }

    fn materialize_and_store_derived_table(
        &mut self,
        def: &DerivedTableDefinition,
    ) -> Result<DatasetSummary, CoreError> {
        let table_name = self
            .datasets
            .get(&def.id)
            .map(|d| d.duckdb_table_name.clone())
            .unwrap_or_else(|| format!("dt_{}", def.id.replace('-', "_")));
        let visible_owned = self.visible_tables_excluding(&def.id);
        let visible_refs: Vec<(&str, &str)> = visible_owned
            .iter()
            .map(|(n, t)| (n.as_str(), t.as_str()))
            .collect();
        let (row_count, columns) = derived_tables::materialize_derived_table(
            &self.conn,
            &table_name,
            &def.sql,
            &visible_refs,
        )?;

        let summary = DatasetSummary {
            id: def.id.clone(),
            name: def.name.clone(),
            org_connection_id: String::new(),
            soql: String::new(),
            max_rows: 0,
            row_count,
            columns,
            is_derived: true,
        };
        if !self.datasets.contains_key(&def.id) {
            self.dataset_order.push(def.id.clone());
        }
        self.datasets.insert(
            def.id.clone(),
            StoredDataset {
                summary: summary.clone(),
                duckdb_table_name: table_name,
            },
        );
        Ok(summary)
    }

    pub fn create_derived_table(
        &mut self,
        input: SaveDerivedTableInput,
    ) -> Result<DerivedTableSaveResult, CoreError> {
        let (name, normalized_sql) = self.validate_derived_table_input(&input, None)?;
        let id = uuid::Uuid::new_v4().to_string();
        let candidate = DerivedTableDefinition {
            id: id.clone(),
            name,
            sql: normalized_sql,
            last_error: None,
        };

        let mut all_candidates = self.list_derived_tables();
        all_candidates.push(candidate.clone());
        derived_tables::topological_sort_derived_tables(&all_candidates)?;

        let summary = self.materialize_and_store_derived_table(&candidate)?;

        self.derived_table_order.push(id.clone());
        self.derived_tables.insert(id, candidate.clone());

        Ok(DerivedTableSaveResult {
            definition: candidate,
            summary,
        })
    }

    pub fn update_derived_table(
        &mut self,
        derived_table_id: &str,
        input: SaveDerivedTableInput,
    ) -> Result<DerivedTableSaveResult, CoreError> {
        if !self.derived_tables.contains_key(derived_table_id) {
            return Err(CoreError::DerivedTableNotFound(
                derived_table_id.to_string(),
            ));
        }
        let (name, normalized_sql) =
            self.validate_derived_table_input(&input, Some(derived_table_id))?;
        let candidate = DerivedTableDefinition {
            id: derived_table_id.to_string(),
            name,
            sql: normalized_sql,
            last_error: None,
        };

        let all_candidates: Vec<DerivedTableDefinition> = self
            .list_derived_tables()
            .into_iter()
            .map(|dt| {
                if dt.id == derived_table_id {
                    candidate.clone()
                } else {
                    dt
                }
            })
            .collect();
        derived_tables::topological_sort_derived_tables(&all_candidates)?;

        let summary = self.materialize_and_store_derived_table(&candidate)?;
        self.derived_tables
            .insert(derived_table_id.to_string(), candidate.clone());

        // Re-materialize any downstream Derived Tables without double-materializing this one.
        self.re_materialize_derived_tables(Some(derived_table_id));

        Ok(DerivedTableSaveResult {
            definition: candidate,
            summary,
        })
    }

    pub fn delete_derived_table(&mut self, derived_table_id: &str) -> Result<(), CoreError> {
        if self.derived_tables.remove(derived_table_id).is_none() {
            return Err(CoreError::DerivedTableNotFound(
                derived_table_id.to_string(),
            ));
        }
        self.derived_table_order.retain(|id| id != derived_table_id);

        if let Some(stored) = self.datasets.remove(derived_table_id) {
            self.dataset_order.retain(|id| id != derived_table_id);
            let drop_sql = format!(
                "DROP TABLE IF EXISTS {}",
                duckdb_loader::quote_ident(&stored.duckdb_table_name)
            );
            let _ = self.conn.execute(&drop_sql, []);
        }
        self.model_layout.remove(derived_table_id);

        self.re_materialize_derived_tables(None);
        Ok(())
    }

    pub fn refresh_derived_table(
        &mut self,
        derived_table_id: &str,
    ) -> Result<DerivedTableSaveResult, CoreError> {
        let def = self
            .derived_tables
            .get(derived_table_id)
            .cloned()
            .ok_or_else(|| CoreError::DerivedTableNotFound(derived_table_id.to_string()))?;
        self.update_derived_table(
            derived_table_id,
            SaveDerivedTableInput {
                name: def.name,
                sql: def.sql,
            },
        )
    }

    /// Non-destructively re-materializes Derived Tables in topological dependency order.
    /// Any SQL failure records `last_error` on the Derived Table and transitively flags
    /// downstream Derived Tables as stale while preserving definitions and previous rows.
    pub(crate) fn re_materialize_derived_tables(&mut self, already_fresh_id: Option<&str>) {
        let all_defs = self.list_derived_tables();
        if all_defs.is_empty() {
            return;
        }
        let ordered_ids = match derived_tables::topological_sort_derived_tables(&all_defs) {
            Ok(ids) => ids,
            Err(err) => {
                for dt in self.derived_tables.values_mut() {
                    dt.last_error = Some(err.to_string());
                }
                return;
            }
        };

        let mut failed_names: HashMap<String, String> = HashMap::new();

        for dt_id in ordered_ids {
            if already_fresh_id == Some(dt_id.as_str()) {
                continue;
            }
            let Some(def) = self.derived_tables.get(&dt_id).cloned() else {
                continue;
            };

            let failed_upstream = derived_tables::extract_referenced_table_names(&def.sql)
                .into_iter()
                .find_map(|ref_name| failed_names.get(&ref_name.to_lowercase()).cloned());

            if let Some(upstream_name) = failed_upstream {
                let err_msg = format!(
                    "upstream Derived Table `{upstream_name}` failed to refresh; data is stale"
                );
                if let Some(stored_def) = self.derived_tables.get_mut(&dt_id) {
                    stored_def.last_error = Some(err_msg);
                }
                failed_names.insert(def.name.to_lowercase(), def.name);
                continue;
            }

            match self.materialize_and_store_derived_table(&def) {
                Ok(_) => {
                    if let Some(stored_def) = self.derived_tables.get_mut(&dt_id) {
                        stored_def.last_error = None;
                    }
                }
                Err(err) => {
                    if let Some(stored_def) = self.derived_tables.get_mut(&dt_id) {
                        stored_def.last_error = Some(err.to_string());
                    }
                    failed_names.insert(def.name.to_lowercase(), def.name);
                }
            }
        }
    }

    pub fn list_datasets(&self) -> Vec<DatasetSummary> {
        self.dataset_order
            .iter()
            .filter_map(|id| self.datasets.get(id).map(|d| d.summary.clone()))
            .collect()
    }

    pub fn preview_dataset(
        &self,
        dataset_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<DatasetPreview, CoreError> {
        let stored = self
            .datasets
            .get(dataset_id)
            .ok_or_else(|| CoreError::DatasetNotFound(dataset_id.to_string()))?;

        let rows = duckdb_loader::query_dataset_preview(
            &self.conn,
            &stored.duckdb_table_name,
            &stored.summary.columns,
            offset,
            limit,
        )?;

        Ok(DatasetPreview {
            dataset: stored.summary.clone(),
            offset,
            limit,
            rows,
        })
    }

    // --- Relationships & Data Model ---

    fn dataset_summary_map(&self) -> HashMap<String, DatasetSummary> {
        self.datasets
            .iter()
            .map(|(k, v)| (k.clone(), v.summary.clone()))
            .collect()
    }

    pub fn create_relationship(
        &mut self,
        input: RelationshipInput,
    ) -> Result<Relationship, CoreError> {
        let ds_map = self.dataset_summary_map();
        data_model::validate_relationship_input(&input, &ds_map, &self.relationships, None)?;

        let rel = Relationship {
            id: uuid::Uuid::new_v4().to_string(),
            from_dataset_id: input.from_dataset_id,
            from_column: input.from_column.trim().to_string(),
            to_dataset_id: input.to_dataset_id,
            to_column: input.to_column.trim().to_string(),
            filter_direction: input.filter_direction,
        };
        self.relationships.push(rel.clone());
        Ok(rel)
    }

    pub fn update_relationship(
        &mut self,
        relationship_id: &str,
        input: RelationshipInput,
    ) -> Result<Relationship, CoreError> {
        let Some(pos) = self
            .relationships
            .iter()
            .position(|r| r.id == relationship_id)
        else {
            return Err(CoreError::RelationshipNotFound(relationship_id.to_string()));
        };

        let ds_map = self.dataset_summary_map();
        data_model::validate_relationship_input(
            &input,
            &ds_map,
            &self.relationships,
            Some(relationship_id),
        )?;

        let updated = Relationship {
            id: relationship_id.to_string(),
            from_dataset_id: input.from_dataset_id,
            from_column: input.from_column.trim().to_string(),
            to_dataset_id: input.to_dataset_id,
            to_column: input.to_column.trim().to_string(),
            filter_direction: input.filter_direction,
        };
        self.relationships[pos] = updated.clone();
        Ok(updated)
    }

    pub fn delete_relationship(&mut self, relationship_id: &str) -> Result<(), CoreError> {
        let before = self.relationships.len();
        self.relationships.retain(|r| r.id != relationship_id);
        if self.relationships.len() == before {
            return Err(CoreError::RelationshipNotFound(relationship_id.to_string()));
        }
        Ok(())
    }

    pub fn list_relationships(&self) -> Vec<Relationship> {
        self.relationships.clone()
    }

    pub fn save_model_layout(
        &mut self,
        layout: HashMap<String, NodePosition>,
    ) -> Result<HashMap<String, NodePosition>, CoreError> {
        let mut sanitized = HashMap::with_capacity(layout.len());
        for (dataset_id, pos) in layout {
            if !pos.x.is_finite() || !pos.y.is_finite() {
                return Err(CoreError::InvalidModelLayout(format!(
                    "non-finite node coordinates for `{dataset_id}`"
                )));
            }
            if self.datasets.contains_key(&dataset_id) {
                sanitized.insert(dataset_id, pos);
            }
        }
        self.model_layout = sanitized.clone();
        Ok(sanitized)
    }

    // --- Measures ---

    pub fn list_measures(&self) -> Vec<Measure> {
        self.measure_order
            .iter()
            .filter_map(|id| self.measures.get(id).cloned())
            .collect()
    }

    fn validate_measure_candidate(
        &self,
        input: &SaveMeasureInput,
        editing_id: Option<&str>,
        allow_empty_name: bool,
    ) -> Result<(Measure, String), CoreError> {
        let name = input.name.trim().to_string();
        if !allow_empty_name && name.is_empty() {
            return Err(CoreError::InvalidMeasure(
                "Measure name cannot be empty".into(),
            ));
        }
        if name.contains("{{") || name.contains("}}") {
            return Err(CoreError::InvalidMeasure(
                "Measure name cannot contain `{{` or `}}`".into(),
            ));
        }
        let stored = self
            .datasets
            .get(&input.dataset_id)
            .ok_or_else(|| CoreError::DatasetNotFound(input.dataset_id.clone()))?;

        if !name.is_empty() {
            let duplicate = self.measures.values().any(|m| {
                Some(m.id.as_str()) != editing_id
                    && m.dataset_id == input.dataset_id
                    && m.name.eq_ignore_ascii_case(&name)
            });
            if duplicate {
                return Err(CoreError::InvalidMeasure(format!(
                    "a Measure named `{name}` already exists on `{}`",
                    stored.summary.name
                )));
            }
        }

        let expression = input.expression.trim().to_string();
        let candidate_id = editing_id
            .map(str::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let candidate = Measure {
            id: candidate_id.clone(),
            name: name.clone(),
            dataset_id: input.dataset_id.clone(),
            expression: expression.clone(),
            number_format: input.number_format,
            decimals: input.decimals.map(|d| d.min(6)),
        };

        let mut candidate_measures: Vec<Measure> = self
            .list_measures()
            .into_iter()
            .filter(|m| Some(m.id.as_str()) != editing_id)
            .collect();
        candidate_measures.push(candidate.clone());

        let initial_visiting = if name.is_empty() {
            None
        } else {
            Some((candidate_id.as_str(), name.as_str()))
        };
        let compiled = measures::validate_measure_against_duckdb(
            &self.conn,
            &expression,
            stored,
            &candidate_measures,
            initial_visiting,
        )?;

        Ok((candidate, compiled))
    }

    pub fn validate_measure(
        &self,
        input: &SaveMeasureInput,
        editing_id: Option<&str>,
    ) -> MeasureValidationResult {
        match self.validate_measure_candidate(input, editing_id, true) {
            Ok((_, compiled)) => MeasureValidationResult {
                valid: true,
                resolved_sql: Some(compiled),
                error: None,
            },
            Err(err) => MeasureValidationResult {
                valid: false,
                resolved_sql: None,
                error: Some(err.to_string()),
            },
        }
    }

    pub fn create_measure(&mut self, input: SaveMeasureInput) -> Result<Measure, CoreError> {
        let (measure, _) = self.validate_measure_candidate(&input, None, false)?;
        self.measure_order.push(measure.id.clone());
        self.measures.insert(measure.id.clone(), measure.clone());
        Ok(measure)
    }

    pub fn update_measure(
        &mut self,
        measure_id: &str,
        input: SaveMeasureInput,
    ) -> Result<Measure, CoreError> {
        let Some(existing) = self.measures.get(measure_id).cloned() else {
            return Err(CoreError::MeasureNotFound(measure_id.to_string()));
        };
        let (measure, _) = self.validate_measure_candidate(&input, Some(measure_id), false)?;
        self.measures
            .insert(measure_id.to_string(), measure.clone());

        // Keep same-table `{{Old Name}}` references synchronized when renaming a Measure on the same home table.
        if existing.dataset_id == measure.dataset_id
            && !existing.name.eq_ignore_ascii_case(&measure.name)
        {
            for other in self.measures.values_mut() {
                if other.id != measure_id && other.dataset_id == measure.dataset_id {
                    other.expression = measures::rewrite_measure_reference_name(
                        &other.expression,
                        &existing.name,
                        &measure.name,
                    );
                }
            }
        }
        Ok(measure)
    }

    pub fn delete_measure(&mut self, measure_id: &str) -> Result<(), CoreError> {
        if self.measures.remove(measure_id).is_none() {
            return Err(CoreError::MeasureNotFound(measure_id.to_string()));
        }
        self.measure_order.retain(|id| id != measure_id);
        Ok(())
    }

    pub fn schema_drift_warnings(&self) -> Vec<SchemaDriftWarning> {
        let ds_map = self.dataset_summary_map();
        let all_measures = self.list_measures();
        let (measure_warnings, broken_measure_ids) =
            measures::compute_measure_drift_warnings(&self.conn, &all_measures, &self.datasets);

        let mut warnings = data_model::compute_schema_drift_warnings(&self.relationships, &ds_map);
        warnings.extend(
            calculated_columns::compute_calculated_column_drift_warnings(
                &self.list_calculated_columns(),
                &ds_map,
            ),
        );
        warnings.extend(derived_tables::compute_derived_table_drift_warnings(
            &self.list_derived_tables(),
        ));
        warnings.extend(measure_warnings);
        warnings.extend(reporting::compute_visual_schema_drift_warnings(
            &self.reports,
            &ds_map,
            &all_measures,
            &broken_measure_ids,
        ));
        warnings.extend(reporting::compute_slicer_schema_drift_warnings(
            &self.reports,
            &ds_map,
        ));
        warnings.extend(reporting::compute_page_drill_through_schema_drift_warnings(
            &self.reports,
            &ds_map,
        ));
        warnings
    }

    // --- Reports, Pages & Visuals ---

    fn find_report(&self, report_id: &str) -> Result<&Report, CoreError> {
        self.reports
            .iter()
            .find(|r| r.id == report_id)
            .ok_or_else(|| CoreError::ReportNotFound(report_id.to_string()))
    }

    fn find_report_mut(&mut self, report_id: &str) -> Result<&mut Report, CoreError> {
        self.reports
            .iter_mut()
            .find(|r| r.id == report_id)
            .ok_or_else(|| CoreError::ReportNotFound(report_id.to_string()))
    }

    fn find_page(&self, report_id: &str, page_id: &str) -> Result<&Page, CoreError> {
        self.reports
            .iter()
            .find(|r| r.id == report_id)
            .ok_or_else(|| CoreError::ReportNotFound(report_id.to_string()))?
            .pages
            .iter()
            .find(|p| p.id == page_id)
            .ok_or_else(|| CoreError::PageNotFound(page_id.to_string()))
    }

    fn find_page_mut(&mut self, report_id: &str, page_id: &str) -> Result<&mut Page, CoreError> {
        self.find_report_mut(report_id)?
            .pages
            .iter_mut()
            .find(|p| p.id == page_id)
            .ok_or_else(|| CoreError::PageNotFound(page_id.to_string()))
    }

    fn push_report_undo_snapshot(&mut self) {
        self.report_undo_stack.push_back(self.reports.clone());
        while self.report_undo_stack.len() > MAX_REPORT_UNDO_HISTORY {
            self.report_undo_stack.pop_front();
        }
        self.report_redo_stack.clear();
    }

    pub fn report_history_state(&self) -> ReportHistoryState {
        ReportHistoryState {
            can_undo: !self.report_undo_stack.is_empty(),
            can_redo: !self.report_redo_stack.is_empty(),
            undo_depth: self.report_undo_stack.len(),
            redo_depth: self.report_redo_stack.len(),
        }
    }

    pub fn undo_report_change(&mut self) -> Result<ReportHistoryStep, CoreError> {
        if let Some(previous) = self.report_undo_stack.pop_back() {
            let current = std::mem::replace(&mut self.reports, previous);
            self.report_redo_stack.push(current);
        }
        Ok(ReportHistoryStep {
            reports: self.reports.clone(),
            history: self.report_history_state(),
        })
    }

    pub fn redo_report_change(&mut self) -> Result<ReportHistoryStep, CoreError> {
        if let Some(next) = self.report_redo_stack.pop() {
            let current = std::mem::replace(&mut self.reports, next);
            self.report_undo_stack.push_back(current);
            while self.report_undo_stack.len() > MAX_REPORT_UNDO_HISTORY {
                self.report_undo_stack.pop_front();
            }
        }
        Ok(ReportHistoryStep {
            reports: self.reports.clone(),
            history: self.report_history_state(),
        })
    }

    pub fn list_reports(&self) -> Vec<Report> {
        self.reports.clone()
    }

    pub fn create_report(&mut self, name: String) -> Result<Report, CoreError> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err(CoreError::InvalidReport(
                "Report name cannot be empty".into(),
            ));
        }
        self.push_report_undo_snapshot();
        let report = Report {
            id: uuid::Uuid::new_v4().to_string(),
            name: clean,
            pages: vec![Page {
                id: uuid::Uuid::new_v4().to_string(),
                name: "Page 1".to_string(),
                visuals: vec![],
                slicers: vec![],
                drill_through_fields: vec![],
                drill_through_keep_filters: true,
            }],
        };
        self.reports.push(report.clone());
        Ok(report)
    }

    pub fn rename_report(&mut self, report_id: &str, name: String) -> Result<Report, CoreError> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err(CoreError::InvalidReport(
                "Report name cannot be empty".into(),
            ));
        }
        let current = self.find_report(report_id)?;
        if current.name == clean {
            return Ok(current.clone());
        }
        self.push_report_undo_snapshot();
        let report = self.find_report_mut(report_id)?;
        report.name = clean;
        Ok(report.clone())
    }

    pub fn delete_report(&mut self, report_id: &str) -> Result<(), CoreError> {
        if !self.reports.iter().any(|r| r.id == report_id) {
            return Err(CoreError::ReportNotFound(report_id.to_string()));
        }
        self.push_report_undo_snapshot();
        self.reports.retain(|r| r.id != report_id);
        Ok(())
    }

    pub fn create_page(&mut self, report_id: &str, name: String) -> Result<Page, CoreError> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err(CoreError::InvalidPage("Page name cannot be empty".into()));
        }
        self.find_report(report_id)?;
        self.push_report_undo_snapshot();
        let report = self.find_report_mut(report_id)?;
        let page = Page {
            id: uuid::Uuid::new_v4().to_string(),
            name: clean,
            visuals: vec![],
            slicers: vec![],
            drill_through_fields: vec![],
            drill_through_keep_filters: true,
        };
        report.pages.push(page.clone());
        Ok(page)
    }

    pub fn rename_page(
        &mut self,
        report_id: &str,
        page_id: &str,
        name: String,
    ) -> Result<Page, CoreError> {
        let clean = name.trim().to_string();
        if clean.is_empty() {
            return Err(CoreError::InvalidPage("Page name cannot be empty".into()));
        }
        let current = self.find_page(report_id, page_id)?;
        if current.name == clean {
            return Ok(current.clone());
        }
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        page.name = clean;
        Ok(page.clone())
    }

    pub fn reorder_pages(
        &mut self,
        report_id: &str,
        page_ids: Vec<String>,
    ) -> Result<Report, CoreError> {
        let report = self.find_report(report_id)?;
        let current_ids: Vec<String> = report.pages.iter().map(|p| p.id.clone()).collect();
        let next_order = compute_reordered_ids(&current_ids, &page_ids);
        if next_order == current_ids {
            return Ok(report.clone());
        }

        self.push_report_undo_snapshot();
        let report = self.find_report_mut(report_id)?;
        reorder_vec_by_ids(&mut report.pages, next_order, |p| p.id.as_str());
        Ok(report.clone())
    }

    pub fn delete_page(&mut self, report_id: &str, page_id: &str) -> Result<(), CoreError> {
        let report = self.find_report(report_id)?;
        if report.pages.len() <= 1 {
            return Err(CoreError::InvalidPage(
                "a Report must contain at least one Page".into(),
            ));
        }
        if !report.pages.iter().any(|p| p.id == page_id) {
            return Err(CoreError::PageNotFound(page_id.to_string()));
        }
        self.push_report_undo_snapshot();
        let report = self.find_report_mut(report_id)?;
        report.pages.retain(|p| p.id != page_id);
        Ok(())
    }

    pub fn update_page_drill_through(
        &mut self,
        report_id: &str,
        page_id: &str,
        drill_through_fields: Vec<FieldRef>,
        drill_through_keep_filters: bool,
    ) -> Result<ReportHistoryStep, CoreError> {
        let current = self.find_page(report_id, page_id)?;
        let mut normalized: Vec<FieldRef> = Vec::with_capacity(drill_through_fields.len());
        for raw in drill_through_fields {
            let dataset_id = raw.dataset_id.trim().to_string();
            let column = raw.column.trim().to_string();
            if dataset_id.is_empty() || column.is_empty() {
                return Err(CoreError::InvalidPage(
                    "Drill-Through field must reference a Dataset and column".into(),
                ));
            }
            let canonical_column = self
                .datasets
                .get(&dataset_id)
                .and_then(|stored| {
                    stored
                        .summary
                        .columns
                        .iter()
                        .find(|c| c.name.eq_ignore_ascii_case(&column))
                        .map(|c| c.name.clone())
                })
                .unwrap_or(column);
            let candidate = FieldRef::new(dataset_id, canonical_column);
            if !normalized
                .iter()
                .any(|existing| existing.matches(&candidate))
            {
                normalized.push(candidate);
            }
        }

        if current.drill_through_fields == normalized
            && current.drill_through_keep_filters == drill_through_keep_filters
        {
            return Ok(ReportHistoryStep {
                reports: self.reports.clone(),
                history: self.report_history_state(),
            });
        }

        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        page.drill_through_fields = normalized;
        page.drill_through_keep_filters = drill_through_keep_filters;
        Ok(ReportHistoryStep {
            reports: self.reports.clone(),
            history: self.report_history_state(),
        })
    }

    pub fn save_visual(
        &mut self,
        report_id: &str,
        page_id: &str,
        input: VisualInput,
    ) -> Result<Visual, CoreError> {
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(CoreError::InvalidVisual(
                "Visual title cannot be empty".into(),
            ));
        }

        let layout = input.layout.normalized();
        let validated_filters = match input.filters {
            Some(filters) => Some(reporting::validate_and_normalize_visual_filters(filters)?),
            None => None,
        };

        if let Some(ref existing_id) = input.id {
            let page = self.find_page(report_id, page_id)?;
            let existing = page
                .visuals
                .iter()
                .find(|v| v.id == *existing_id)
                .ok_or_else(|| CoreError::VisualNotFound(existing_id.clone()))?;
            let filters_same = match &validated_filters {
                Some(f) => existing.filters == *f,
                None => true,
            };
            if existing.title == title
                && existing.layout == layout
                && existing.config == input.config
                && filters_same
            {
                return Ok(existing.clone());
            }

            self.push_report_undo_snapshot();
            let page = self.find_page_mut(report_id, page_id)?;
            let slot = page
                .visuals
                .iter_mut()
                .find(|v| v.id == *existing_id)
                .ok_or_else(|| CoreError::VisualNotFound(existing_id.clone()))?;
            slot.title = title;
            slot.layout = layout;
            slot.config = input.config;
            if let Some(filters) = validated_filters {
                slot.filters = filters;
            }
            return Ok(slot.clone());
        }

        self.find_page(report_id, page_id)?;
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        let visual = Visual {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            layout,
            config: input.config,
            filters: validated_filters.unwrap_or_default(),
        };
        page.visuals.push(visual.clone());
        Ok(visual)
    }

    pub fn duplicate_visual(
        &mut self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
    ) -> Result<Visual, CoreError> {
        let (insert_idx, mut cloned) = {
            let page = self.find_page(report_id, page_id)?;
            let idx = page
                .visuals
                .iter()
                .position(|v| v.id == visual_id)
                .ok_or_else(|| CoreError::VisualNotFound(visual_id.to_string()))?;
            (idx + 1, page.visuals[idx].clone())
        };

        cloned.id = uuid::Uuid::new_v4().to_string();
        cloned.title = format!("{} (Copy)", cloned.title);
        for filter in &mut cloned.filters {
            filter.id = uuid::Uuid::new_v4().to_string();
        }

        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        page.visuals.insert(insert_idx, cloned.clone());
        Ok(cloned)
    }

    pub fn delete_visual(
        &mut self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
    ) -> Result<(), CoreError> {
        let page = self.find_page(report_id, page_id)?;
        if !page.visuals.iter().any(|v| v.id == visual_id) {
            return Err(CoreError::VisualNotFound(visual_id.to_string()));
        }
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        page.visuals.retain(|v| v.id != visual_id);
        Ok(())
    }

    pub fn reorder_visuals(
        &mut self,
        report_id: &str,
        page_id: &str,
        visual_ids: Vec<String>,
    ) -> Result<Page, CoreError> {
        let page = self.find_page(report_id, page_id)?;
        let current_ids: Vec<String> = page.visuals.iter().map(|v| v.id.clone()).collect();
        let next_order = compute_reordered_ids(&current_ids, &visual_ids);
        if next_order == current_ids {
            return Ok(page.clone());
        }

        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        reorder_vec_by_ids(&mut page.visuals, next_order, |v| v.id.as_str());
        Ok(page.clone())
    }

    pub fn save_slicer(
        &mut self,
        report_id: &str,
        page_id: &str,
        input: SlicerInput,
    ) -> Result<PageSlicer, CoreError> {
        // Allow clearing selection or renaming on an existing drifted Slicer without requiring its dropped column.
        if let Some(ref existing_id) = input.id {
            let existing = self
                .find_page(report_id, page_id)?
                .slicers
                .iter()
                .find(|s| s.id == *existing_id)
                .cloned();
            if let Some(prev) = existing {
                let is_clear_or_rename_only = prev.field.matches(&input.field)
                    && prev.mode == input.mode
                    && (input.selection.is_none() || prev.selection == input.selection);
                if is_clear_or_rename_only {
                    let trimmed_title = input.title.trim().to_string();
                    if trimmed_title.is_empty() {
                        return Err(CoreError::InvalidSlicer(
                            "Slicer title cannot be empty".into(),
                        ));
                    }
                    if prev.title == trimmed_title && prev.selection == input.selection {
                        return Ok(prev);
                    }
                    self.push_report_undo_snapshot();
                    let page = self.find_page_mut(report_id, page_id)?;
                    let slot = page
                        .slicers
                        .iter_mut()
                        .find(|s| s.id == *existing_id)
                        .ok_or_else(|| CoreError::SlicerNotFound(existing_id.clone()))?;
                    slot.title = trimmed_title;
                    slot.selection = input.selection;
                    return Ok(slot.clone());
                }
            }
        }

        let ds_map = self.dataset_summary_map();
        let (title, selection) = reporting::validate_slicer_input(&input, &ds_map)?;

        if let Some(ref existing_id) = input.id {
            let page = self.find_page(report_id, page_id)?;
            let prev = page
                .slicers
                .iter()
                .find(|s| s.id == *existing_id)
                .ok_or_else(|| CoreError::SlicerNotFound(existing_id.clone()))?;
            if prev.title == title
                && prev.field == input.field
                && prev.mode == input.mode
                && prev.selection == selection
            {
                return Ok(prev.clone());
            }

            self.push_report_undo_snapshot();
            let page = self.find_page_mut(report_id, page_id)?;
            let slot = page
                .slicers
                .iter_mut()
                .find(|s| s.id == *existing_id)
                .ok_or_else(|| CoreError::SlicerNotFound(existing_id.clone()))?;
            slot.title = title;
            slot.field = input.field;
            slot.mode = input.mode;
            slot.selection = selection;
            return Ok(slot.clone());
        }

        self.find_page(report_id, page_id)?;
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        let slicer = PageSlicer {
            id: uuid::Uuid::new_v4().to_string(),
            title,
            field: input.field,
            mode: input.mode,
            selection,
        };
        page.slicers.push(slicer.clone());
        Ok(slicer)
    }

    pub fn delete_slicer(
        &mut self,
        report_id: &str,
        page_id: &str,
        slicer_id: &str,
    ) -> Result<(), CoreError> {
        let page = self.find_page(report_id, page_id)?;
        if !page.slicers.iter().any(|s| s.id == slicer_id) {
            return Err(CoreError::SlicerNotFound(slicer_id.to_string()));
        }
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        page.slicers.retain(|s| s.id != slicer_id);
        Ok(())
    }

    pub fn clear_page_slicers(
        &mut self,
        report_id: &str,
        page_id: &str,
    ) -> Result<Page, CoreError> {
        let has_any = self
            .find_page(report_id, page_id)?
            .slicers
            .iter()
            .any(|s| s.selection.is_some());
        if !has_any {
            return Ok(self.find_page(report_id, page_id)?.clone());
        }
        self.push_report_undo_snapshot();
        let page = self.find_page_mut(report_id, page_id)?;
        for slicer in &mut page.slicers {
            slicer.selection = None;
        }
        Ok(page.clone())
    }

    fn dataset_table_refs(&self) -> HashMap<String, join_planner::DatasetTableRef<'_>> {
        self.datasets
            .iter()
            .map(|(id, stored)| {
                (
                    id.clone(),
                    join_planner::DatasetTableRef {
                        summary: &stored.summary,
                        duckdb_table_name: &stored.duckdb_table_name,
                    },
                )
            })
            .collect()
    }

    pub fn query_slicer_options(
        &self,
        report_id: &str,
        page_id: &str,
        slicer_id: &str,
        search: Option<&str>,
        limit: Option<usize>,
    ) -> Result<SlicerOptions, CoreError> {
        self.query_slicer_options_with_drill_through(
            report_id,
            page_id,
            slicer_id,
            search,
            limit,
            &[],
        )
    }

    pub fn query_slicer_options_with_drill_through(
        &self,
        report_id: &str,
        page_id: &str,
        slicer_id: &str,
        search: Option<&str>,
        limit: Option<usize>,
        drill_through_filters: &[DrillThroughFilter],
    ) -> Result<SlicerOptions, CoreError> {
        let page = self.find_page(report_id, page_id)?;
        let slicer = page
            .slicers
            .iter()
            .find(|s| s.id == slicer_id)
            .ok_or_else(|| CoreError::SlicerNotFound(slicer_id.to_string()))?;

        let dataset_refs = self.dataset_table_refs();
        reporting::execute_slicer_options_query(
            &self.conn,
            slicer,
            &page.slicers,
            drill_through_filters,
            &self.fiscal_calendar,
            &dataset_refs,
            &self.relationships,
            search,
            limit,
        )
    }

    pub fn query_field_options(
        &self,
        field: &FieldRef,
        mode: SlicerMode,
        search: Option<&str>,
        limit: Option<usize>,
    ) -> Result<SlicerOptions, CoreError> {
        let dataset_refs = self.dataset_table_refs();
        reporting::execute_field_options_query(
            &self.conn,
            &dataset_refs,
            &self.relationships,
            &reporting::FieldOptionsQuery {
                field,
                mode,
                filter_specs: &[],
                current_slicer_id: None,
                search,
                limit,
            },
        )
    }

    pub fn query_visual(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        offset: usize,
    ) -> Result<VisualData, CoreError> {
        self.query_visual_with_drill_through(report_id, page_id, visual_id, filters, &[], offset)
    }

    pub fn query_visual_with_drill_through(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        drill_through_filters: &[DrillThroughFilter],
        offset: usize,
    ) -> Result<VisualData, CoreError> {
        let page = self.find_page(report_id, page_id)?;
        let visual = page
            .visuals
            .iter()
            .find(|v| v.id == visual_id)
            .ok_or_else(|| CoreError::VisualNotFound(visual_id.to_string()))?;

        let dataset_refs = self.dataset_table_refs();
        let all_measures = self.list_measures();
        reporting::execute_visual_query_with_drill_through(
            &self.conn,
            visual,
            &dataset_refs,
            &self.relationships,
            &all_measures,
            &page.slicers,
            filters,
            drill_through_filters,
            &self.fiscal_calendar,
            offset,
        )
    }

    fn build_visual_export_table(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        drill_through_filters: &[DrillThroughFilter],
    ) -> Result<export::ExportTable, CoreError> {
        let page = self.find_page(report_id, page_id)?;
        let visual = page
            .visuals
            .iter()
            .find(|v| v.id == visual_id)
            .ok_or_else(|| CoreError::VisualNotFound(visual_id.to_string()))?;

        let dataset_refs = self.dataset_table_refs();
        let all_measures = self.list_measures();
        export::build_visual_export_table(
            &self.conn,
            visual,
            &dataset_refs,
            &self.relationships,
            &all_measures,
            &page.slicers,
            filters,
            drill_through_filters,
            &self.fiscal_calendar,
        )
    }

    pub fn export_visual_csv(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        self.export_visual_csv_with_drill_through(report_id, page_id, visual_id, filters, &[], path)
    }

    pub fn export_visual_csv_with_drill_through(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        drill_through_filters: &[DrillThroughFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        let table = self.build_visual_export_table(
            report_id,
            page_id,
            visual_id,
            filters,
            drill_through_filters,
        )?;
        export::write_table_to_csv(&table, path)
    }

    pub fn export_visual_xlsx(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        self.export_visual_xlsx_with_drill_through(
            report_id,
            page_id,
            visual_id,
            filters,
            &[],
            path,
        )
    }

    pub fn export_visual_xlsx_with_drill_through(
        &self,
        report_id: &str,
        page_id: &str,
        visual_id: &str,
        filters: &[CrossFilter],
        drill_through_filters: &[DrillThroughFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        let table = self.build_visual_export_table(
            report_id,
            page_id,
            visual_id,
            filters,
            drill_through_filters,
        )?;
        export::write_tables_to_xlsx(&[table], path)
    }

    pub fn export_page_xlsx(
        &self,
        report_id: &str,
        page_id: &str,
        filters: &[CrossFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        self.export_page_xlsx_with_drill_through(report_id, page_id, filters, &[], path)
    }

    pub fn export_page_xlsx_with_drill_through(
        &self,
        report_id: &str,
        page_id: &str,
        filters: &[CrossFilter],
        drill_through_filters: &[DrillThroughFilter],
        path: &Path,
    ) -> Result<ExportResult, CoreError> {
        let page = self.find_page(report_id, page_id)?;
        let dataset_refs = self.dataset_table_refs();
        let all_measures = self.list_measures();
        export::export_page_to_xlsx(
            &self.conn,
            page,
            &dataset_refs,
            &self.relationships,
            &all_measures,
            filters,
            drill_through_filters,
            &self.fiscal_calendar,
            path,
        )
    }

    pub fn data_model_snapshot(&self) -> DataModelSnapshot {
        DataModelSnapshot {
            queries: self.list_queries(),
            derived_tables: self.list_derived_tables(),
            measures: self.list_measures(),
            calculated_columns: self.list_calculated_columns(),
            datasets: self.list_datasets(),
            relationships: self.list_relationships(),
            warnings: self.schema_drift_warnings(),
            query_limit_warning: data_model::query_limit_warning(self.queries.len()),
            fiscal_calendar: self.fiscal_calendar,
            model_layout: self.model_layout.clone(),
        }
    }

    // --- Org schema caching ---

    pub fn cached_sobjects(&self, org_connection_id: &str) -> Option<Vec<SObjectSummary>> {
        self.sobjects_cache.get(org_connection_id).cloned()
    }

    pub fn cache_sobjects(&mut self, org_connection_id: &str, sobjects: Vec<SObjectSummary>) {
        self.sobjects_cache
            .insert(org_connection_id.to_string(), sobjects);
    }

    pub fn cached_sobject_schema(
        &self,
        org_connection_id: &str,
        sobject: &str,
    ) -> Option<SObjectSchema> {
        self.schema_cache
            .get(&(org_connection_id.to_string(), sobject.to_ascii_lowercase()))
            .cloned()
    }

    pub fn cache_sobject_schema(&mut self, org_connection_id: &str, schema: SObjectSchema) {
        self.schema_cache.insert(
            (
                org_connection_id.to_string(),
                schema.name.to_ascii_lowercase(),
            ),
            schema,
        );
    }

    pub fn list_queryable_sobjects(
        &mut self,
        cli: &dyn CliRunner,
        org_connection_id: &str,
    ) -> Result<Vec<SObjectSummary>, CoreError> {
        if let Some(cached) = self.cached_sobjects(org_connection_id) {
            return Ok(cached);
        }
        let org = self.get_org_connection(org_connection_id)?;
        let sobjects = fetch_queryable_sobjects(&org, cli)?;
        self.cache_sobjects(org_connection_id, sobjects.clone());
        Ok(sobjects)
    }

    pub fn describe_sobject(
        &mut self,
        cli: &dyn CliRunner,
        org_connection_id: &str,
        sobject: &str,
    ) -> Result<SObjectSchema, CoreError> {
        if let Some(cached) = self.cached_sobject_schema(org_connection_id, sobject) {
            return Ok(cached);
        }
        let org = self.get_org_connection(org_connection_id)?;
        let schema = fetch_sobject_schema(&org, cli, sobject)?;
        self.cache_sobject_schema(org_connection_id, schema.clone());
        Ok(schema)
    }
}

fn client_for_org(
    org: &OrgConnection,
    cli: &dyn CliRunner,
) -> Result<salesforce::SalesforceClient, CoreError> {
    if org.auth_status == OrgAuthStatus::Unauthenticated {
        return Err(CoreError::OrgConnectionUnauthenticated {
            org_name: org.name.clone(),
            org_id: org.org_id.clone(),
        });
    }
    let auth = sf_cli::resolve_sf_auth(cli, &org.username, &org.instance_url, &org.api_version)?;
    Ok(salesforce::SalesforceClient::new(auth))
}

pub fn fetch_queryable_sobjects(
    org: &OrgConnection,
    cli: &dyn CliRunner,
) -> Result<Vec<SObjectSummary>, CoreError> {
    client_for_org(org, cli)?.list_queryable_sobjects()
}

pub fn fetch_sobject_schema(
    org: &OrgConnection,
    cli: &dyn CliRunner,
    sobject: &str,
) -> Result<SObjectSchema, CoreError> {
    let clean = sobject.trim();
    if clean.is_empty() || !clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(CoreError::InvalidSoql(format!(
            "invalid SObject name: {sobject}"
        )));
    }
    client_for_org(org, cli)?.describe_sobject_schema(clean)
}

/// Fetches a batch of Queries concurrently using a bounded worker pool without holding a DuckDB lock.
pub fn fetch_refresh_batch<F>(
    jobs: Vec<RefreshJob>,
    cli: &dyn CliRunner,
    concurrency: usize,
    cancel: &Arc<AtomicBool>,
    on_progress: F,
) -> Result<FetchedRefreshBatch, CoreError>
where
    F: Fn(QueryProgress) + Send + Sync,
{
    if jobs.is_empty() {
        return Ok(FetchedRefreshBatch {
            fetched: vec![],
            failures: vec![],
        });
    }

    let worker_count = concurrency
        .clamp(1, MAX_REFRESH_CONCURRENCY)
        .min(jobs.len());
    let queue: Mutex<VecDeque<(usize, RefreshJob)>> =
        Mutex::new(jobs.into_iter().enumerate().collect());
    let results: Mutex<Vec<(usize, Result<FetchedQueryData, RefreshFailure>)>> =
        Mutex::new(Vec::new());
    let progress_ref = &on_progress;

    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            let queue_ref = &queue;
            let results_ref = &results;
            scope.spawn(move || loop {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                let next_job = {
                    let mut guard = queue_ref.lock().expect("refresh queue poisoned");
                    guard.pop_front()
                };
                let Some((idx, job)) = next_job else {
                    break;
                };

                let qid = job.query.id.clone();
                let dname = job.query.name.clone();
                let req: QueryRequest = job.query.into();

                let res =
                    fetch_query_data(&job.org, cli, req, cancel, progress_ref).map_err(|err| {
                        RefreshFailure {
                            query_id: qid,
                            dataset_name: dname,
                            error: err.to_string(),
                        }
                    });

                results_ref
                    .lock()
                    .expect("refresh results poisoned")
                    .push((idx, res));
            });
        }
    });

    if cancel.load(Ordering::SeqCst) {
        return Err(CoreError::Cancelled);
    }

    let mut ordered = results.into_inner().expect("refresh results poisoned");
    ordered.sort_by_key(|(idx, _)| *idx);

    let mut fetched = Vec::new();
    let mut failures = Vec::new();
    for (_, outcome) in ordered {
        match outcome {
            Ok(data) => fetched.push(data),
            Err(fail) => failures.push(fail),
        }
    }

    Ok(FetchedRefreshBatch { fetched, failures })
}

/// Executes the network portion of a SOQL Query (validation, `sf` CLI auth resolution,
/// REST `/query` pagination, flattening, and SObject Describe) without holding a DuckDB lock.
pub fn fetch_query_data<F>(
    org: &OrgConnection,
    cli: &dyn CliRunner,
    request: QueryRequest,
    cancel: &Arc<AtomicBool>,
    on_progress: F,
) -> Result<FetchedQueryData, CoreError>
where
    F: FnMut(QueryProgress),
{
    let dataset_name = request.dataset_name.trim().to_string();
    if dataset_name.is_empty() {
        return Err(CoreError::InvalidSoql(
            "Dataset name cannot be empty".into(),
        ));
    }

    let parsed = soql::parse_and_validate_soql(&request.soql)?;
    let max_rows = request.max_rows.unwrap_or(DEFAULT_MAX_ROWS);

    if cancel.load(Ordering::SeqCst) {
        return Err(CoreError::Cancelled);
    }

    let client = client_for_org(org, cli)?;

    let records = client.execute_soql(
        &dataset_name,
        &parsed.normalized,
        max_rows,
        cancel,
        on_progress,
    )?;

    let dataset = soql::flatten_records(&records, &parsed.select_fields)?;
    let describes =
        client.resolve_column_describes(&parsed.primary_sobject, &dataset.columns, cancel)?;

    if cancel.load(Ordering::SeqCst) {
        return Err(CoreError::Cancelled);
    }

    Ok(FetchedQueryData {
        query_id: request.query_id,
        org_connection_id: org.id.clone(),
        dataset_name,
        soql: parsed.normalized,
        max_rows,
        dataset,
        describes,
    })
}

fn compute_reordered_ids(current_ids: &[String], requested_ids: &[String]) -> Vec<String> {
    let mut remaining: Vec<String> = current_ids.to_vec();
    let mut next_order: Vec<String> = Vec::with_capacity(current_ids.len());
    for id in requested_ids {
        if let Some(pos) = remaining.iter().position(|r| r == id) {
            next_order.push(remaining.remove(pos));
        }
    }
    next_order.extend(remaining);
    next_order
}

fn reorder_vec_by_ids<T, F>(items: &mut Vec<T>, ordered_ids: Vec<String>, get_id: F)
where
    F: Fn(&T) -> &str,
{
    let mut by_id: HashMap<String, T> = items
        .drain(..)
        .map(|item| (get_id(&item).to_string(), item))
        .collect();
    let mut reordered = Vec::with_capacity(by_id.len());
    for id in ordered_ids {
        if let Some(item) = by_id.remove(&id) {
            reordered.push(item);
        }
    }
    items.extend(reordered);
}
