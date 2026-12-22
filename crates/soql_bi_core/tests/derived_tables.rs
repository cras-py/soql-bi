use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, CliRunner, CoreError, CrossFilter, DiscoveredSfOrg, FieldRef,
    FilterDirection, GridLayout, RelationshipInput, SaveDerivedTableInput, SaveQueryInput,
    SortDirection, VisualConfig, VisualData, VisualInput, WorkbookManifest, WorkbookSession,
};
use zip::ZipArchive;

struct MockServer {
    base_url: String,
    routes: Arc<Mutex<HashMap<String, (u16, String)>>>,
}

impl MockServer {
    fn start(initial: HashMap<String, (u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let routes = Arc::new(Mutex::new(initial));
        let routes_bg = Arc::clone(&routes);

        thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut stream = stream;
                let mut buf = [0u8; 8192];
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    continue;
                }
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();

                let (status, body) = routes_bg
                    .lock()
                    .unwrap()
                    .get(&path)
                    .cloned()
                    .unwrap_or_else(|| (404, format!(r#"{{"message":"not found: {path}"}}"#)));

                let status_text = if status == 200 { "OK" } else { "ERROR" };
                let resp = format!(
                    "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            routes,
        }
    }

    fn set_route(&self, path: String, status: u16, body: String) {
        self.routes.lock().unwrap().insert(path, (status, body));
    }
}

struct MockCli {
    instance_url: String,
    local_orgs: Vec<DiscoveredSfOrg>,
}

impl CliRunner for MockCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        if args.contains(&"list") {
            let entries: Vec<Value> = self
                .local_orgs
                .iter()
                .map(|o| {
                    json!({
                        "alias": o.alias,
                        "username": o.username,
                        "orgId": o.org_id,
                        "instanceUrl": o.instance_url,
                        "instanceApiVersion": o.api_version,
                        "isSandbox": o.is_sandbox,
                        "connectedStatus": o.connected_status,
                    })
                })
                .collect();
            return Ok(json!({
                "status": 0,
                "result": { "other": entries, "nonScratchOrgs": [] }
            })
            .to_string());
        }
        if args.contains(&"display") {
            return Ok(json!({
                "status": 0,
                "result": {
                    "id": "00D1",
                    "username": "dev@example.com",
                    "instanceUrl": self.instance_url,
                    "accessToken": "MOCK_TOKEN",
                    "apiVersion": "64.0"
                }
            })
            .to_string());
        }
        Err(CoreError::SfCli(format!("unexpected cli args: {args:?}")))
    }
}

fn query_route(soql: &str) -> String {
    let encoded: String = soql
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("/services/data/v64.0/query?q={encoded}")
}

fn temp_file(name: &str) -> PathBuf {
    std::env::temp_dir().join(format!("soql-bi-dt-test-{}-{name}", uuid::Uuid::new_v4()))
}

fn setup_session() -> (
    WorkbookSession,
    MockServer,
    MockCli,
    DiscoveredSfOrg,
    String,
    String,
    String,
) {
    let acc_soql = "SELECT Id, Name, Industry FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, Amount, StageName FROM Opportunity";

    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects/Account/describe".to_string(),
        (
            200,
            json!({
                "name": "Account",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" },
                    { "name": "Industry", "type": "string" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Opportunity/describe".to_string(),
        (
            200,
            json!({
                "name": "Opportunity",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" },
                    { "name": "AccountId", "type": "reference" },
                    { "name": "Amount", "type": "currency", "precision": 18, "scale": 2 },
                    { "name": "StageName", "type": "string" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(acc_soql),
        (
            200,
            json!({
                "totalSize": 2,
                "done": true,
                "records": [
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "Industry": "Tech" },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "Industry": "Manufacturing" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(opp_soql),
        (
            200,
            json!({
                "totalSize": 3,
                "done": true,
                "records": [
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "AccountId": "001A", "Amount": 1000.00, "StageName": "Closed Won" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "AccountId": "001A", "Amount": 500.00, "StageName": "Prospecting" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "AccountId": "001B", "Amount": 800.00, "StageName": "Closed Won" }
                ]
            })
            .to_string(),
        ),
    );

    let server = MockServer::start(routes);
    let org = DiscoveredSfOrg {
        alias: Some("dev".to_string()),
        username: "dev@example.com".to_string(),
        org_id: "00D1".to_string(),
        instance_url: server.base_url.clone(),
        api_version: "64.0".to_string(),
        is_sandbox: true,
        connected_status: Some("Connected".to_string()),
    };
    let cli = MockCli {
        instance_url: server.base_url.clone(),
        local_orgs: vec![org.clone()],
    };

    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let conn = session.import_org_connection(Some("Dev".to_string()), org.clone());

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: conn.id.clone(),
            name: "Accounts".to_string(),
            soql: acc_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: conn.id.clone(),
            name: "Opportunities".to_string(),
            soql: opp_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    for qid in [&acc_q.id, &opp_q.id] {
        session
            .refresh_dataset(&cli, qid, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap();
    }

    (session, server, cli, org, conn.id, acc_q.id, opp_q.id)
}

#[test]
fn authors_chains_validates_and_queries_derived_tables_in_data_model_and_reports() {
    let (mut session, _server, _cli, _org, conn_id, acc_id, _opp_id) = setup_session();

    // 1. Rejects non-SELECT DDL/DML, file-reading table functions, replacement scans, and injection tricks
    for bad_sql in [
        "DROP TABLE Accounts",
        "DELETE FROM Opportunities",
        "CREATE TABLE evil (x INT)",
        "SELECT * FROM read_parquet('/etc/passwd')",
        "SELECT * FROM \"read_parquet\"('/etc/passwd')",
        "SELECT * FROM '/etc/passwd'",
        "SELECT * FROM read_csv('secret.csv')",
        "SELECT * FROM read_json('foo.json')",
        "SELECT * FROM glob('*')",
        "SELECT * FROM duckdb_secrets()",
        "SELECT getenv('HOME')",
        "SELECT 1; DROP TABLE Accounts",
        "SELECT $$hello$$; DROP TABLE Accounts",
        r"SELECT E'don\'t'; DROP TABLE Accounts",
        "   ",
    ] {
        let err = session
            .create_derived_table(SaveDerivedTableInput {
                name: "Bad".to_string(),
                sql: bad_sql.to_string(),
            })
            .expect_err(&format!("SQL should be rejected: {bad_sql}"));
        assert!(
            matches!(err, CoreError::InvalidDerivedTable(_)),
            "expected InvalidDerivedTable for `{bad_sql}`, got {err:?}"
        );
    }

    // 2. Rejects case-insensitive name collision with an existing Dataset
    let collision = session
        .create_derived_table(SaveDerivedTableInput {
            name: "accounts".to_string(),
            sql: r#"SELECT * FROM "Accounts""#.to_string(),
        })
        .expect_err("derived table colliding with dataset name must fail");
    assert!(matches!(collision, CoreError::InvalidDerivedTable(_)));

    // 3. Create Derived Table 1 using WITH CTE + user-facing Dataset names (and a string literal containing 'DELETE')
    let dt_won = session
        .create_derived_table(SaveDerivedTableInput {
            name: "Won Deals".to_string(),
            sql: r#"
                WITH won AS (
                    SELECT "Id", "AccountId", "Name" AS DealName, "Amount", 'not a DELETE' AS Tag
                    FROM "Opportunities"
                    WHERE "StageName" = 'Closed Won'
                )
                SELECT "Id", "AccountId", DealName, "Amount", Tag FROM won
            "#
            .to_string(),
        })
        .expect("create Won Deals derived table");

    assert!(dt_won.summary.is_derived);
    assert_eq!(dt_won.summary.row_count, 2);
    assert_eq!(dt_won.definition.last_error, None);

    // Query creation must reject colliding with an existing Derived Table name (case-insensitively)
    let q_collision = session
        .create_query(SaveQueryInput {
            org_connection_id: conn_id.clone(),
            name: "won deals".to_string(),
            soql: "SELECT Id FROM Account".to_string(),
            max_rows: None,
        })
        .expect_err("query colliding with derived table name must fail");
    assert!(matches!(q_collision, CoreError::InvalidSoql(_)));

    // 4. Chain Derived Table 2 over Derived Table 1 ("Won Deals") + Dataset ("Accounts")
    let dt_rollup = session
        .create_derived_table(SaveDerivedTableInput {
            name: "Account Won Summary".to_string(),
            sql: r#"
                SELECT a."Id" AS AccountId, a."Industry", SUM(w."Amount") AS WonTotal, COUNT(*) AS DealCount
                FROM "Won Deals" w
                JOIN "Accounts" a ON w."AccountId" = a."Id"
                GROUP BY a."Id", a."Industry"
            "#
            .to_string(),
        })
        .expect("create Account Won Summary derived table");

    assert!(dt_rollup.summary.is_derived);
    assert_eq!(dt_rollup.summary.row_count, 2);

    // 5. Rejects self-reference and A -> B -> A dependency cycles
    let self_cycle = session
        .create_derived_table(SaveDerivedTableInput {
            name: "SelfLoop".to_string(),
            sql: r#"SELECT * FROM "SelfLoop""#.to_string(),
        })
        .expect_err("self-referencing derived table must fail");
    assert!(matches!(self_cycle, CoreError::DerivedTableCycle(_)));

    let cycle_err = session
        .update_derived_table(
            &dt_won.definition.id,
            SaveDerivedTableInput {
                name: "Won Deals".to_string(),
                sql: r#"SELECT * FROM "Account Won Summary""#.to_string(),
            },
        )
        .expect_err("cyclic derived table update must fail");
    assert!(matches!(cycle_err, CoreError::DerivedTableCycle(_)));

    // 6. Preview works on Derived Tables
    let preview = session
        .preview_dataset(&dt_rollup.definition.id, 0, 10)
        .expect("preview derived table");
    assert_eq!(preview.rows.len(), 2);

    // 7. Derived Tables participate in Relationships, Visuals, and CrossFilters!
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: dt_won.definition.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect("relationship between Dataset and Derived Table");

    let report = session.create_report("Derived Report".to_string()).unwrap();
    let page_id = report.pages[0].id.clone();
    let visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Won Revenue by Account".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acc_id, "Name")),
                    value_field: Some(FieldRef::new(&dt_won.definition.id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &visual.id, &[], 0)
        .expect("query visual over derived table")
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Acme Corp", "Globex"]);
            assert!((values[0].unwrap() - 1000.0).abs() < 1e-6);
            assert!((values[1].unwrap() - 800.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // Cross-filtering via Relationship works identically on Derived Tables
    let filter = vec![CrossFilter {
        source_visual_id: "other-visual".to_string(),
        field: FieldRef::new(&acc_id, "Industry"),
        value: Some("Manufacturing".to_string()),
    }];
    match session
        .query_visual(&report.id, &page_id, &visual.id, &filter, 0)
        .expect("cross-filtered visual over derived table")
    {
        VisualData::BarChart {
            categories,
            values,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(categories, vec!["Globex"]);
            assert!((values[0].unwrap() - 800.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 8. Derived Tables do NOT count toward the 20-Query Salesforce soft limit
    for i in 3..=20 {
        let res = session
            .create_query(SaveQueryInput {
                org_connection_id: conn_id.clone(),
                name: format!("ExtraQuery{i}"),
                soql: "SELECT Id FROM Account".to_string(),
                max_rows: None,
            })
            .unwrap();
        assert!(
            res.warning.is_none(),
            "20 SOQL Queries + 2 Derived Tables must not trigger 20-Query soft limit"
        );
    }
    assert!(session.data_model_snapshot().query_limit_warning.is_none());

    // 9. Deleting a Derived Table removes it cleanly
    session
        .delete_derived_table(&dt_rollup.definition.id)
        .expect("delete derived table");
    assert_eq!(session.list_derived_tables().len(), 1);
}

#[test]
fn topologically_refreshes_derived_tables_handles_drift_and_persists_in_workbook_and_template() {
    let (mut session, server, cli, org, conn_id, _acc_id, opp_id) = setup_session();
    let opp_soql = "SELECT Id, Name, AccountId, Amount, StageName FROM Opportunity";

    let dt1 = session
        .create_derived_table(SaveDerivedTableInput {
            name: "ClosedDeals".to_string(),
            sql: r#"SELECT "Id", "AccountId", "Amount" FROM "Opportunities" WHERE "StageName" = 'Closed Won'"#.to_string(),
        })
        .unwrap();

    let dt2 = session
        .create_derived_table(SaveDerivedTableInput {
            name: "ClosedTotals".to_string(),
            sql: r#"SELECT COUNT(*) AS DealCount, SUM("Amount") AS TotalAmount FROM "ClosedDeals""#
                .to_string(),
        })
        .unwrap();

    // Update Opportunities upstream to add a new Closed Won deal -> Refresh All re-materializes dt1 then dt2
    server.set_route(
        query_route(opp_soql),
        200,
        json!({
            "totalSize": 4,
            "done": true,
            "records": [
                { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "AccountId": "001A", "Amount": 1000.00, "StageName": "Closed Won" },
                { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "AccountId": "001A", "Amount": 500.00, "StageName": "Closed Won" },
                { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "AccountId": "001B", "Amount": 800.00, "StageName": "Closed Won" },
                { "attributes": { "type": "Opportunity" }, "Id": "0064", "Name": "Deal D", "AccountId": "001B", "Amount": 200.00, "StageName": "Closed Won" }
            ]
        })
        .to_string(),
    );

    let outcome = session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh all");
    assert!(outcome.failures.is_empty());
    assert!(outcome.warnings.is_empty());

    let dt1_preview = session.preview_dataset(&dt1.definition.id, 0, 10).unwrap();
    assert_eq!(dt1_preview.dataset.row_count, 4);
    let dt2_preview = session.preview_dataset(&dt2.definition.id, 0, 10).unwrap();
    assert_eq!(dt2_preview.rows[0][0], json!(4));
    assert_eq!(dt2_preview.rows[0][1], json!("2500.00"));

    // Save .soqlbi Workbook -> reopen offline -> Derived Tables & Parquet caches work identically!
    let wb_path = temp_file("with_derived.soqlbi");
    session
        .save_workbook(Some(&wb_path))
        .expect("save workbook");

    struct OfflineCli;
    impl CliRunner for OfflineCli {
        fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
            Err(CoreError::SfCli("offline".into()))
        }
    }
    let (reopened_wb, _) =
        WorkbookSession::open_workbook(&wb_path, &OfflineCli).expect("reopen workbook offline");
    assert_eq!(reopened_wb.list_derived_tables().len(), 2);
    let offline_dt2 = reopened_wb
        .preview_dataset(&dt2.definition.id, 0, 10)
        .expect("preview derived table offline");
    assert_eq!(offline_dt2.rows[0][1], json!("2500.00"));

    // Export .soqlbit Template -> verify no Parquet entries, empty typed schema hydrated,
    // and remap + Refresh All re-materializes Derived Tables in topological order!
    let tpl_path = temp_file("with_derived.soqlbit");
    session
        .export_template(&tpl_path)
        .expect("export template with derived tables");
    {
        let file = File::open(&tpl_path).unwrap();
        let mut zip = ZipArchive::new(file).unwrap();
        assert_eq!(zip.len(), 1);
        let mut raw = String::new();
        zip.by_name("workbook.json")
            .unwrap()
            .read_to_string(&mut raw)
            .unwrap();
        let manifest: WorkbookManifest = serde_json::from_str(&raw).unwrap();
        assert!(manifest.is_template);
        assert_eq!(manifest.derived_tables.len(), 2);
    }

    let (mut opened_tpl, open_res) =
        WorkbookSession::open_workbook(&tpl_path, &OfflineCli).expect("open template");
    assert!(open_res.is_template);
    assert_eq!(opened_tpl.list_derived_tables().len(), 2);
    let empty_dt2 = opened_tpl
        .preview_dataset(&dt2.definition.id, 0, 10)
        .expect("preview empty template derived table");
    assert_eq!(empty_dt2.dataset.row_count, 0);
    assert_eq!(empty_dt2.rows.len(), 0);
    assert_eq!(empty_dt2.dataset.columns.len(), 2);

    opened_tpl.remap_org_connection(&conn_id, org).unwrap();
    let tpl_refresh = opened_tpl
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh all after template remap");
    assert!(tpl_refresh.failures.is_empty());
    let populated_dt2 = opened_tpl
        .preview_dataset(&dt2.definition.id, 0, 10)
        .expect("derived table populated after template refresh");
    assert_eq!(populated_dt2.rows[0][0], json!(4));
    assert_eq!(populated_dt2.rows[0][1], json!("2500.00"));

    // Non-destructive Schema Drift: update Opportunities Query to drop `StageName` and refresh!
    let dropped_soql = "SELECT Id, Name, AccountId, Amount FROM Opportunity";
    server.set_route(
        query_route(dropped_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [
                { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "AccountId": "001A", "Amount": 1000.00 }
            ]
        })
        .to_string(),
    );
    session
        .update_query(
            &opp_id,
            SaveQueryInput {
                org_connection_id: conn_id,
                name: "Opportunities".to_string(),
                soql: dropped_soql.to_string(),
                max_rows: None,
            },
        )
        .unwrap();

    let drift_outcome = session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh all succeeds non-destructively even if derived table SQL breaks");
    assert!(drift_outcome.failures.is_empty());
    assert!(
        drift_outcome
            .warnings
            .iter()
            .any(|w| w.target_kind == BrokenReferenceKind::DerivedTable
                && w.target_id == dt1.definition.id),
        "expected DerivedTable schema drift warning, got {:?}",
        drift_outcome.warnings
    );

    // Definition is preserved with `last_error` populated, AND downstream dt2 is transitively flagged stale!
    let dts = session.list_derived_tables();
    let broken_dt1 = dts
        .iter()
        .find(|d| d.id == dt1.definition.id)
        .expect("derived table dt1 definition preserved");
    assert!(broken_dt1.last_error.is_some());

    let stale_dt2 = dts
        .iter()
        .find(|d| d.id == dt2.definition.id)
        .expect("derived table dt2 definition preserved");
    assert!(
        stale_dt2
            .last_error
            .as_deref()
            .unwrap_or("")
            .contains("ClosedDeals"),
        "expected transitive stale error on dt2 mentioning ClosedDeals, got {:?}",
        stale_dt2.last_error
    );
    assert!(
        drift_outcome
            .warnings
            .iter()
            .any(|w| w.target_kind == BrokenReferenceKind::DerivedTable
                && w.target_id == dt2.definition.id),
        "expected downstream dt2 to also surface BrokenReferenceKind::DerivedTable warning"
    );

    // Exporting a .soqlbit Template scrubs stale `last_error` from Derived Tables
    let scrubbed_tpl_path = temp_file("scrubbed_errors.soqlbit");
    session
        .export_template(&scrubbed_tpl_path)
        .expect("export template with stale derived tables");
    {
        let file = File::open(&scrubbed_tpl_path).unwrap();
        let mut zip = ZipArchive::new(file).unwrap();
        let mut raw = String::new();
        zip.by_name("workbook.json")
            .unwrap()
            .read_to_string(&mut raw)
            .unwrap();
        let manifest: WorkbookManifest = serde_json::from_str(&raw).unwrap();
        assert!(
            manifest
                .derived_tables
                .iter()
                .all(|d| d.last_error.is_none()),
            "Template export must scrub last_error from Derived Tables"
        );
    }

    let _ = std::fs::remove_file(&wb_path);
    let _ = std::fs::remove_file(&tpl_path);
    let _ = std::fs::remove_file(&scrubbed_tpl_path);
}

#[test]
fn handles_sql_edge_cases_updates_out_of_order_topo_refresh_dt_relationships_and_v1_archives() {
    let (mut session, server, cli, _org, _conn_id, _acc_id, opp_id) = setup_session();
    let opp_soql = "SELECT Id, Name, AccountId, Amount, StageName FROM Opportunity";

    // 1. Trailing comments, trailing semicolon + comment, CTE column lists, and EXTRACT(... FROM ...)
    let dt_edge = session
        .create_derived_table(SaveDerivedTableInput {
            name: "EdgeCases".to_string(),
            sql: r#"
                WITH labeled (acct_id, acct_name, yr) AS (
                    SELECT "Id", "Name", EXTRACT(YEAR FROM DATE '2026-06-15')
                    FROM "Accounts"
                )
                SELECT acct_id, acct_name, yr FROM labeled; -- trailing comment after semicolon
            "#
            .to_string(),
        })
        .expect("edge-case SQL should succeed");
    assert_eq!(dt_edge.summary.row_count, 2);

    // 2. Out-of-declaration-order topological refresh:
    // Create `DtFirst` first, then `DtSecond`, then update `DtFirst` to depend on `DtSecond` (and rename it).
    let dt_first = session
        .create_derived_table(SaveDerivedTableInput {
            name: "DtFirst".to_string(),
            sql: r#"SELECT "Id", "AccountId", "Amount" FROM "Opportunities""#.to_string(),
        })
        .unwrap();
    let dt_second = session
        .create_derived_table(SaveDerivedTableInput {
            name: "DtSecond".to_string(),
            sql: r#"SELECT "Id", "AccountId", "Amount" FROM "Opportunities" WHERE "StageName" = 'Closed Won'"#.to_string(),
        })
        .unwrap();

    // Update + rename DtFirst to depend on DtSecond (declaration order: [DtFirst, DtSecond], topo order: [DtSecond, DtFirst])
    let updated_first = session
        .update_derived_table(
            &dt_first.definition.id,
            SaveDerivedTableInput {
                name: "WonSummary".to_string(),
                sql: r#"SELECT "AccountId", SUM("Amount") AS TotalWon FROM "DtSecond" GROUP BY "AccountId" -- inline comment"#.to_string(),
            },
        )
        .expect("update and rename derived table");
    assert_eq!(updated_first.definition.name, "WonSummary");
    assert_eq!(updated_first.summary.row_count, 2);

    // Comma-join cycle must be rejected (DtSecond -> WonSummary via FROM "Accounts", "WonSummary")
    let comma_cycle = session
        .update_derived_table(
            &dt_second.definition.id,
            SaveDerivedTableInput {
                name: "DtSecond".to_string(),
                sql: r#"SELECT w."AccountId" FROM "Accounts" a, "WonSummary" w"#.to_string(),
            },
        )
        .expect_err("comma-join cycle must fail");
    assert!(matches!(comma_cycle, CoreError::DerivedTableCycle(_)));

    // Single-Dataset refresh (`refresh_dataset`) re-materializes Derived Tables in topological order
    server.set_route(
        query_route(opp_soql),
        200,
        json!({
            "totalSize": 3,
            "done": true,
            "records": [
                { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "AccountId": "001A", "Amount": 2000.00, "StageName": "Closed Won" },
                { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "AccountId": "001A", "Amount": 500.00, "StageName": "Closed Won" },
                { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "AccountId": "001B", "Amount": 800.00, "StageName": "Closed Won" }
            ]
        })
        .to_string(),
    );
    session
        .refresh_dataset(&cli, &opp_id, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("single dataset refresh");

    // Verify refresh_derived_table works directly and WonSummary reflects updated DtSecond (2500 for 001A)
    let refreshed = session
        .refresh_derived_table(&dt_first.definition.id)
        .expect("refresh derived table directly");
    assert_eq!(refreshed.summary.row_count, 2);

    // 3. Derived Table <-> Derived Table Relationship + Visual query
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: dt_edge.definition.id.clone(),
            from_column: "acct_id".to_string(),
            to_dataset_id: dt_first.definition.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect("relationship between two Derived Tables");

    let report = session
        .create_report("DT-to-DT Report".to_string())
        .unwrap();
    let page_id = report.pages[0].id.clone();
    let visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Won Total by Edge Account".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&dt_edge.definition.id, "acct_name")),
                    value_field: Some(FieldRef::new(&dt_first.definition.id, "TotalWon")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &visual.id, &[], 0)
        .expect("query visual joining two derived tables")
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Acme Corp", "Globex"]);
            assert!((values[0].unwrap() - 2500.0).abs() < 1e-6);
            assert!((values[1].unwrap() - 800.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 4. Explicit raw v1 .soqlbi archive without `derivedTables` or `isDerived` opens cleanly
    let v1_path = temp_file("raw_v1.soqlbi");
    {
        let file = File::create(&v1_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("workbook.json", options).unwrap();
        let raw_v1_manifest = json!({
            "formatVersion": 1,
            "orgConnections": [],
            "queries": [],
            "datasets": [
                {
                    "summary": {
                        "id": "legacy-ds",
                        "name": "LegacyAccounts",
                        "orgConnectionId": "org-1",
                        "soql": "SELECT Id FROM Account",
                        "maxRows": 150000,
                        "rowCount": 0,
                        "columns": [
                            { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" }
                        ]
                    },
                    "parquetPath": null
                }
            ],
            "relationships": [],
            "reports": []
        });
        zip.write_all(
            serde_json::to_string_pretty(&raw_v1_manifest)
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
    }

    struct OfflineCli;
    impl CliRunner for OfflineCli {
        fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
            Err(CoreError::SfCli("offline".into()))
        }
    }
    let (v1_session, _) =
        WorkbookSession::open_workbook(&v1_path, &OfflineCli).expect("open raw v1 .soqlbi");
    assert!(v1_session.list_derived_tables().is_empty());
    let _ = std::fs::remove_file(&v1_path);
}
