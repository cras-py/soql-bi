use soql_bi_core::WorkbookSession;

#[test]
fn in_memory_workbook_session_reports_embedded_duckdb_version() {
    let session = WorkbookSession::open_in_memory().expect("session should open");
    let health = session
        .engine_health()
        .expect("health check should succeed");

    assert!(health.ready);
    assert_eq!(health.app_version, env!("CARGO_PKG_VERSION"));
    assert!(
        health.duckdb_version.starts_with('v'),
        "expected DuckDB version starting with 'v', got {:?}",
        health.duckdb_version
    );
}
