use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use soql_bi_core::{
    discover_sf_orgs as core_discover_sf_orgs, fetch_query_data, fetch_queryable_sobjects,
    fetch_sobject_schema, DatasetPreview, DatasetSummary, DiscoveredSfOrg, EngineHealth,
    OrgConnection, QueryRequest, SObjectSchema, SObjectSummary, SystemSfCliRunner, WorkbookSession,
};
use tauri::{AppHandle, Emitter, State};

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
async fn list_org_sobjects(
    state: State<'_, AppState>,
    org_connection_id: String,
) -> Result<Vec<SObjectSummary>, String> {
    let org = {
        let session = state.lock_session()?;
        if let Some(cached) = session.cached_sobjects(&org_connection_id) {
            return Ok(cached);
        }
        session
            .get_org_connection(&org_connection_id)
            .map_err(|err| err.to_string())?
    };

    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let sobjects =
            fetch_queryable_sobjects(&org, &SystemSfCliRunner).map_err(|err| err.to_string())?;
        if let Ok(mut guard) = session.lock() {
            guard.cache_sobjects(&org_connection_id, sobjects.clone());
        }
        Ok(sobjects)
    })
    .await
    .map_err(|err| format!("background schema task failed: {err}"))?
}

#[tauri::command]
async fn describe_org_sobject(
    state: State<'_, AppState>,
    org_connection_id: String,
    sobject: String,
) -> Result<SObjectSchema, String> {
    let org = {
        let session = state.lock_session()?;
        if let Some(cached) = session.cached_sobject_schema(&org_connection_id, &sobject) {
            return Ok(cached);
        }
        session
            .get_org_connection(&org_connection_id)
            .map_err(|err| err.to_string())?
    };

    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let schema = fetch_sobject_schema(&org, &SystemSfCliRunner, &sobject)
            .map_err(|err| err.to_string())?;
        if let Ok(mut guard) = session.lock() {
            guard.cache_sobject_schema(&org_connection_id, schema.clone());
        }
        Ok(schema)
    })
    .await
    .map_err(|err| format!("background describe task failed: {err}"))?
}

pub fn run() {
    let session = WorkbookSession::open_in_memory()
        .expect("failed to initialize embedded DuckDB workbook session");

    tauri::Builder::default()
        .manage(AppState {
            session: Arc::new(Mutex::new(session)),
            active_cancels: Arc::new(Mutex::new(HashMap::new())),
        })
        .invoke_handler(tauri::generate_handler![
            get_engine_health,
            discover_sf_orgs,
            import_org_connection,
            list_org_connections,
            execute_query,
            cancel_query,
            list_datasets,
            preview_dataset,
            list_org_sobjects,
            describe_org_sobject
        ])
        .run(tauri::generate_context!())
        .expect("error while running soql-bi application");
}
