use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use duckdb::Connection;
use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::calculated_columns::CalculatedColumn;
use crate::data_model::{NodePosition, Relationship};
use crate::derived_tables::DerivedTableDefinition;
use crate::duckdb_loader::{create_empty_table, quote_ident};
use crate::measures::Measure;
use crate::reporting::{FiscalCalendar, Report};
use crate::sf_cli::{discover_sf_orgs, CliRunner, DiscoveredSfOrg};
use crate::{
    CoreError, DatasetSummary, OrgAuthStatus, OrgConnection, QueryDefinition, StoredDataset,
    WorkbookSession,
};

pub const WORKBOOK_FORMAT_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedOrgConnection {
    pub id: String,
    pub name: String,
    pub org_id: String,
    pub instance_url: String,
    pub username: String,
    pub api_version: String,
    pub is_sandbox: bool,
}

impl From<&OrgConnection> for SavedOrgConnection {
    fn from(conn: &OrgConnection) -> Self {
        Self {
            id: conn.id.clone(),
            name: conn.name.clone(),
            org_id: conn.org_id.clone(),
            instance_url: conn.instance_url.clone(),
            username: conn.username.clone(),
            api_version: conn.api_version.clone(),
            is_sandbox: conn.is_sandbox,
        }
    }
}

impl SavedOrgConnection {
    fn scrubbed_from(conn: &OrgConnection) -> Self {
        Self {
            id: conn.id.clone(),
            name: conn.name.clone(),
            org_id: String::new(),
            instance_url: String::new(),
            username: String::new(),
            api_version: conn.api_version.clone(),
            is_sandbox: conn.is_sandbox,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDatasetManifest {
    pub summary: DatasetSummary,
    pub parquet_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbookManifest {
    pub format_version: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_template: bool,
    #[serde(default)]
    pub org_connections: Vec<SavedOrgConnection>,
    #[serde(default)]
    pub queries: Vec<QueryDefinition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub derived_tables: Vec<DerivedTableDefinition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub measures: Vec<Measure>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub calculated_columns: Vec<CalculatedColumn>,
    #[serde(default)]
    pub datasets: Vec<SavedDatasetManifest>,
    #[serde(default)]
    pub relationships: Vec<Relationship>,
    #[serde(default)]
    pub reports: Vec<Report>,
    #[serde(default, skip_serializing_if = "FiscalCalendar::is_default")]
    pub fiscal_calendar: FiscalCalendar,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub model_layout: HashMap<String, NodePosition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbookFileStatus {
    pub path: Option<String>,
    pub name: String,
}

impl WorkbookFileStatus {
    pub fn from_path(path: Option<&Path>) -> Self {
        match path {
            Some(p) => {
                let name = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Workbook.soqlbi")
                    .to_string();
                Self {
                    path: Some(p.to_string_lossy().into_owned()),
                    name,
                }
            }
            None => Self {
                path: None,
                name: "Untitled Workbook".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbookOpenResult {
    pub status: WorkbookFileStatus,
    #[serde(default)]
    pub is_template: bool,
    #[serde(default)]
    pub template_name: Option<String>,
    pub matched_org_count: usize,
    pub unauthenticated_org_count: usize,
}

struct TempWorkDir {
    path: PathBuf,
}

impl TempWorkDir {
    fn new(prefix: &str) -> Result<Self, CoreError> {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path)
            .map_err(|err| CoreError::WorkbookIo(format!("create temp dir: {err}")))?;
        Ok(Self { path })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempWorkDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn escape_duckdb_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''")
}

fn sanitize_parquet_stem(id: &str) -> String {
    let mut out: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if out.is_empty() {
        out = uuid::Uuid::new_v4().to_string();
    }
    out
}

fn validate_archive_parquet_path(rel_path: &str) -> Result<(), CoreError> {
    if !rel_path.starts_with("data/") || !rel_path.ends_with(".parquet") {
        return Err(CoreError::InvalidWorkbook(format!(
            "invalid Parquet entry path `{rel_path}` in workbook.json"
        )));
    }
    let file_part = &rel_path["data/".len()..];
    if file_part.is_empty()
        || file_part.contains('/')
        || file_part.contains('\\')
        || file_part.contains("..")
    {
        return Err(CoreError::InvalidWorkbook(format!(
            "unsafe Parquet entry path `{rel_path}` in workbook.json"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArchiveMode {
    Workbook,
    Template,
}

pub(crate) fn save_workbook_to_path(
    session: &WorkbookSession,
    target_path: &Path,
) -> Result<WorkbookFileStatus, CoreError> {
    write_archive_to_path(session, target_path, ArchiveMode::Workbook)
}

pub(crate) fn export_template_to_path(
    session: &WorkbookSession,
    target_path: &Path,
) -> Result<WorkbookFileStatus, CoreError> {
    write_archive_to_path(session, target_path, ArchiveMode::Template)
}

fn write_archive_to_path(
    session: &WorkbookSession,
    target_path: &Path,
    mode: ArchiveMode,
) -> Result<WorkbookFileStatus, CoreError> {
    let is_template = mode == ArchiveMode::Template;

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                CoreError::WorkbookIo(format!(
                    "create parent directory {}: {err}",
                    parent.display()
                ))
            })?;
        }
    }

    // Preserve Query and Dataset ordering deterministically in the saved manifest.
    let ordered_datasets: Vec<&StoredDataset> = session
        .dataset_order
        .iter()
        .filter_map(|id| session.datasets.get(id))
        .collect();

    let (_work_dir, dataset_manifests, exported_files) = match mode {
        ArchiveMode::Template => {
            let manifests = ordered_datasets
                .into_iter()
                .map(|stored| {
                    let mut template_summary = stored.summary.clone();
                    if !template_summary.is_derived {
                        template_summary.columns.retain(|c| !c.is_calculated);
                    }
                    template_summary.row_count = 0;
                    SavedDatasetManifest {
                        summary: template_summary,
                        parquet_path: None,
                    }
                })
                .collect();
            (None, manifests, Vec::new())
        }
        ArchiveMode::Workbook => {
            let work_dir = TempWorkDir::new("soql-bi-save")?;
            let mut manifests = Vec::with_capacity(ordered_datasets.len());
            let mut files: Vec<(String, PathBuf)> = Vec::new();
            let mut used_stems: HashSet<String> = HashSet::new();

            for stored in ordered_datasets {
                let mut saved_summary = stored.summary.clone();
                if !saved_summary.is_derived {
                    saved_summary.columns.retain(|c| !c.is_calculated);
                }

                if saved_summary.columns.is_empty() {
                    manifests.push(SavedDatasetManifest {
                        summary: saved_summary,
                        parquet_path: None,
                    });
                    continue;
                }

                let base_stem = sanitize_parquet_stem(&stored.summary.id);
                let mut stem = base_stem.clone();
                let mut suffix = 2usize;
                while !used_stems.insert(stem.clone()) {
                    stem = format!("{base_stem}_{suffix}");
                    suffix += 1;
                }

                let file_name = format!("{stem}.parquet");
                let archive_rel_path = format!("data/{file_name}");
                let temp_parquet = work_dir.path().join(&file_name);

                let quoted_table = quote_ident(&stored.duckdb_table_name);
                let escaped_out = escape_duckdb_path(&temp_parquet);
                // Persist ONLY raw SOQL columns for raw Datasets so workbook.json remains the
                // single source of truth for Calculated Columns (ADR-0007).
                let copy_sql = if saved_summary.is_derived {
                    format!("COPY {quoted_table} TO '{escaped_out}' (FORMAT PARQUET)")
                } else {
                    let raw_select = saved_summary
                        .columns
                        .iter()
                        .map(|c| quote_ident(&c.name))
                        .collect::<Vec<_>>()
                        .join(", ");
                    format!(
                        "COPY (SELECT {raw_select} FROM {quoted_table}) TO '{escaped_out}' (FORMAT PARQUET)"
                    )
                };
                session
                    .conn
                    .execute_batch(&copy_sql)
                    .map_err(CoreError::Engine)?;

                manifests.push(SavedDatasetManifest {
                    summary: saved_summary,
                    parquet_path: Some(archive_rel_path.clone()),
                });
                files.push((archive_rel_path, temp_parquet));
            }
            (Some(work_dir), manifests, files)
        }
    };

    let mut saved_orgs: Vec<SavedOrgConnection> = session
        .org_connections
        .values()
        .map(|conn| {
            if is_template {
                SavedOrgConnection::scrubbed_from(conn)
            } else {
                SavedOrgConnection::from(conn)
            }
        })
        .collect();
    saved_orgs.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.id.cmp(&b.id)));

    let saved_derived_tables: Vec<DerivedTableDefinition> = session
        .list_derived_tables()
        .into_iter()
        .map(|mut dt| {
            if is_template {
                dt.last_error = None;
            }
            dt
        })
        .collect();

    let saved_calculated_columns: Vec<CalculatedColumn> = session
        .list_calculated_columns()
        .into_iter()
        .map(|mut cc| {
            if is_template {
                cc.last_error = None;
            }
            cc
        })
        .collect();

    let manifest = WorkbookManifest {
        format_version: WORKBOOK_FORMAT_VERSION,
        is_template,
        org_connections: saved_orgs,
        queries: session.list_queries(),
        derived_tables: saved_derived_tables,
        measures: session.list_measures(),
        calculated_columns: saved_calculated_columns,
        datasets: dataset_manifests,
        relationships: session.relationships.clone(),
        reports: session.reports.clone(),
        fiscal_calendar: session.fiscal_calendar,
        model_layout: session.model_layout.clone(),
    };

    let manifest_json = serde_json::to_vec_pretty(&manifest)
        .map_err(|err| CoreError::WorkbookIo(format!("serialize workbook.json: {err}")))?;

    // Write ZIP to a temp sibling path first, then atomically replace target_path.
    let tmp_zip_path = target_path.with_extension(format!("soqlbi.tmp-{}", uuid::Uuid::new_v4()));
    let write_result = (|| -> Result<(), CoreError> {
        let file = File::create(&tmp_zip_path)
            .map_err(|err| CoreError::WorkbookIo(format!("create archive: {err}")))?;
        let mut zip = ZipWriter::new(file);

        let json_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("workbook.json", json_opts)
            .map_err(|err| CoreError::WorkbookIo(format!("write workbook.json header: {err}")))?;
        zip.write_all(&manifest_json)
            .map_err(|err| CoreError::WorkbookIo(format!("write workbook.json body: {err}")))?;

        let parquet_opts =
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (rel_path, parquet_file_path) in &exported_files {
            zip.start_file(rel_path, parquet_opts).map_err(|err| {
                CoreError::WorkbookIo(format!("write {rel_path} zip header: {err}"))
            })?;
            let bytes = fs::read(parquet_file_path).map_err(|err| {
                CoreError::WorkbookIo(format!("read exported parquet {rel_path}: {err}"))
            })?;
            zip.write_all(&bytes).map_err(|err| {
                CoreError::WorkbookIo(format!("write {rel_path} zip body: {err}"))
            })?;
        }

        let file = zip
            .finish()
            .map_err(|err| CoreError::WorkbookIo(format!("finalize archive: {err}")))?;
        file.sync_all()
            .map_err(|err| CoreError::WorkbookIo(format!("sync archive: {err}")))?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp_zip_path);
        return Err(err);
    }

    // Atomically move the finished archive into place without deleting an existing target first.
    if let Err(rename_err) = fs::rename(&tmp_zip_path, target_path) {
        let _ = fs::remove_file(&tmp_zip_path);
        return Err(CoreError::WorkbookIo(format!(
            "save workbook to {}: {rename_err}",
            target_path.display()
        )));
    }

    Ok(WorkbookFileStatus::from_path(Some(target_path)))
}

pub(crate) fn open_workbook_from_path(
    path: &Path,
    cli: &dyn CliRunner,
) -> Result<(WorkbookSession, WorkbookOpenResult), CoreError> {
    let file = File::open(path)
        .map_err(|err| CoreError::WorkbookIo(format!("open workbook {}: {err}", path.display())))?;
    let mut archive = ZipArchive::new(file)
        .map_err(|err| CoreError::InvalidWorkbook(format!("invalid .soqlbi ZIP archive: {err}")))?;

    let manifest: WorkbookManifest = {
        let mut manifest_entry = archive.by_name("workbook.json").map_err(|_| {
            CoreError::InvalidWorkbook("archive is missing required `workbook.json`".into())
        })?;
        let mut raw = String::new();
        manifest_entry
            .read_to_string(&mut raw)
            .map_err(|err| CoreError::InvalidWorkbook(format!("read workbook.json: {err}")))?;
        serde_json::from_str(&raw)
            .map_err(|err| CoreError::InvalidWorkbook(format!("parse workbook.json: {err}")))?
    };

    if manifest.format_version == 0 || manifest.format_version > WORKBOOK_FORMAT_VERSION {
        return Err(CoreError::InvalidWorkbook(format!(
            "unsupported Workbook format version {} (supported up to {})",
            manifest.format_version, WORKBOOK_FORMAT_VERSION
        )));
    }

    let work_dir = TempWorkDir::new("soql-bi-open")?;
    let mut session = WorkbookSession::open_in_memory()?;

    for ds_manifest in manifest.datasets {
        let prefix = if ds_manifest.summary.is_derived {
            "dt"
        } else {
            "ds"
        };
        let table_name = format!("{prefix}_{}", ds_manifest.summary.id.replace('-', "_"));
        match ds_manifest.parquet_path {
            Some(rel_path) => {
                validate_archive_parquet_path(&rel_path)?;
                if !ds_manifest.summary.columns.is_empty() {
                    let mut entry = archive.by_name(&rel_path).map_err(|_| {
                        CoreError::InvalidWorkbook(format!(
                            "Dataset `{}` references missing Parquet entry `{rel_path}`",
                            ds_manifest.summary.name
                        ))
                    })?;
                    let temp_parquet = work_dir.path().join(format!(
                        "{}.parquet",
                        sanitize_parquet_stem(&ds_manifest.summary.id)
                    ));
                    let mut out_file = File::create(&temp_parquet).map_err(|err| {
                        CoreError::WorkbookIo(format!("extract {rel_path}: {err}"))
                    })?;
                    std::io::copy(&mut entry, &mut out_file)
                        .map_err(|err| CoreError::WorkbookIo(format!("copy {rel_path}: {err}")))?;
                    drop(out_file);

                    hydrate_parquet_table(&session.conn, &table_name, &temp_parquet)?;
                }
            }
            None => {
                if !ds_manifest.summary.columns.is_empty() {
                    if ds_manifest.summary.row_count > 0 {
                        return Err(CoreError::InvalidWorkbook(format!(
                            "Dataset `{}` declares {} rows but has no Parquet entry",
                            ds_manifest.summary.name, ds_manifest.summary.row_count
                        )));
                    }
                    create_empty_table(&session.conn, &table_name, &ds_manifest.summary.columns)?;
                }
            }
        }

        if !session.datasets.contains_key(&ds_manifest.summary.id) {
            session.dataset_order.push(ds_manifest.summary.id.clone());
        }
        session.datasets.insert(
            ds_manifest.summary.id.clone(),
            StoredDataset {
                summary: ds_manifest.summary,
                duckdb_table_name: table_name,
            },
        );
    }

    // Match Org Connections by Salesforce `orgId` against locally connected `sf` CLI orgs.
    // Templates skip auto-matching completely (all Org Connection stubs start Unauthenticated
    // without spawning `sf org list`). Failure to run `sf` CLI offline never prevents opening.
    let should_match_orgs = !manifest.is_template
        && manifest
            .org_connections
            .iter()
            .any(|c| !c.org_id.trim().is_empty());
    let local_orgs: Vec<DiscoveredSfOrg> = if should_match_orgs {
        discover_sf_orgs(cli).unwrap_or_default()
    } else {
        Vec::new()
    };
    let match_outcome = match_org_connections(manifest.org_connections, &local_orgs);

    for conn in match_outcome.connections {
        session.org_connections.insert(conn.id.clone(), conn);
    }
    for query in manifest.queries {
        if !session.queries.contains_key(&query.id) {
            session.query_order.push(query.id.clone());
        }
        session.queries.insert(query.id.clone(), query);
    }
    for dt in manifest.derived_tables {
        if !session.derived_tables.contains_key(&dt.id) {
            session.derived_table_order.push(dt.id.clone());
        }
        session.derived_tables.insert(dt.id.clone(), dt);
    }
    for measure in manifest.measures {
        if !session.measures.contains_key(&measure.id) {
            session.measure_order.push(measure.id.clone());
        }
        session.measures.insert(measure.id.clone(), measure);
    }
    for cc in manifest.calculated_columns {
        if !session.calculated_columns.contains_key(&cc.id) {
            session.calculated_column_order.push(cc.id.clone());
        }
        session.calculated_columns.insert(cc.id.clone(), cc);
    }
    session.relationships = manifest.relationships;
    session.reports = manifest.reports;
    session.fiscal_calendar = manifest.fiscal_calendar.validated()?;
    session.model_layout = manifest
        .model_layout
        .into_iter()
        .filter(|(dataset_id, pos)| {
            session.datasets.contains_key(dataset_id) && pos.x.is_finite() && pos.y.is_finite()
        })
        .collect();

    // Deterministically re-materialize Calculated Columns onto raw Datasets from raw Parquet /
    // empty Template tables, then refresh dependent Derived Tables on non-Template Workbooks
    // (raw SOQL columns -> Calculated Columns -> dependent Derived Tables, ADR-0007).
    session.re_materialize_all_calculated_columns();
    if !manifest.is_template && !session.calculated_columns.is_empty() {
        session.re_materialize_derived_tables(None);
    }

    let (status, template_name) = if manifest.is_template {
        session.current_workbook_path = None;
        let opened_name = WorkbookFileStatus::from_path(Some(path)).name;
        (WorkbookFileStatus::from_path(None), Some(opened_name))
    } else {
        session.current_workbook_path = Some(path.to_path_buf());
        (WorkbookFileStatus::from_path(Some(path)), None)
    };

    let result = WorkbookOpenResult {
        status,
        is_template: manifest.is_template,
        template_name,
        matched_org_count: match_outcome.matched_count,
        unauthenticated_org_count: match_outcome.unauthenticated_count,
    };
    Ok((session, result))
}

fn hydrate_parquet_table(
    conn: &Connection,
    duckdb_table_name: &str,
    parquet_path: &Path,
) -> Result<(), CoreError> {
    let quoted_table = quote_ident(duckdb_table_name);
    let escaped = escape_duckdb_path(parquet_path);
    conn.execute_batch(&format!(
        "DROP TABLE IF EXISTS {quoted_table}; \
         CREATE TABLE {quoted_table} AS SELECT * FROM read_parquet('{escaped}');"
    ))
    .map_err(CoreError::Engine)
}

struct OrgMatchOutcome {
    connections: Vec<OrgConnection>,
    matched_count: usize,
    unauthenticated_count: usize,
}

fn is_local_org_connected(org: &DiscoveredSfOrg) -> bool {
    org.connected_status
        .as_deref()
        .map(|s| s.eq_ignore_ascii_case("connected"))
        .unwrap_or(true)
}

fn match_org_connections(
    saved: Vec<SavedOrgConnection>,
    local_orgs: &[DiscoveredSfOrg],
) -> OrgMatchOutcome {
    let mut by_org_id: HashMap<&str, Vec<&DiscoveredSfOrg>> = HashMap::new();
    for org in local_orgs {
        if is_local_org_connected(org) {
            by_org_id.entry(org.org_id.as_str()).or_default().push(org);
        }
    }

    let mut matched_count = 0usize;
    let mut unauthenticated_count = 0usize;
    let mut connections = Vec::with_capacity(saved.len());

    for conn in saved {
        let matched = if conn.org_id.trim().is_empty() {
            None
        } else {
            by_org_id.get(conn.org_id.as_str())
        };
        if let Some(candidates) = matched {
            let best = candidates
                .iter()
                .copied()
                .find(|c| c.username.eq_ignore_ascii_case(&conn.username))
                .unwrap_or(candidates[0]);
            matched_count += 1;
            connections.push(OrgConnection {
                id: conn.id,
                name: conn.name,
                org_id: best.org_id.clone(),
                instance_url: best.instance_url.clone(),
                username: best.username.clone(),
                api_version: best.api_version.clone(),
                is_sandbox: best.is_sandbox,
                auth_status: OrgAuthStatus::Authenticated,
            });
        } else {
            unauthenticated_count += 1;
            connections.push(OrgConnection {
                id: conn.id,
                name: conn.name,
                org_id: conn.org_id,
                instance_url: conn.instance_url,
                username: conn.username,
                api_version: conn.api_version,
                is_sandbox: conn.is_sandbox,
                auth_status: OrgAuthStatus::Unauthenticated,
            });
        }
    }

    OrgMatchOutcome {
        connections,
        matched_count,
        unauthenticated_count,
    }
}
