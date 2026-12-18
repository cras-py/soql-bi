use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use soql_bi_core::{
    CliRunner, CoreError, DiscoveredSfOrg, QueryProgress, QueryRequest, WorkbookSession,
    DEFAULT_MAX_ROWS,
};

const QUERY_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

fn query_route(soql: &str) -> String {
    format!(
        "/services/data/v64.0/query?q={}",
        utf8_percent_encode(soql, QUERY_ENCODE_SET)
    )
}

struct MockSalesforceServer {
    base_url: String,
    requested_paths: Arc<Mutex<Vec<String>>>,
    shutdown: Arc<AtomicBool>,
}

impl MockSalesforceServer {
    fn start(routes: HashMap<String, (u16, String)>, expected_token: &'static str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().expect("local addr");
        listener
            .set_nonblocking(true)
            .expect("set nonblocking listener");

        let requested_paths = Arc::new(Mutex::new(Vec::new()));
        let paths_clone = Arc::clone(&requested_paths);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_clone = Arc::clone(&shutdown);

        thread::spawn(move || {
            while !shutdown_clone.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).ok();
                        let mut reader = BufReader::new(&stream);
                        let mut request_line = String::new();
                        if reader.read_line(&mut request_line).is_err() {
                            continue;
                        }

                        let path = request_line
                            .split_whitespace()
                            .nth(1)
                            .unwrap_or("/")
                            .to_string();

                        let mut auth_header = None;
                        loop {
                            let mut header = String::new();
                            if reader.read_line(&mut header).is_err() || header.trim().is_empty() {
                                break;
                            }
                            if let Some((k, v)) = header.split_once(':') {
                                if k.eq_ignore_ascii_case("authorization") {
                                    auth_header = Some(v.trim().to_string());
                                }
                            }
                        }

                        paths_clone.lock().unwrap().push(path.clone());

                        let expected = format!("Bearer {expected_token}");
                        let (status, body) = if auth_header.as_deref() != Some(expected.as_str()) {
                            (
                                401,
                                r#"[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]"#
                                    .to_string(),
                            )
                        } else if let Some(resp) = routes.get(&path) {
                            resp.clone()
                        } else {
                            (
                                404,
                                format!(
                                    r#"[{{"message":"Not found: {path}","errorCode":"NOT_FOUND"}}]"#
                                ),
                            )
                        };

                        let status_text = match status {
                            200 => "OK",
                            401 => "Unauthorized",
                            _ => "Not Found",
                        };
                        let response = format!(
                            "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(response.as_bytes());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            requested_paths,
            shutdown,
        }
    }

    fn paths(&self) -> Vec<String> {
        self.requested_paths.lock().unwrap().clone()
    }
}

impl Drop for MockSalesforceServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }
}

struct MockAuthCli {
    instance_url: String,
    token: String,
    redacted_display: bool,
}

impl CliRunner for MockAuthCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        match args {
            ["org", "display", "-o", _, "--json"] => {
                let token_val = if self.redacted_display {
                    "[REDACTED] Use 'sf org auth show-access-token' to view"
                } else {
                    self.token.as_str()
                };
                Ok(json!({
                    "status": 0,
                    "result": {
                        "accessToken": token_val,
                        "instanceUrl": self.instance_url,
                        "apiVersion": "64.0"
                    }
                })
                .to_string())
            }
            ["org", "auth", "show-access-token", "-o", _, "--json"] => Ok(json!({
                "status": 0,
                "result": {
                    "accessToken": self.token
                }
            })
            .to_string()),
            other => Err(CoreError::SfCli(format!("unexpected sf args: {other:?}"))),
        }
    }
}

fn setup_harness(
    routes: HashMap<String, (u16, String)>,
    token: &'static str,
    redacted_display: bool,
) -> (MockSalesforceServer, MockAuthCli, WorkbookSession, String) {
    let server = MockSalesforceServer::start(routes, token);
    let cli = MockAuthCli {
        instance_url: server.base_url.clone(),
        token: token.to_string(),
        redacted_display,
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let conn = session.import_org_connection(
        Some("Dev Org".to_string()),
        DiscoveredSfOrg {
            alias: Some("my-dev".to_string()),
            username: "analyst@example.com".to_string(),
            org_id: "00D000000000001AAA".to_string(),
            instance_url: server.base_url.clone(),
            api_version: "64.0".to_string(),
            is_sandbox: false,
            connected_status: Some("Connected".to_string()),
        },
    );
    (server, cli, session, conn.id)
}

#[test]
fn executes_paginated_query_flattens_parent_lookups_types_from_describe_and_previews() {
    let soql = "SELECT Id, Name, Amount, UnitPrice__c, ZeroPrecCurrency__c, CloseDate, CreatedDate, IsWon, EmployeeCount__c, Probability, Account.Name, Account.Owner.Name FROM Opportunity";

    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects/Opportunity/describe".to_string(),
        (
            200,
            json!({
                "name": "Opportunity",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" },
                    { "name": "Amount", "type": "currency", "precision": 18, "scale": 2 },
                    { "name": "UnitPrice__c", "type": "currency", "precision": 16, "scale": 4 },
                    { "name": "ZeroPrecCurrency__c", "type": "currency", "precision": 0, "scale": 2 },
                    { "name": "CloseDate", "type": "date" },
                    { "name": "CreatedDate", "type": "datetime" },
                    { "name": "IsWon", "type": "boolean" },
                    { "name": "EmployeeCount__c", "type": "int" },
                    { "name": "Probability", "type": "percent" },
                    { "name": "AccountId", "type": "reference", "relationshipName": "Account", "referenceTo": ["Account"] }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Account/describe".to_string(),
        (
            200,
            json!({
                "name": "Account",
                "fields": [
                    { "name": "Name", "type": "string" },
                    { "name": "OwnerId", "type": "reference", "relationshipName": "Owner", "referenceTo": ["User"] }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/User/describe".to_string(),
        (
            200,
            json!({
                "name": "User",
                "fields": [{ "name": "Name", "type": "string" }]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(soql),
        (
            200,
            json!({
                "totalSize": 3,
                "done": false,
                "nextRecordsUrl": "/services/data/v64.0/query/01gNEXT-2000",
                "records": [
                    {
                        "attributes": { "type": "Opportunity", "url": "/opp/1" },
                        "Id": "006000000000001",
                        "Name": "Enterprise Expansion",
                        "Amount": 12500.50,
                        "UnitPrice__c": 19.1234,
                        "ZeroPrecCurrency__c": 420.50,
                        "CloseDate": "2026-06-30",
                        "CreatedDate": "2026-01-15T12:34:56.000+0000",
                        "IsWon": true,
                        "EmployeeCount__c": 250,
                        "Probability": 75.5,
                        "Account": {
                            "attributes": { "type": "Account", "url": "/acc/1" },
                            "Name": "Acme Corp",
                            "Owner": {
                                "attributes": { "type": "User", "url": "/usr/1" },
                                "Name": "Jane Doe"
                            }
                        }
                    },
                    {
                        "attributes": { "type": "Opportunity", "url": "/opp/2" },
                        "Id": "006000000000002",
                        "Name": "Orphan Deal",
                        "Amount": null,
                        "UnitPrice__c": 0.5,
                        "ZeroPrecCurrency__c": 10.00,
                        "CloseDate": "2026-07-01",
                        "CreatedDate": "2026-02-01T08:00:00.000+0000",
                        "IsWon": false,
                        "EmployeeCount__c": 10,
                        "Probability": 20.0,
                        "Account": null
                    }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/query/01gNEXT-2000".to_string(),
        (
            200,
            json!({
                "totalSize": 3,
                "done": true,
                "records": [
                    {
                        "attributes": { "type": "Opportunity", "url": "/opp/3" },
                        "Id": "006000000000003",
                        "Name": "Renewal",
                        "Amount": 5000.00,
                        "UnitPrice__c": 10.0,
                        "ZeroPrecCurrency__c": 99.95,
                        "CloseDate": "2026-08-15",
                        "CreatedDate": "2026-03-10T15:00:00.000+0000",
                        "IsWon": true,
                        "EmployeeCount__c": 100,
                        "Probability": 100.0,
                        "Account": {
                            "attributes": { "type": "Account", "url": "/acc/2" },
                            "Name": "Globex",
                            "Owner": {
                                "attributes": { "type": "User", "url": "/usr/2" },
                                "Name": "Bob Smith"
                            }
                        }
                    }
                ]
            })
            .to_string(),
        ),
    );

    let (_server, cli, mut session, org_connection_id) =
        setup_harness(routes, "live-token-123", true);

    let mut progress_events: Vec<QueryProgress> = Vec::new();
    let summary = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id,
                dataset_name: "Open Opportunities".to_string(),
                soql: soql.to_string(),
                max_rows: Some(25_000),
            },
            Arc::new(AtomicBool::new(false)),
            |p| progress_events.push(p),
        )
        .expect("query should succeed");

    assert_eq!(summary.name, "Open Opportunities");
    assert_eq!(summary.row_count, 3);
    assert_eq!(summary.max_rows, 25_000);
    assert!(progress_events.len() >= 2);
    assert_eq!(progress_events.last().unwrap().rows_fetched, 3);
    assert!(progress_events.last().unwrap().done);

    let col_type = |name: &str| {
        summary
            .columns
            .iter()
            .find(|c| c.name == name)
            .map(|c| c.duckdb_type.as_str())
    };
    assert_eq!(col_type("Amount"), Some("DECIMAL(18,2)"));
    assert_eq!(col_type("UnitPrice__c"), Some("DECIMAL(16,4)"));
    assert_eq!(
        col_type("ZeroPrecCurrency__c"),
        Some("DECIMAL(18,2)"),
        "precision 0 should fall back to 18 instead of clamping to 1"
    );
    assert_eq!(col_type("CloseDate"), Some("DATE"));
    assert_eq!(col_type("CreatedDate"), Some("TIMESTAMPTZ"));
    assert_eq!(col_type("IsWon"), Some("BOOLEAN"));
    assert_eq!(col_type("EmployeeCount__c"), Some("BIGINT"));
    assert_eq!(col_type("Probability"), Some("DOUBLE"));
    assert_eq!(col_type("Account.Name"), Some("VARCHAR"));
    assert_eq!(col_type("Account.Owner.Name"), Some("VARCHAR"));
    assert!(
        col_type("Account").is_none(),
        "bare parent object column must not exist"
    );
    assert!(
        col_type("attributes").is_none(),
        "Salesforce attributes must be stripped"
    );

    let preview = session
        .preview_dataset(&summary.id, 0, 2)
        .expect("preview should succeed");
    assert_eq!(preview.rows.len(), 2);
    assert_eq!(preview.dataset.row_count, 3);

    let acct_idx = summary
        .columns
        .iter()
        .position(|c| c.name == "Account.Name")
        .unwrap();
    let owner_idx = summary
        .columns
        .iter()
        .position(|c| c.name == "Account.Owner.Name")
        .unwrap();
    assert_eq!(
        preview.rows[0][acct_idx],
        Value::String("Acme Corp".to_string())
    );
    assert_eq!(
        preview.rows[0][owner_idx],
        Value::String("Jane Doe".to_string())
    );
    assert_eq!(preview.rows[1][acct_idx], Value::Null);

    let page2 = session
        .preview_dataset(&summary.id, 2, 2)
        .expect("second preview page");
    assert_eq!(page2.rows.len(), 1);
    assert_eq!(page2.rows[0][acct_idx], Value::String("Globex".to_string()));
}

#[test]
fn infers_types_for_aggregates_and_preserves_dot_columns_when_all_parents_are_null() {
    let agg_soql = "SELECT StageName, COUNT(Id) deal_count, SUM(Amount) total_amt, MAX(CloseDate) max_close, MIN(SubjectNote) note_sample FROM Opportunity GROUP BY StageName";
    let all_null_parent_soql = "SELECT Id, Account.Name, Account.Owner.Name FROM Opportunity";

    let mut routes = HashMap::new();
    // Intentionally omit Describe for Opportunity so value inference runs on all aggregate columns
    routes.insert(
        query_route(agg_soql),
        (
            200,
            json!({
                "totalSize": 1,
                "done": true,
                "records": [{
                    "attributes": { "type": "AggregateResult" },
                    "StageName": "Closed Won",
                    "deal_count": 12,
                    "total_amt": 45000.75,
                    "max_close": "2026-12-31",
                    "note_sample": "2026-01-15 Call with Acme"
                }]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(all_null_parent_soql),
        (
            200,
            json!({
                "totalSize": 1,
                "done": true,
                "records": [{
                    "attributes": { "type": "Opportunity" },
                    "Id": "006NULL",
                    "Account": null
                }]
            })
            .to_string(),
        ),
    );

    let (_server, cli, mut session, org_connection_id) = setup_harness(routes, "tok", false);

    let agg_summary = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id: org_connection_id.clone(),
                dataset_name: "Pipeline Summary".to_string(),
                soql: agg_soql.to_string(),
                max_rows: None,
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect("aggregate query should succeed with value inference");

    assert_eq!(agg_summary.max_rows, DEFAULT_MAX_ROWS);
    fn col_type<'a>(summary: &'a soql_bi_core::DatasetSummary, name: &str) -> Option<&'a str> {
        summary
            .columns
            .iter()
            .find(|c| c.name == name)
            .map(|c| c.duckdb_type.as_str())
    }
    assert_eq!(col_type(&agg_summary, "deal_count"), Some("BIGINT"));
    assert_eq!(col_type(&agg_summary, "total_amt"), Some("DOUBLE"));
    assert_eq!(col_type(&agg_summary, "max_close"), Some("DATE"));
    assert_eq!(
        col_type(&agg_summary, "note_sample"),
        Some("VARCHAR"),
        "free-text starting with YYYY-MM-DD must not be misclassified as TIMESTAMPTZ"
    );

    let null_parent_summary = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id,
                dataset_name: "Null Parents".to_string(),
                soql: all_null_parent_soql.to_string(),
                max_rows: None,
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect("all-null parent query should succeed");

    let col_names: Vec<&str> = null_parent_summary
        .columns
        .iter()
        .map(|c| c.name.as_str())
        .collect();
    assert_eq!(col_names, vec!["Id", "Account.Name", "Account.Owner.Name"]);
}

#[test]
fn rejects_child_subqueries_and_non_select_statements_but_allows_where_semi_joins() {
    let soql_semi = "SELECT Id, Name FROM Account WHERE Id IN (SELECT AccountId FROM Contact)";
    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects/Account/describe".to_string(),
        (
            200,
            json!({
                "name": "Account",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(soql_semi),
        (
            200,
            json!({
                "totalSize": 1,
                "done": true,
                "records": [{ "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme" }]
            })
            .to_string(),
        ),
    );

    let (_server, cli, mut session, org_connection_id) = setup_harness(routes, "tok", false);

    let child_err = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id: org_connection_id.clone(),
                dataset_name: "Bad".to_string(),
                soql: "SELECT Id, (SELECT Id FROM Contacts) FROM Account".to_string(),
                max_rows: None,
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect_err("child subquery must fail");
    assert!(matches!(child_err, CoreError::ChildSubqueryNotSupported));

    let write_err = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id: org_connection_id.clone(),
                dataset_name: "WriteAttempt".to_string(),
                soql: "DELETE FROM Account".to_string(),
                max_rows: None,
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect_err("non-SELECT must fail");
    assert!(matches!(write_err, CoreError::InvalidSoql(_)));

    let semi_ok = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id,
                dataset_name: "Accounts With Contacts".to_string(),
                soql: soql_semi.to_string(),
                max_rows: None,
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect("WHERE IN semi-join should be allowed");
    assert_eq!(semi_ok.row_count, 1);
}

#[test]
fn enforces_row_cap_and_mid_flight_cancellation_including_single_page() {
    assert_eq!(DEFAULT_MAX_ROWS, 150_000);

    let multi_soql = "SELECT Id FROM Account";
    let single_soql = "SELECT Id FROM Contact";

    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects/Account/describe".to_string(),
        (
            200,
            json!({ "name": "Account", "fields": [{ "name": "Id", "type": "id" }] }).to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Contact/describe".to_string(),
        (
            200,
            json!({ "name": "Contact", "fields": [{ "name": "Id", "type": "id" }] }).to_string(),
        ),
    );
    routes.insert(
        query_route(multi_soql),
        (
            200,
            json!({
                "totalSize": 3,
                "done": false,
                "nextRecordsUrl": "/services/data/v64.0/query/page2",
                "records": [
                    { "attributes": { "type": "Account" }, "Id": "0011" },
                    { "attributes": { "type": "Account" }, "Id": "0012" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/query/page2".to_string(),
        (
            200,
            json!({
                "totalSize": 3,
                "done": true,
                "records": [{ "attributes": { "type": "Account" }, "Id": "0013" }]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(single_soql),
        (
            200,
            json!({
                "totalSize": 1,
                "done": true,
                "records": [{ "attributes": { "type": "Contact" }, "Id": "0031" }]
            })
            .to_string(),
        ),
    );

    let (server, cli, mut session, org_connection_id) = setup_harness(routes, "tok", false);

    // 1. Cap exceeded when page 1 hits 2 rows with done=false
    let cap_err = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id: org_connection_id.clone(),
                dataset_name: "Capped".to_string(),
                soql: multi_soql.to_string(),
                max_rows: Some(2),
            },
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .expect_err("row cap should halt cleanly");
    assert!(matches!(
        cap_err,
        CoreError::RowLimitExceeded { limit: 2, .. }
    ));

    // 2. Mid-flight cancel after page 1 prevents fetching page 2
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_in_cb = Arc::clone(&cancel);
    let cancel_err = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id: org_connection_id.clone(),
                dataset_name: "Cancelled".to_string(),
                soql: multi_soql.to_string(),
                max_rows: Some(100),
            },
            cancel,
            move |p| {
                if p.page == 1 {
                    cancel_in_cb.store(true, Ordering::SeqCst);
                }
            },
        )
        .expect_err("cancelled query should halt");
    assert!(matches!(cancel_err, CoreError::Cancelled));
    assert!(
        !server.paths().iter().any(|p| p.ends_with("/page2")),
        "page 2 must not be fetched after cancellation"
    );

    // 3. Cancel triggered on a single-page (done=true) query halts before Describe/commit
    let single_cancel = Arc::new(AtomicBool::new(false));
    let single_cancel_cb = Arc::clone(&single_cancel);
    let single_err = session
        .execute_query(
            &cli,
            QueryRequest {
                query_id: None,
                org_connection_id,
                dataset_name: "CancelledSingle".to_string(),
                soql: single_soql.to_string(),
                max_rows: Some(100),
            },
            single_cancel,
            move |_| {
                single_cancel_cb.store(true, Ordering::SeqCst);
            },
        )
        .expect_err("single-page cancel must halt before commit");
    assert!(matches!(single_err, CoreError::Cancelled));
    assert!(
        session.list_datasets().is_empty(),
        "cancelled dataset must not be stored"
    );
    assert!(
        !server
            .paths()
            .iter()
            .any(|p| p.contains("/Contact/describe")),
        "Describe must not run after single-page cancellation"
    );
}
