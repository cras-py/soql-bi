use std::sync::Mutex;

use soql_bi_core::{EngineHealth, WorkbookSession};
use tauri::State;

struct AppState {
    session: Mutex<WorkbookSession>,
}

#[tauri::command]
fn get_engine_health(state: State<'_, AppState>) -> Result<EngineHealth, String> {
    let session = state
        .session
        .lock()
        .map_err(|_| "workbook session lock poisoned".to_string())?;
    session.engine_health().map_err(|err| err.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let session = WorkbookSession::open_in_memory()
        .expect("failed to initialize embedded DuckDB workbook session");

    tauri::Builder::default()
        .manage(AppState {
            session: Mutex::new(session),
        })
        .invoke_handler(tauri::generate_handler![get_engine_health])
        .run(tauri::generate_context!())
        .expect("error while running soql-bi application");
}
