use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use soql_bi_core::{
    fetch_query_data, DatasetPreview, DatasetSummary, DiscoveredSfOrg, EngineHealth, OrgConnection,
    QueryRequest, SystemSfCliRunner, WorkbookSession,
};
use tauri::{AppHandle, Emitter, State};

struct AppState {
    session: Arc<Mutex<WorkbookSession>>,
    active_cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

struct CancelGuard {
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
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
    let session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    session.engine_health().map_err(|err| err.to_string())
}

#[tauri::command]
async fn discover_sf_orgs(state: State<'_, AppState>) -> Result<Vec<DiscoveredSfOrg>, String> {
    let session = Arc::clone(&state.session);
    tauri::async_runtime::spawn_blocking(move || {
        let guard = session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        guard
            .discover_sf_orgs(&SystemSfCliRunner)
            .map_err(|err| err.to_string())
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
    let mut session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    Ok(session.import_org_connection(name, org))
}

#[tauri::command]
fn list_org_connections(state: State<'_, AppState>) -> Result<Vec<OrgConnection>, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    Ok(session.list_org_connections())
}

#[tauri::command]
async fn execute_query(
    app: AppHandle,
    state: State<'_, AppState>,
    run_id: String,
    request: QueryRequest,
) -> Result<DatasetSummary, String> {
    let org = {
        let session = state
            .session
            .lock()
            .map_err(|_| "workbook session lock poisoned".to_string())?;
        session
            .get_org_connection(&request.org_connection_id)
            .map_err(|err| err.to_string())?
    };

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut cancels = state
            .active_cancels
            .lock()
            .map_err(|_| "cancel registry lock poisoned".to_string())?;
        cancels.insert(run_id.clone(), Arc::clone(&cancel));
    }

    let session = Arc::clone(&state.session);
    let cancels = Arc::clone(&state.active_cancels);

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = CancelGuard { cancels, run_id };
        let fetched = fetch_query_data(&org, &SystemSfCliRunner, request, &cancel, |progress| {
            let _ = app.emit("query-progress", &progress);
        })
        .map_err(|err| err.to_string())?;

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
    let cancels = state
        .active_cancels
        .lock()
        .map_err(|_| "cancel registry lock poisoned".to_string())?;
    if let Some(flag) = cancels.get(&run_id) {
        flag.store(true, Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn list_datasets(state: State<'_, AppState>) -> Result<Vec<DatasetSummary>, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    Ok(session.list_datasets())
}

#[tauri::command]
fn preview_dataset(
    state: State<'_, AppState>,
    dataset_id: String,
    offset: usize,
    limit: usize,
) -> Result<DatasetPreview, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    session
        .preview_dataset(&dataset_id, offset, limit)
        .map_err(|err| err.to_string())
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
            preview_dataset
        ])
        .run(tauri::generate_context!())
        .expect("error while running soql-bi application");
}
