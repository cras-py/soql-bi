use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use duckdb::Connection;
use serde::{Deserialize, Serialize};
use thiserror::Error;

pub mod duckdb_loader;
pub mod salesforce;
pub mod sf_cli;
pub mod soql;

pub use sf_cli::{discover_sf_orgs, CliRunner, DiscoveredSfOrg, SystemSfCliRunner};

pub const DEFAULT_MAX_ROWS: usize = 150_000;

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

    #[error("dataset not found: {0}")]
    DatasetNotFound(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub duckdb_version: String,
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryRequest {
    pub org_connection_id: String,
    pub dataset_name: String,
    pub soql: String,
    pub max_rows: Option<usize>,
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
    pub org_connection_id: String,
    pub dataset_name: String,
    pub soql: String,
    pub max_rows: usize,
    pub dataset: soql::FlattenedDataset,
    pub describes: HashMap<String, salesforce::DescribeField>,
}

#[derive(Debug, Clone)]
struct StoredDataset {
    summary: DatasetSummary,
    duckdb_table_name: String,
}

pub struct WorkbookSession {
    conn: Connection,
    org_connections: HashMap<String, OrgConnection>,
    datasets: HashMap<String, StoredDataset>,
    dataset_order: Vec<String>,
    sobjects_cache: HashMap<String, Vec<SObjectSummary>>,
    schema_cache: HashMap<(String, String), SObjectSchema>,
}

impl WorkbookSession {
    pub fn open_in_memory() -> Result<Self, CoreError> {
        let conn = Connection::open_in_memory()?;
        Ok(Self {
            conn,
            org_connections: HashMap::new(),
            datasets: HashMap::new(),
            dataset_order: Vec::new(),
            sobjects_cache: HashMap::new(),
            schema_cache: HashMap::new(),
        })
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
        };
        self.org_connections.insert(conn.id.clone(), conn.clone());
        conn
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

    pub fn store_fetched_dataset(
        &mut self,
        fetched: FetchedQueryData,
    ) -> Result<DatasetSummary, CoreError> {
        let existing_id = self
            .datasets
            .values()
            .find(|d| d.summary.name.eq_ignore_ascii_case(&fetched.dataset_name))
            .map(|d| d.summary.id.clone());

        let (dataset_id, duckdb_table_name) = match existing_id {
            Some(id) => {
                let tbl = self.datasets[&id].duckdb_table_name.clone();
                (id, tbl)
            }
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                let tbl = format!("ds_{}", id.replace('-', "_"));
                (id, tbl)
            }
        };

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
        };

        if !self.datasets.contains_key(&dataset_id) {
            self.dataset_order.push(dataset_id.clone());
        }
        self.datasets.insert(
            dataset_id,
            StoredDataset {
                summary: summary.clone(),
                duckdb_table_name: loaded.duckdb_table_name,
            },
        );

        Ok(summary)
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

pub fn fetch_queryable_sobjects(
    org: &OrgConnection,
    cli: &dyn CliRunner,
) -> Result<Vec<SObjectSummary>, CoreError> {
    let auth = sf_cli::resolve_sf_auth(cli, &org.username, &org.instance_url, &org.api_version)?;
    let client = salesforce::SalesforceClient::new(auth);
    client.list_queryable_sobjects()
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
    let auth = sf_cli::resolve_sf_auth(cli, &org.username, &org.instance_url, &org.api_version)?;
    let client = salesforce::SalesforceClient::new(auth);
    client.describe_sobject_schema(clean)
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

    let auth = sf_cli::resolve_sf_auth(cli, &org.username, &org.instance_url, &org.api_version)?;
    let client = salesforce::SalesforceClient::new(auth);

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
        org_connection_id: org.id.clone(),
        dataset_name,
        soql: parsed.normalized,
        max_rows,
        dataset,
        describes,
    })
}
