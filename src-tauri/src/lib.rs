use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use soql_bi_core::{
    discover_sf_orgs as core_discover_sf_orgs, fetch_query_data, fetch_queryable_sobjects,
    fetch_refresh_batch, fetch_sobject_schema, write_page_pdf_base64, write_page_png_base64,
    write_report_pdf_base64, CalculatedColumnSaveResult, CalculatedColumnValidationResult,
    CrossFilter, DataModelSnapshot, DatasetPreview, DatasetSummary, DerivedTableSaveResult,
    DiscoveredSfOrg, DrillThroughFilter, EngineHealth, ExportResult, FieldRef, FiscalCalendar,
    Measure, MeasureValidationResult, NodePosition, OrgConnection, Page, PageSlicer,
    PageSnapshotExportResult, QueryDefinition, QueryRequest, QuerySaveResult, RefreshAllOutcome,
    Relationship, RelationshipInput, Report, ReportHistoryState, ReportHistoryStep,
    ReportPdfExportResult, SObjectSchema, SObjectSummary, SaveCalculatedColumnInput,
    SaveDerivedTableInput, SaveMeasureInput, SaveQueryInput, SlicerInput, SlicerMode,
    SlicerOptions, SystemSfCliRunner, Visual, VisualData, VisualInput, WorkbookFileStatus,
    WorkbookOpenResult, WorkbookSession, DEFAULT_REFRESH_CONCURRENCY,
};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;

type CancelRegistry = HashMap<String, Arc<AtomicBool>>;

struct AppState {
    session: Arc<Mutex<WorkbookSession>>,
    active_cancels: Arc<Mutex<CancelRegistry>>,
}

impl AppState {
    fn lock_session(&self) -> Result<MutexGuard<'_, WorkbookSession>, String> {
        self.session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())
    }

    fn lock_cancels(&self) -> Result<MutexGuard<'_, CancelRegistry>, String> {
        self.active_cancels
            .lock()
            .map_err(|_| "cancel registry lock poisoned".to_string())
    }
}

struct CancelGuard {
    cancels: Arc<Mutex<CancelRegistry>>,
    run_id: String,
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = self.cancels.lock() {
            map.remove(&self.run_id);
        }
    }
}

#[tauri::command]
fn get_engine_health(state: State<'_, AppState>) -> Result<EngineHealth, String> {
    state
        .lock_session()?
        .engine_health()
        .map_err(|err| err.to_string())
}

#[tauri::command]
async fn discover_sf_orgs() -> Result<Vec<DiscoveredSfOrg>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_discover_sf_orgs(&SystemSfCliRunner).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("background task failed: {err}"))?
}

#[tauri::command]
fn import_org_connection(
    state: State<'_, AppState>,
    name: Option<String>,
    org: DiscoveredSfOrg,
) -> Result<OrgConnection, String> {
    Ok(state.lock_session()?.import_org_connection(name, org))
}

#[tauri::command]
fn list_org_connections(state: State<'_, AppState>) -> Result<Vec<OrgConnection>, String> {
    Ok(state.lock_session()?.list_org_connections())
}

#[tauri::command]
fn get_data_model_snapshot(state: State<'_, AppState>) -> Result<DataModelSnapshot, String> {
    Ok(state.lock_session()?.data_model_snapshot())
}

#[tauri::command]
fn create_query(
    state: State<'_, AppState>,
    input: SaveQueryInput,
) -> Result<QuerySaveResult, String> {
    state
        .lock_session()?
        .create_query(input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn update_query(
    state: State<'_, AppState>,
    query_id: String,
    input: SaveQueryInput,
) -> Result<QueryDefinition, String> {
    state
        .lock_session()?
        .update_query(&query_id, input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_query(state: State<'_, AppState>, query_id: String) -> Result<(), String> {
    state
        .lock_session()?
        .delete_query(&query_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn create_derived_table(
    state: State<'_, AppState>,
    input: SaveDerivedTableInput,
) -> Result<DerivedTableSaveResult, String> {
    state
        .lock_session()?
        .create_derived_table(input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn update_derived_table(
    state: State<'_, AppState>,
    derived_table_id: String,
    input: SaveDerivedTableInput,
) -> Result<DerivedTableSaveResult, String> {
    state
        .lock_session()?
        .update_derived_table(&derived_table_id, input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_derived_table(
    state: State<'_, AppState>,
    derived_table_id: String,
) -> Result<(), String> {
    state
        .lock_session()?
        .delete_derived_table(&derived_table_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn refresh_derived_table(
    state: State<'_, AppState>,
    derived_table_id: String,
) -> Result<DerivedTableSaveResult, String> {
    state
        .lock_session()?
        .refresh_derived_table(&derived_table_id)
        .map_err(|err| err.to_string())
}

async fn run_cancellable_query_fetch(
    app: AppHandle,
    state: &State<'_, AppState>,
    run_id: String,
    org: OrgConnection,
    request: QueryRequest,
) -> Result<DatasetSummary, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .lock_cancels()?
        .insert(run_id.clone(), Arc::clone(&cancel));

    let session = Arc::clone(&state.session);
    let cancels = Arc::clone(&state.active_cancels);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CancelGuard { cancels, run_id };
        let fetched = fetch_query_data(&org, &SystemSfCliRunner, request, &cancel, |progress| {
            let _ = app.emit("query-progress", &progress);
        })
        .map_err(|err| err.to_string())?;

        if cancel.load(Ordering::SeqCst) {
            return Err("query cancelled".to_string());
        }

        let mut guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        guard
            .store_fetched_dataset(fetched)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("background query task failed: {err}"))?
}

#[tauri::command]
async fn execute_query(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    request: QueryRequest,
) -> Result<DatasetSummary, String> {
    let org = state
        .lock_session()?
        .get_org_connection(&request.org_connection_id)
        .map_err(|err| err.to_string())?;
    run_cancellable_query_fetch(app, &state, run_id, org, request).await
}

#[tauri::command]
async fn refresh_dataset(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    query_id: String,
) -> Result<DatasetSummary, String> {
    let (query, org) = {
        let session = state.lock_session()?;
        let query = session
            .get_query(&query_id)
            .map_err(|err| err.to_string())?;
        let org = session
            .get_org_connection(&query.org_connection_id)
            .map_err(|err| err.to_string())?;
        (query, org)
    };
    run_cancellable_query_fetch(app, &state, run_id, org, query.into()).await
}

#[tauri::command]
async fn refresh_all_datasets(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
) -> Result<RefreshAllOutcome, String> {
    let jobs = state
        .lock_session()?
        .build_refresh_jobs()
        .map_err(|err| err.to_string())?;

    let cancel = Arc::new(AtomicBool::new(false));
    state
        .lock_cancels()?
        .insert(run_id.clone(), Arc::clone(&cancel));

    let session = Arc::clone(&state.session);
    let cancels = Arc::clone(&state.active_cancels);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CancelGuard { cancels, run_id };
        let batch = fetch_refresh_batch(
            jobs,
            &SystemSfCliRunner,
            DEFAULT_REFRESH_CONCURRENCY,
            &cancel,
            |progress| {
                let _ = app.emit("query-progress", &progress);
            },
        )
        .map_err(|err| err.to_string())?;

        let mut guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        guard
            .apply_refresh_batch(batch)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("background refresh-all task failed: {err}"))?
}

#[tauri::command]
fn cancel_query(state: State<'_, AppState>, run_id: String) -> Result<bool, String> {
    if let Some(flag) = state.lock_cancels()?.get(&run_id) {
        flag.store(true, Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn list_datasets(state: State<'_, AppState>) -> Result<Vec<DatasetSummary>, String> {
    Ok(state.lock_session()?.list_datasets())
}

#[tauri::command]
fn preview_dataset(
    state: State<'_, AppState>,
    dataset_id: String,
    offset: usize,
    limit: usize,
) -> Result<DatasetPreview, String> {
    state
        .lock_session()?
        .preview_dataset(&dataset_id, offset, limit)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn create_relationship(
    state: State<'_, AppState>,
    input: RelationshipInput,
) -> Result<Relationship, String> {
    state
        .lock_session()?
        .create_relationship(input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn update_relationship(
    state: State<'_, AppState>,
    relationship_id: String,
    input: RelationshipInput,
) -> Result<Relationship, String> {
    state
        .lock_session()?
        .update_relationship(&relationship_id, input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_relationship(state: State<'_, AppState>, relationship_id: String) -> Result<(), String> {
    state
        .lock_session()?
        .delete_relationship(&relationship_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn save_model_layout(
    state: State<'_, AppState>,
    layout: HashMap<String, NodePosition>,
) -> Result<HashMap<String, NodePosition>, String> {
    state
        .lock_session()?
        .save_model_layout(layout)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn list_reports(state: State<'_, AppState>) -> Result<Vec<Report>, String> {
    Ok(state.lock_session()?.list_reports())
}

#[tauri::command]
fn create_report(state: State<'_, AppState>, name: String) -> Result<Report, String> {
    state
        .lock_session()?
        .create_report(name)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_report(state: State<'_, AppState>, report_id: String) -> Result<(), String> {
    state
        .lock_session()?
        .delete_report(&report_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn create_measure(state: State<'_, AppState>, input: SaveMeasureInput) -> Result<Measure, String> {
    state
        .lock_session()?
        .create_measure(input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn update_measure(
    state: State<'_, AppState>,
    measure_id: String,
    input: SaveMeasureInput,
) -> Result<Measure, String> {
    state
        .lock_session()?
        .update_measure(&measure_id, input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_measure(state: State<'_, AppState>, measure_id: String) -> Result<(), String> {
    state
        .lock_session()?
        .delete_measure(&measure_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn validate_measure(
    state: State<'_, AppState>,
    input: SaveMeasureInput,
    editing_id: Option<String>,
) -> Result<MeasureValidationResult, String> {
    Ok(state
        .lock_session()?
        .validate_measure(&input, editing_id.as_deref()))
}

#[tauri::command]
fn validate_calculated_column(
    state: State<'_, AppState>,
    input: SaveCalculatedColumnInput,
) -> Result<CalculatedColumnValidationResult, String> {
    Ok(state.lock_session()?.validate_calculated_column(&input))
}

#[tauri::command]
fn save_calculated_column(
    state: State<'_, AppState>,
    input: SaveCalculatedColumnInput,
) -> Result<CalculatedColumnSaveResult, String> {
    state
        .lock_session()?
        .save_calculated_column(input)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_calculated_column(
    state: State<'_, AppState>,
    calculated_column_id: String,
) -> Result<(), String> {
    state
        .lock_session()?
        .delete_calculated_column(&calculated_column_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn rename_report(
    state: State<'_, AppState>,
    report_id: String,
    name: String,
) -> Result<Report, String> {
    state
        .lock_session()?
        .rename_report(&report_id, name)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn create_page(
    state: State<'_, AppState>,
    report_id: String,
    name: String,
) -> Result<Page, String> {
    state
        .lock_session()?
        .create_page(&report_id, name)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn rename_page(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    name: String,
) -> Result<Page, String> {
    state
        .lock_session()?
        .rename_page(&report_id, &page_id, name)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn reorder_pages(
    state: State<'_, AppState>,
    report_id: String,
    page_ids: Vec<String>,
) -> Result<Report, String> {
    state
        .lock_session()?
        .reorder_pages(&report_id, page_ids)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_page(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
) -> Result<(), String> {
    state
        .lock_session()?
        .delete_page(&report_id, &page_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn update_page_drill_through(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    drill_through_fields: Vec<FieldRef>,
    drill_through_keep_filters: bool,
) -> Result<ReportHistoryStep, String> {
    state
        .lock_session()?
        .update_page_drill_through(
            &report_id,
            &page_id,
            drill_through_fields,
            drill_through_keep_filters,
        )
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn save_visual(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual: VisualInput,
) -> Result<Visual, String> {
    state
        .lock_session()?
        .save_visual(&report_id, &page_id, visual)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn duplicate_visual(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_id: String,
) -> Result<Visual, String> {
    state
        .lock_session()?
        .duplicate_visual(&report_id, &page_id, &visual_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_visual(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_id: String,
) -> Result<(), String> {
    state
        .lock_session()?
        .delete_visual(&report_id, &page_id, &visual_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn reorder_visuals(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_ids: Vec<String>,
) -> Result<Page, String> {
    state
        .lock_session()?
        .reorder_visuals(&report_id, &page_id, visual_ids)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn save_slicer(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    slicer: SlicerInput,
) -> Result<PageSlicer, String> {
    state
        .lock_session()?
        .save_slicer(&report_id, &page_id, slicer)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn delete_slicer(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    slicer_id: String,
) -> Result<(), String> {
    state
        .lock_session()?
        .delete_slicer(&report_id, &page_id, &slicer_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn clear_page_slicers(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
) -> Result<Page, String> {
    state
        .lock_session()?
        .clear_page_slicers(&report_id, &page_id)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn get_report_history_state(state: State<'_, AppState>) -> Result<ReportHistoryState, String> {
    Ok(state.lock_session()?.report_history_state())
}

#[tauri::command]
fn undo_report_change(state: State<'_, AppState>) -> Result<ReportHistoryStep, String> {
    state
        .lock_session()?
        .undo_report_change()
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn redo_report_change(state: State<'_, AppState>) -> Result<ReportHistoryStep, String> {
    state
        .lock_session()?
        .redo_report_change()
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn query_slicer_options(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    slicer_id: String,
    search: Option<String>,
    limit: Option<usize>,
    drill_through_filters: Option<Vec<DrillThroughFilter>>,
) -> Result<SlicerOptions, String> {
    let dt_filters = drill_through_filters.unwrap_or_default();
    state
        .lock_session()?
        .query_slicer_options_with_drill_through(
            &report_id,
            &page_id,
            &slicer_id,
            search.as_deref(),
            limit,
            &dt_filters,
        )
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn query_field_options(
    state: State<'_, AppState>,
    field: FieldRef,
    mode: SlicerMode,
    search: Option<String>,
    limit: Option<usize>,
) -> Result<SlicerOptions, String> {
    state
        .lock_session()?
        .query_field_options(&field, mode, search.as_deref(), limit)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn query_visual(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_id: String,
    filters: Option<Vec<CrossFilter>>,
    drill_through_filters: Option<Vec<DrillThroughFilter>>,
    offset: usize,
) -> Result<VisualData, String> {
    let active_filters = filters.unwrap_or_default();
    let dt_filters = drill_through_filters.unwrap_or_default();
    state
        .lock_session()?
        .query_visual_with_drill_through(
            &report_id,
            &page_id,
            &visual_id,
            &active_filters,
            &dt_filters,
            offset,
        )
        .map_err(|err| err.to_string())
}

async fn fetch_org_metadata_cached<T, ReadCache, Fetch, WriteCache>(
    state: &State<'_, AppState>,
    org_connection_id: &str,
    read_cache: ReadCache,
    fetch: Fetch,
    write_cache: WriteCache,
) -> Result<T, String>
where
    T: Clone + Send + 'static,
    ReadCache: FnOnce(&WorkbookSession) -> Option<T>,
    Fetch: FnOnce(&OrgConnection) -> Result<T, soql_bi_core::CoreError> + Send + 'static,
    WriteCache: FnOnce(&mut WorkbookSession, T) + Send + 'static,
{
    let org = {
        let session = state.lock_session()?;
        if let Some(cached) = read_cache(&session) {
            return Ok(cached);
        }
        session
            .get_org_connection(org_connection_id)
            .map_err(|err| err.to_string())?
    };

    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let value = fetch(&org).map_err(|err| err.to_string())?;
        if let Ok(mut guard) = session.lock() {
            write_cache(&mut guard, value.clone());
        }
        Ok(value)
    })
    .await
    .map_err(|err| format!("background schema task failed: {err}"))?
}

#[tauri::command]
async fn list_org_sobjects(
    state: State<'_, AppState>,
    org_connection_id: String,
) -> Result<Vec<SObjectSummary>, String> {
    let conn_id = org_connection_id.clone();
    fetch_org_metadata_cached(
        &state,
        &org_connection_id,
        |session| session.cached_sobjects(&org_connection_id),
        |org| fetch_queryable_sobjects(org, &SystemSfCliRunner),
        move |session, sobjects| session.cache_sobjects(&conn_id, sobjects),
    )
    .await
}

#[tauri::command]
async fn describe_org_sobject(
    state: State<'_, AppState>,
    org_connection_id: String,
    sobject: String,
) -> Result<SObjectSchema, String> {
    let conn_id = org_connection_id.clone();
    let sobject_for_fetch = sobject.clone();
    fetch_org_metadata_cached(
        &state,
        &org_connection_id,
        |session| session.cached_sobject_schema(&org_connection_id, &sobject),
        move |org| fetch_sobject_schema(org, &SystemSfCliRunner, &sobject_for_fetch),
        move |session, schema| session.cache_sobject_schema(&conn_id, schema),
    )
    .await
}

#[tauri::command]
fn remap_org_connection(
    state: State<'_, AppState>,
    org_connection_id: String,
    org: DiscoveredSfOrg,
) -> Result<OrgConnection, String> {
    state
        .lock_session()?
        .remap_org_connection(&org_connection_id, org)
        .map_err(|err| err.to_string())
}

#[tauri::command]
fn get_workbook_status(state: State<'_, AppState>) -> Result<WorkbookFileStatus, String> {
    Ok(state.lock_session()?.workbook_status())
}

#[tauri::command]
fn get_fiscal_calendar(state: State<'_, AppState>) -> Result<FiscalCalendar, String> {
    Ok(state.lock_session()?.fiscal_calendar())
}

#[tauri::command]
fn set_fiscal_calendar(
    state: State<'_, AppState>,
    calendar: FiscalCalendar,
) -> Result<FiscalCalendar, String> {
    state
        .lock_session()?
        .set_fiscal_calendar(calendar)
        .map_err(|err| err.to_string())
}

async fn pick_save_path_with_extension(
    app: AppHandle,
    filter_name: &'static str,
    extension: &'static str,
    default_fallback: &'static str,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    let file_name = default_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_fallback.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter(filter_name, &[extension])
            .set_file_name(&file_name)
            .blocking_save_file();
        match picked {
            Some(fp) => {
                let mut path = fp
                    .into_path()
                    .map_err(|err| format!("invalid save path: {err}"))?;
                let has_ext = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.eq_ignore_ascii_case(extension))
                    .unwrap_or(false);
                if !has_ext {
                    let mut os = path.into_os_string();
                    os.push(".");
                    os.push(extension);
                    path = PathBuf::from(os);
                }
                Ok(Some(path.to_string_lossy().into_owned()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|err| format!("save dialog task failed: {err}"))?
}

#[tauri::command]
async fn pick_save_workbook_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(
        app,
        "soql-bi Workbook",
        "soqlbi",
        "Workbook.soqlbi",
        default_name,
    )
    .await
}

#[tauri::command]
async fn pick_export_template_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(
        app,
        "soql-bi Template",
        "soqlbit",
        "Template.soqlbit",
        default_name,
    )
    .await
}

#[tauri::command]
async fn pick_export_csv_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(app, "CSV File", "csv", "Visual.csv", default_name).await
}

#[tauri::command]
async fn pick_export_xlsx_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(app, "Excel Workbook", "xlsx", "Export.xlsx", default_name).await
}

#[tauri::command]
async fn pick_export_png_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(app, "PNG Image", "png", "Page.png", default_name).await
}

#[tauri::command]
async fn pick_export_pdf_path(
    app: AppHandle,
    default_name: Option<String>,
) -> Result<Option<String>, String> {
    pick_save_path_with_extension(app, "PDF Document", "pdf", "Page.pdf", default_name).await
}

async fn run_blocking_session<T, F>(
    state: &State<'_, AppState>,
    task_label: &'static str,
    f: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&WorkbookSession) -> Result<T, soql_bi_core::CoreError> + Send + 'static,
{
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        f(&guard).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("{task_label} task failed: {err}"))?
}

#[tauri::command]
async fn export_visual_csv(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_id: String,
    filters: Option<Vec<CrossFilter>>,
    drill_through_filters: Option<Vec<DrillThroughFilter>>,
    path: String,
) -> Result<ExportResult, String> {
    let active_filters = filters.unwrap_or_default();
    let dt_filters = drill_through_filters.unwrap_or_default();
    let target = PathBuf::from(path);
    run_blocking_session(&state, "export CSV", move |session| {
        session.export_visual_csv_with_drill_through(
            &report_id,
            &page_id,
            &visual_id,
            &active_filters,
            &dt_filters,
            &target,
        )
    })
    .await
}

#[tauri::command]
async fn export_visual_xlsx(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    visual_id: String,
    filters: Option<Vec<CrossFilter>>,
    drill_through_filters: Option<Vec<DrillThroughFilter>>,
    path: String,
) -> Result<ExportResult, String> {
    let active_filters = filters.unwrap_or_default();
    let dt_filters = drill_through_filters.unwrap_or_default();
    let target = PathBuf::from(path);
    run_blocking_session(&state, "export Excel", move |session| {
        session.export_visual_xlsx_with_drill_through(
            &report_id,
            &page_id,
            &visual_id,
            &active_filters,
            &dt_filters,
            &target,
        )
    })
    .await
}

#[tauri::command]
async fn export_page_xlsx(
    state: State<'_, AppState>,
    report_id: String,
    page_id: String,
    filters: Option<Vec<CrossFilter>>,
    drill_through_filters: Option<Vec<DrillThroughFilter>>,
    path: String,
) -> Result<ExportResult, String> {
    let active_filters = filters.unwrap_or_default();
    let dt_filters = drill_through_filters.unwrap_or_default();
    let target = PathBuf::from(path);
    run_blocking_session(&state, "export Page Excel", move |session| {
        session.export_page_xlsx_with_drill_through(
            &report_id,
            &page_id,
            &active_filters,
            &dt_filters,
            &target,
        )
    })
    .await
}

#[tauri::command]
async fn export_page_png(
    png_base64: String,
    path: String,
) -> Result<PageSnapshotExportResult, String> {
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        write_page_png_base64(&png_base64, &target).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("export Page PNG task failed: {err}"))?
}

#[tauri::command]
async fn export_page_pdf(
    image_base64: String,
    title: String,
    path: String,
) -> Result<PageSnapshotExportResult, String> {
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        write_page_pdf_base64(&image_base64, &title, &target).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("export Page PDF task failed: {err}"))?
}

#[tauri::command]
async fn export_report_pdf(
    images_base64: Vec<String>,
    title: String,
    path: String,
) -> Result<ReportPdfExportResult, String> {
    let target = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || {
        write_report_pdf_base64(&images_base64, &title, &target).map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("export Report PDF task failed: {err}"))?
}

#[tauri::command]
async fn pick_open_workbook_path(app: AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let picked = app
            .dialog()
            .file()
            .add_filter("soql-bi Workbook or Template", &["soqlbi", "soqlbit"])
            .blocking_pick_file();
        match picked {
            Some(fp) => {
                let path = fp
                    .into_path()
                    .map_err(|err| format!("invalid open path: {err}"))?;
                Ok(Some(path.to_string_lossy().into_owned()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|err| format!("open dialog task failed: {err}"))?
}

#[tauri::command]
async fn save_workbook(
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<WorkbookFileStatus, String> {
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let path_buf = path.map(PathBuf::from);
        let mut guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        guard
            .save_workbook(path_buf.as_deref())
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("save workbook task failed: {err}"))?
}

#[tauri::command]
async fn export_template(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkbookFileStatus, String> {
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(path);
        let guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        guard
            .export_template(&target)
            .map_err(|err| err.to_string())
    })
    .await
    .map_err(|err| format!("export template task failed: {err}"))?
}

#[tauri::command]
async fn open_workbook(
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkbookOpenResult, String> {
    // Cancel any in-flight queries so old Workbook results cannot merge into the newly opened session.
    if let Ok(cancels) = state.active_cancels.lock() {
        for flag in cancels.values() {
            flag.store(true, Ordering::SeqCst);
        }
    }
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(path);
        let (loaded, result) = WorkbookSession::open_workbook(&target, &SystemSfCliRunner)
            .map_err(|err| err.to_string())?;
        let mut guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        *guard = loaded;
        Ok(result)
    })
    .await
    .map_err(|err| format!("open workbook task failed: {err}"))?
}

pub fn run() {
    let session = WorkbookSession::open_in_memory()
        .expect("failed to initialize embedded DuckDB workbook session");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            session: Arc::new(Mutex::new(session)),
            active_cancels: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_health,
            discover_sf_orgs,
            import_org_connection,
            remap_org_connection,
            list_org_connections,
            get_workbook_status,
            get_fiscal_calendar,
            set_fiscal_calendar,
            pick_save_workbook_path,
            pick_export_template_path,
            pick_export_csv_path,
            pick_export_xlsx_path,
            pick_export_png_path,
            pick_export_pdf_path,
            pick_open_workbook_path,
            save_workbook,
            export_template,
            export_visual_csv,
            export_visual_xlsx,
            export_page_xlsx,
            export_page_png,
            export_page_pdf,
            export_report_pdf,
            open_workbook,
            get_data_model_snapshot,
            create_query,
            update_query,
            delete_query,
            create_derived_table,
            update_derived_table,
            delete_derived_table,
            refresh_derived_table,
            execute_query,
            refresh_dataset,
            refresh_all_datasets,
            cancel_query,
            list_datasets,
            preview_dataset,
            create_relationship,
            update_relationship,
            delete_relationship,
            save_model_layout,
            create_measure,
            update_measure,
            delete_measure,
            validate_measure,
            validate_calculated_column,
            save_calculated_column,
            delete_calculated_column,
            list_reports,
            create_report,
            rename_report,
            delete_report,
            create_page,
            rename_page,
            reorder_pages,
            delete_page,
            update_page_drill_through,
            save_visual,
            duplicate_visual,
            delete_visual,
            reorder_visuals,
            save_slicer,
            delete_slicer,
            clear_page_slicers,
            get_report_history_state,
            undo_report_change,
            redo_report_change,
            query_slicer_options,
            query_field_options,
            query_visual,
            list_org_sobjects,
            describe_org_sobject
        ])
        .run(tauri::generate_context!())
        .expect("error while running soql-bi application");
}
