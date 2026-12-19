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
    Aggregation, CliRunner, CoreError, CrossFilter, DiscoveredSfOrg, FieldRef, FilterDirection,
    GridLayout, OrgAuthStatus, RelationshipInput, SaveQueryInput, SortDirection, VisualConfig,
    VisualData, VisualInput, WorkbookManifest, WorkbookSession, WORKBOOK_FORMAT_VERSION,
};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const SECRET_TOKEN: &str = "SUPER_SECRET_ACCESS_TOKEN_DO_NOT_LEAK_98765";

struct MockServer {
    base_url: String,
}

impl MockServer {
    fn start(initial: HashMap<String, (u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().unwrap();
        let routes_bg = Arc::new(Mutex::new(initial));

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
        }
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
                "result": {
                    "other": entries,
                    "nonScratchOrgs": []
                }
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
                    "accessToken": SECRET_TOKEN,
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
    std::env::temp_dir().join(format!("soql-bi-test-{}-{name}", uuid::Uuid::new_v4()))
}

#[test]
fn saves_and_reopens_soqlbi_archive_without_secrets_and_supports_offline_exploration() {
    let acc_soql = "SELECT Id, Name, IsActive__c FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, Amount FROM Opportunity";
    let empty_soql = "SELECT Id, Name FROM Opportunity WHERE Amount < 0";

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
                    { "name": "IsActive__c", "type": "boolean" }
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
                    { "name": "Amount", "type": "currency", "precision": 18, "scale": 2 }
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
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "IsActive__c": true },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "IsActive__c": false }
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
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "AccountId": "001A", "Amount": 1250.50 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "AccountId": "001A", "Amount": 750.25 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "AccountId": "001B", "Amount": 400.00 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(empty_soql),
        (
            200,
            json!({
                "totalSize": 0,
                "done": true,
                "records": []
            })
            .to_string(),
        ),
    );

    let server = MockServer::start(routes);

    let dev_org = DiscoveredSfOrg {
        alias: Some("dev".to_string()),
        username: "dev@example.com".to_string(),
        org_id: "00D1".to_string(),
        instance_url: server.base_url.clone(),
        api_version: "64.0".to_string(),
        is_sandbox: true,
        connected_status: Some("Connected".to_string()),
    };
    let prod_org = DiscoveredSfOrg {
        alias: Some("prod".to_string()),
        username: "prod@example.com".to_string(),
        org_id: "00D2".to_string(),
        instance_url: server.base_url.clone(),
        api_version: "64.0".to_string(),
        is_sandbox: false,
        connected_status: Some("Connected".to_string()),
    };

    let full_cli = MockCli {
        instance_url: server.base_url.clone(),
        local_orgs: vec![dev_org.clone(), prod_org.clone()],
    };

    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let dev_conn = session.import_org_connection(Some("Dev Org".to_string()), dev_org.clone());
    let prod_conn = session.import_org_connection(Some("Prod Org".to_string()), prod_org.clone());

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: dev_conn.id.clone(),
            name: "Accounts".to_string(),
            soql: acc_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: prod_conn.id.clone(),
            name: "Opportunities".to_string(),
            soql: opp_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let empty_q = session
        .create_query(SaveQueryInput {
            org_connection_id: dev_conn.id.clone(),
            name: "EmptyOpps".to_string(),
            soql: empty_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    for qid in [&acc_q.id, &opp_q.id, &empty_q.id] {
        session
            .refresh_dataset(&full_cli, qid, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap();
    }

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: opp_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();

    let report = session
        .create_report("Pipeline".to_string())
        .expect("create report");
    let page1_id = report.pages[0].id.clone();
    let _page2 = session
        .create_page(&report.id, "Details".to_string())
        .expect("create page2");

    let bar_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                id: None,
                title: "Amount by Account".to_string(),
                layout: GridLayout {
                    col_span: 8,
                    row_span: 1,
                },
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acc_q.id, "Name")),
                    value_field: Some(FieldRef::new(&opp_q.id, "Amount")),
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    let table_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                id: None,
                title: "Deals".to_string(),
                layout: GridLayout {
                    col_span: 4,
                    row_span: 2,
                },
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acc_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_q.id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 20,
                    show_totals: true,
                },
            },
        )
        .unwrap();

    // Save without path on an unsaved Workbook fails cleanly with NoWorkbookPath
    assert!(matches!(
        session.save_workbook(None),
        Err(CoreError::NoWorkbookPath)
    ));

    // Save Workbook to .soqlbi archive
    let archive_path = temp_file("pipeline.soqlbi");
    let saved_status = session
        .save_workbook(Some(&archive_path))
        .expect("save workbook");
    assert!(saved_status.name.ends_with("pipeline.soqlbi"));

    // Inspect ZIP archive directly: valid workbook.json, Parquet caches, ZERO secrets!
    {
        let file = File::open(&archive_path).expect("open saved zip");
        let mut zip = ZipArchive::new(file).expect("valid zip");

        let mut raw_manifest = String::new();
        zip.by_name("workbook.json")
            .expect("workbook.json present")
            .read_to_string(&mut raw_manifest)
            .unwrap();
        assert!(!raw_manifest.contains(SECRET_TOKEN));
        assert!(!raw_manifest.contains("accessToken"));
        assert!(!raw_manifest.contains("refreshToken"));

        let manifest: WorkbookManifest =
            serde_json::from_str(&raw_manifest).expect("manifest parses");
        assert_eq!(manifest.format_version, WORKBOOK_FORMAT_VERSION);
        assert_eq!(manifest.org_connections.len(), 2);
        assert_eq!(manifest.queries.len(), 3);
        assert_eq!(manifest.relationships.len(), 1);
        assert_eq!(manifest.reports.len(), 1);
        assert_eq!(manifest.reports[0].pages.len(), 2);

        // Verify Parquet entries exist and no entry in the archive leaks the token
        let parquet_entries: Vec<String> = manifest
            .datasets
            .iter()
            .filter_map(|d| d.parquet_path.clone())
            .collect();
        assert_eq!(parquet_entries.len(), 3);
        for p in &parquet_entries {
            assert!(zip.by_name(p).is_ok(), "missing parquet entry {p}");
        }
        for i in 0..zip.len() {
            let mut bytes = Vec::new();
            zip.by_index(i).unwrap().read_to_end(&mut bytes).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert!(
                !text.contains(SECRET_TOKEN),
                "secret token leaked in archive entry index {i}"
            );
        }
    }

    // Reopen into a fresh DuckDB session on a colleague's machine where:
    // - Dev Org (00D1) is authenticated under a DIFFERENT username (`colleague@example.com`), AND
    // - Prod Org (00D2) exists in `sf org list` ONLY as disconnected (`RefreshTokenAuthError`) -> must stay Unauthenticated!
    let colleague_dev_org = DiscoveredSfOrg {
        alias: Some("colleague-dev".to_string()),
        username: "colleague@example.com".to_string(),
        org_id: "00D1".to_string(),
        instance_url: server.base_url.clone(),
        api_version: "64.0".to_string(),
        is_sandbox: true,
        connected_status: Some("Connected".to_string()),
    };
    let expired_prod_org = DiscoveredSfOrg {
        connected_status: Some("RefreshTokenAuthError".to_string()),
        ..prod_org.clone()
    };
    let partial_cli = MockCli {
        instance_url: server.base_url.clone(),
        local_orgs: vec![colleague_dev_org, expired_prod_org],
    };
    let (mut reopened, open_result) =
        WorkbookSession::open_workbook(&archive_path, &partial_cli).expect("reopen workbook");
    assert_eq!(open_result.matched_org_count, 1);
    assert_eq!(open_result.unauthenticated_org_count, 1);

    // Exact round-trip equality of Queries, Datasets, Relationships, Reports, Pages, and Visuals
    assert_eq!(reopened.list_queries(), session.list_queries());
    assert_eq!(reopened.list_datasets(), session.list_datasets());
    assert_eq!(reopened.list_relationships(), session.list_relationships());
    assert_eq!(reopened.list_reports(), session.list_reports());

    let reopened_dev = reopened.get_org_connection(&dev_conn.id).unwrap();
    let reopened_prod = reopened.get_org_connection(&prod_conn.id).unwrap();
    assert_eq!(reopened_dev.auth_status, OrgAuthStatus::Authenticated);
    assert_eq!(reopened_dev.username, "colleague@example.com");
    assert_eq!(reopened_prod.auth_status, OrgAuthStatus::Unauthenticated);

    // Also verify opening succeeds offline when `sf` CLI is unavailable (returns Err)
    struct OfflineCli;
    impl CliRunner for OfflineCli {
        fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
            Err(CoreError::SfCli("sf binary not installed".into()))
        }
    }
    let (offline_session, offline_open) =
        WorkbookSession::open_workbook(&archive_path, &OfflineCli)
            .expect("must open cleanly even without sf CLI");
    assert_eq!(offline_open.matched_org_count, 0);
    assert_eq!(offline_open.unauthenticated_org_count, 2);
    assert_eq!(offline_session.list_reports(), session.list_reports());

    // Offline exploration works on unauthenticated Prod Org's cached Dataset AND cross-Dataset Report!
    let preview = reopened
        .preview_dataset(&opp_q.id, 0, 10)
        .expect("offline preview of unauthenticated dataset");
    assert_eq!(preview.rows.len(), 3);
    assert_eq!(preview.rows[0][3], Value::String("1250.50".to_string()));

    // Empty Parquet Dataset hydrated cleanly with 0 rows
    let empty_preview = reopened
        .preview_dataset(&empty_q.id, 0, 10)
        .expect("preview empty dataset");
    assert_eq!(empty_preview.rows.len(), 0);

    // Cross-Dataset Bar Chart + CrossFilter execute 100% offline in hydrated DuckDB
    match reopened
        .query_visual(&report.id, &page1_id, &bar_visual.id, &[], 0)
        .expect("offline cross-dataset bar chart")
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Acme Corp", "Globex"]);
            assert!((values[0].unwrap() - 2000.75).abs() < 1e-6);
            assert!((values[1].unwrap() - 400.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    let filter = vec![CrossFilter {
        source_visual_id: bar_visual.id.clone(),
        field: FieldRef::new(&acc_q.id, "Name"),
        value: Some("Globex".to_string()),
    }];
    match reopened
        .query_visual(&report.id, &page1_id, &table_visual.id, &filter, 0)
        .expect("offline cross-filtered table")
    {
        VisualData::Table {
            rows,
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(total_rows, 1);
            assert_eq!(rows[0][0], Value::String("Globex".to_string()));
            assert_eq!(rows[0][2], Value::String("400.00".to_string()));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // Attempting to refresh unauthenticated Prod Org returns OrgConnectionUnauthenticated
    let refresh_err = reopened
        .refresh_dataset(
            &partial_cli,
            &opp_q.id,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect_err("refresh on unauthenticated org must fail cleanly");
    assert!(matches!(
        refresh_err,
        CoreError::OrgConnectionUnauthenticated { .. }
    ));

    // Refresh All refreshes authenticated Dev Org Queries while reporting Prod Org cleanly as failure
    let batch_outcome = reopened
        .refresh_all_datasets(&partial_cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh all succeeds partially");
    assert_eq!(batch_outcome.refreshed.len(), 2);
    assert_eq!(batch_outcome.failures.len(), 1);
    assert_eq!(batch_outcome.failures[0].dataset_name, "Opportunities");

    // Remapping Prod Org to a locally authenticated org enables Refresh immediately
    let remapped = reopened
        .remap_org_connection(&prod_conn.id, prod_org)
        .expect("remap org");
    assert_eq!(remapped.auth_status, OrgAuthStatus::Authenticated);
    let refreshed_opp = reopened
        .refresh_dataset(
            &full_cli,
            &opp_q.id,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect("refresh works after remap");
    assert_eq!(refreshed_opp.row_count, 3);

    // Save without path overwrites current_workbook_path cleanly
    let re_saved = reopened
        .save_workbook(None)
        .expect("save to current workbook path");
    assert_eq!(re_saved.path, saved_status.path);

    let _ = std::fs::remove_file(&archive_path);
}

#[test]
fn rejects_corrupt_or_path_traversal_workbooks() {
    let cli = MockCli {
        instance_url: "http://127.0.0.1:0".to_string(),
        local_orgs: vec![],
    };

    // 1. Archive missing workbook.json
    let missing_manifest = temp_file("missing.soqlbi");
    {
        let file = File::create(&missing_manifest).unwrap();
        let mut zip = ZipWriter::new(file);
        zip.start_file("other.txt", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"hello").unwrap();
        zip.finish().unwrap();
    }
    assert!(matches!(
        WorkbookSession::open_workbook(&missing_manifest, &cli),
        Err(CoreError::InvalidWorkbook(_))
    ));
    let _ = std::fs::remove_file(&missing_manifest);

    // 2. Zip Slip path traversal in parquetPath
    let traversal = temp_file("traversal.soqlbi");
    {
        let file = File::create(&traversal).unwrap();
        let mut zip = ZipWriter::new(file);
        zip.start_file("workbook.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(
            json!({
                "formatVersion": 1,
                "datasets": [{
                    "summary": {
                        "id": "ds-1",
                        "name": "Evil",
                        "orgConnectionId": "org-1",
                        "soql": "SELECT Id FROM Account",
                        "maxRows": 100,
                        "rowCount": 1,
                        "columns": [{ "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" }]
                    },
                    "parquetPath": "data/../evil.parquet"
                }]
            })
            .to_string()
            .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
    }
    assert!(matches!(
        WorkbookSession::open_workbook(&traversal, &cli),
        Err(CoreError::InvalidWorkbook(_))
    ));
    let _ = std::fs::remove_file(&traversal);

    // 3. Unsupported future formatVersion
    let future_ver = temp_file("future.soqlbi");
    {
        let file = File::create(&future_ver).unwrap();
        let mut zip = ZipWriter::new(file);
        zip.start_file("workbook.json", SimpleFileOptions::default())
            .unwrap();
        zip.write_all(json!({ "formatVersion": 99 }).to_string().as_bytes())
            .unwrap();
        zip.finish().unwrap();
    }
    assert!(matches!(
        WorkbookSession::open_workbook(&future_ver, &cli),
        Err(CoreError::InvalidWorkbook(_))
    ));
    let _ = std::fs::remove_file(&future_ver);
}
