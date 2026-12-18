use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, CliRunner, CoreError, DiscoveredSfOrg, GridLayout,
    SaveQueryInput, SortDirection, VisualConfig, VisualData, VisualInput, WorkbookSession,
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

struct MockServer {
    base_url: String,
    routes: Arc<Mutex<HashMap<String, (u16, String)>>>,
    shutdown: Arc<AtomicBool>,
}

impl MockServer {
    fn start(routes: HashMap<String, (u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        listener.set_nonblocking(true).expect("nonblocking");
        let routes = Arc::new(Mutex::new(routes));
        let routes_clone = Arc::clone(&routes);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_clone = Arc::clone(&shutdown);

        thread::spawn(move || {
            while !shutdown_clone.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).ok();
                        let mut reader = BufReader::new(&stream);
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_err() {
                            continue;
                        }
                        let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                        loop {
                            let mut h = String::new();
                            if reader.read_line(&mut h).is_err() || h.trim().is_empty() {
                                break;
                            }
                        }
                        let (status, body) = routes_clone
                            .lock()
                            .unwrap()
                            .get(&path)
                            .cloned()
                            .unwrap_or((404, r#"[{"message":"not found"}]"#.to_string()));
                        let status_text = if status == 200 { "OK" } else { "Not Found" };
                        let resp = format!(
                            "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            routes,
            shutdown,
        }
    }

    fn set_route(&self, path: String, status: u16, body: String) {
        self.routes.lock().unwrap().insert(path, (status, body));
    }
}

impl Drop for MockServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }
}

struct MockCli {
    instance_url: String,
}

impl CliRunner for MockCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        match args {
            ["org", "display", "-o", _, "--json"] => Ok(json!({
                "status": 0,
                "result": {
                    "accessToken": "tok-123",
                    "instanceUrl": self.instance_url,
                    "apiVersion": "64.0"
                }
            })
            .to_string()),
            other => Err(CoreError::SfCli(format!("unexpected: {other:?}"))),
        }
    }
}

#[test]
fn executes_table_and_bar_chart_visuals_and_surfaces_visual_schema_drift() {
    let soql = "SELECT Id, Name, StageName, Amount FROM Opportunity";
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
                    { "name": "StageName", "type": "picklist" },
                    { "name": "Amount", "type": "currency", "precision": 18, "scale": 2 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(soql),
        (
            200,
            json!({
                "totalSize": 4,
                "done": true,
                "records": [
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "StageName": "Closed Won", "Amount": 1000.00 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "StageName": "Closed Won", "Amount": 2500.50 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "StageName": "Prospecting", "Amount": 400.00 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0064", "Name": "Deal D", "StageName": null, "Amount": 100.00 }
                ]
            })
            .to_string(),
        ),
    );

    let server = MockServer::start(routes);
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let org_id = session
        .import_org_connection(
            Some("Dev".to_string()),
            DiscoveredSfOrg {
                alias: Some("my-dev".to_string()),
                username: "analyst@example.com".to_string(),
                org_id: "00D1".to_string(),
                instance_url: server.base_url.clone(),
                api_version: "64.0".to_string(),
                is_sandbox: false,
                connected_status: Some("Connected".to_string()),
            },
        )
        .id;

    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunities".to_string(),
            soql: soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    session
        .refresh_dataset(&cli, &opp_q.id, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

    // Create Report with default Page 1 + second Page
    let report = session
        .create_report("Pipeline Review".to_string())
        .expect("create report");
    let page1_id = report.pages[0].id.clone();
    let page2 = session
        .create_page(&report.id, "Details".to_string())
        .expect("create page");
    assert_eq!(session.list_reports()[0].pages.len(), 2);

    // Table Visual sorted by Amount DESC, page_size 2
    let table_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                id: None,
                title: "Top Deals".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::Table {
                    dataset_id: opp_q.id.clone(),
                    columns: vec!["Name".to_string(), "Amount".to_string()],
                    sort_by: Some("Amount".to_string()),
                    sort_direction: SortDirection::Desc,
                    page_size: 2,
                },
            },
        )
        .expect("save table visual");

    let table_page1 = session
        .query_visual(&report.id, &page1_id, &table_visual.id, 0)
        .expect("query table page 1");
    match table_page1 {
        VisualData::Table {
            columns,
            rows,
            total_rows,
            ..
        } => {
            assert_eq!(total_rows, 4);
            assert_eq!(columns.len(), 2);
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0][0], Value::String("Deal B".to_string()));
            assert_eq!(rows[0][1], Value::String("2500.50".to_string()));
            assert_eq!(rows[1][0], Value::String("Deal A".to_string()));
        }
        other => panic!("expected Table data, got {other:?}"),
    }

    // Bar Chart Visual: SUM(Amount) by StageName
    let bar_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                id: None,
                title: "Revenue by Stage".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::BarChart {
                    dataset_id: opp_q.id.clone(),
                    dimension: "StageName".to_string(),
                    measure_column: "Amount".to_string(),
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .expect("save bar visual");

    let sum_data = session
        .query_visual(&report.id, &page1_id, &bar_visual.id, 0)
        .expect("query sum bar chart");
    match sum_data {
        VisualData::BarChart {
            value_label,
            categories,
            values,
            ..
        } => {
            assert_eq!(value_label, "SUM(Amount)");
            assert_eq!(categories, vec!["Closed Won", "Prospecting", "(Blank)"]);
            assert!((values[0] - 3500.50).abs() < 1e-6);
            assert!((values[1] - 400.0).abs() < 1e-6);
            assert!((values[2] - 100.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart data, got {other:?}"),
    }

    // Verify COUNT, AVG, MIN, MAX aggregations too
    for (agg, expected_top) in [
        (Aggregation::Count, 2.0),
        (Aggregation::Avg, 1750.25),
        (Aggregation::Min, 1000.0),
        (Aggregation::Max, 2500.5),
    ] {
        session
            .save_visual(
                &report.id,
                &page1_id,
                VisualInput {
                    id: Some(bar_visual.id.clone()),
                    title: "Revenue by Stage".to_string(),
                    layout: GridLayout {
                        col_span: 6,
                        row_span: 1,
                    },
                    config: VisualConfig::BarChart {
                        dataset_id: opp_q.id.clone(),
                        dimension: "StageName".to_string(),
                        measure_column: "Amount".to_string(),
                        aggregation: agg,
                        sort_direction: SortDirection::Desc,
                        limit: 10,
                    },
                },
            )
            .unwrap();
        let data = session
            .query_visual(&report.id, &page1_id, &bar_visual.id, 0)
            .unwrap();
        match data {
            VisualData::BarChart {
                categories, values, ..
            } => {
                assert_eq!(categories[0], "Closed Won");
                assert!(
                    (values[0] - expected_top).abs() < 1e-6,
                    "agg {agg:?}: expected {expected_top}, got {}",
                    values[0]
                );
            }
            _ => unreachable!(),
        }
    }

    // Reorder visuals
    let reordered = session
        .reorder_visuals(
            &report.id,
            &page1_id,
            vec![bar_visual.id.clone(), table_visual.id.clone()],
        )
        .expect("reorder visuals");
    assert_eq!(reordered.visuals[0].id, bar_visual.id);

    // Schema drift: refresh Opportunities without Amount -> Visuals stay intact, warning surfaced, query returns VisualColumnMissing
    let drifted_soql = "SELECT Id, Name, StageName FROM Opportunity";
    server.set_route(
        query_route(drifted_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [{ "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "StageName": "Closed Won" }]
        })
        .to_string(),
    );
    session
        .update_query(
            &opp_q.id,
            SaveQueryInput {
                org_connection_id: org_id,
                name: "Opportunities".to_string(),
                soql: drifted_soql.to_string(),
                max_rows: None,
            },
        )
        .unwrap();
    session
        .refresh_dataset(&cli, &opp_q.id, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

    let warnings = session.data_model_snapshot().warnings;
    assert_eq!(
        warnings.len(),
        2,
        "both table and bar visual should warn on missing Amount"
    );
    assert!(warnings
        .iter()
        .all(|w| w.target_kind == BrokenReferenceKind::Visual && w.missing_column == "Amount"));

    let err = session
        .query_visual(&report.id, &page1_id, &bar_visual.id, 0)
        .expect_err("querying drifted visual must return clean column-missing error");
    assert!(matches!(err, CoreError::VisualColumnMissing { .. }));

    // Delete page2 and visual cleanly
    session
        .delete_page(&report.id, &page2.id)
        .expect("delete page2");
    session
        .delete_visual(&report.id, &page1_id, &table_visual.id)
        .expect("delete visual");
}
