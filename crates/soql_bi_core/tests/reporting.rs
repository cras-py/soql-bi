use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::{json, Value};
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, CrossFilter,
    DiscoveredSfOrg, FieldRef, FilterDirection, GridLayout, NumberFormat, RelationshipInput,
    SaveQueryInput, SortDirection, ValueField, VisualConfig, VisualData, VisualInput,
    WorkbookSession,
};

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
}

impl CliRunner for MockCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        if args.contains(&"display") {
            return Ok(json!({
                "status": 0,
                "result": {
                    "id": "00D1",
                    "username": "analyst@example.com",
                    "instanceUrl": self.instance_url,
                    "accessToken": "tok-123",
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

fn import_dev_org(session: &mut WorkbookSession, base_url: &str) -> String {
    session
        .import_org_connection(
            Some("Dev".to_string()),
            DiscoveredSfOrg {
                alias: Some("my-dev".to_string()),
                username: "analyst@example.com".to_string(),
                org_id: "00D1".to_string(),
                instance_url: base_url.to_string(),
                api_version: "64.0".to_string(),
                is_sandbox: false,
                connected_status: Some("Connected".to_string()),
            },
        )
        .id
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
                "totalSize": 5,
                "done": true,
                "records": [
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Deal A", "StageName": "Closed Won", "Amount": 1000.00 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Deal B", "StageName": "Closed Won", "Amount": 2500.50 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Deal C", "StageName": "Prospecting", "Amount": 400.00 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0064", "Name": "Deal D", "StageName": null, "Amount": 100.00 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0065", "Name": "Deal E", "StageName": "Pending", "Amount": null }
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
    let org_id = import_dev_org(&mut session, &server.base_url);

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

    // Blank Visual returns VisualData::Incomplete rather than crashing
    let blank_bar = session
        .save_visual(
            &report.id,
            &page2.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Draft Bar Chart".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: None,
                    value_field: None,
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .expect("save draft bar");
    assert!(matches!(
        session
            .query_visual(&report.id, &page2.id, &blank_bar.id, &[], 0)
            .unwrap(),
        VisualData::Incomplete { .. }
    ));

    // Table Visual sorted by Amount DESC, page_size 2
    let table_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Top Deals".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_q.id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 2,
                    show_totals: false,
                },
            },
        )
        .expect("save table visual");

    let table_page1 = session
        .query_visual(&report.id, &page1_id, &table_visual.id, &[], 0)
        .expect("query table page 1");
    match table_page1 {
        VisualData::Table {
            columns,
            rows,
            total_rows,
            offset,
            ..
        } => {
            assert_eq!(total_rows, 5);
            assert_eq!(offset, 0);
            assert_eq!(columns.len(), 2);
            assert_eq!(columns[0].label, "Name");
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0][0], Value::String("Deal B".to_string()));
            assert_eq!(rows[0][1], Value::String("2500.50".to_string()));
            assert_eq!(rows[1][0], Value::String("Deal A".to_string()));
        }
        other => panic!("expected Table data, got {other:?}"),
    }

    // Table pagination (offset > 0) + NULLS LAST verification
    match session
        .query_visual(&report.id, &page1_id, &table_visual.id, &[], 2)
        .unwrap()
    {
        VisualData::Table { rows, offset, .. } => {
            assert_eq!(offset, 2);
            assert_eq!(rows[0][0], Value::String("Deal C".to_string()));
            assert_eq!(rows[1][0], Value::String("Deal D".to_string()));
        }
        other => panic!("expected Table data, got {other:?}"),
    }
    match session
        .query_visual(&report.id, &page1_id, &table_visual.id, &[], 4)
        .unwrap()
    {
        VisualData::Table { rows, .. } => {
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0][0], Value::String("Deal E".to_string()));
            assert_eq!(rows[0][1], Value::Null);
        }
        other => panic!("expected Table data, got {other:?}"),
    }

    // Bar Chart Visual: SUM(Amount) by StageName (including NULL aggregate -> None, NULLS LAST)
    let bar_visual = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Revenue by Stage".to_string(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&opp_q.id, "StageName")),
                    value_field: Some(FieldRef::new(&opp_q.id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .expect("save bar visual");

    match session
        .query_visual(&report.id, &page1_id, &bar_visual.id, &[], 0)
        .unwrap()
    {
        VisualData::BarChart {
            value_label,
            categories,
            values,
            ..
        } => {
            assert_eq!(value_label, "SUM(Amount)");
            assert_eq!(
                categories,
                vec!["Closed Won", "Prospecting", "(Blank)", "Pending"]
            );
            assert!((values[0].unwrap() - 3500.50).abs() < 1e-6);
            assert!((values[1].unwrap() - 400.0).abs() < 1e-6);
            assert!((values[2].unwrap() - 100.0).abs() < 1e-6);
            assert_eq!(values[3], None);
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
                    filters: None,
                    id: Some(bar_visual.id.clone()),
                    title: "Revenue by Stage".to_string(),
                    layout: GridLayout {
                        col_span: 6,
                        row_span: 1,
                    },
                    config: VisualConfig::BarChart {
                        dimension: Some(FieldRef::new(&opp_q.id, "StageName")),
                        value_field: Some(FieldRef::new(&opp_q.id, "Amount")),
                        measure_id: None,
                        aggregation: agg,
                        sort_direction: SortDirection::Desc,
                        limit: 10,
                    },
                },
            )
            .unwrap();
        match session
            .query_visual(&report.id, &page1_id, &bar_visual.id, &[], 0)
            .unwrap()
        {
            VisualData::BarChart {
                categories, values, ..
            } => {
                assert_eq!(categories[0], "Closed Won");
                assert!((values[0].unwrap() - expected_top).abs() < 1e-6);
            }
            _ => unreachable!(),
        }
    }

    // Querying SUM on non-numeric VARCHAR returns InvalidVisual error
    let bad_sum = session
        .save_visual(
            &report.id,
            &page2.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Bad Sum".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&opp_q.id, "StageName")),
                    value_field: Some(FieldRef::new(&opp_q.id, "Name")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 5,
                },
            },
        )
        .unwrap();
    assert!(matches!(
        session.query_visual(&report.id, &page2.id, &bad_sum.id, &[], 0),
        Err(CoreError::InvalidVisual(_))
    ));

    // Reorder visuals
    let reordered = session
        .reorder_visuals(
            &report.id,
            &page1_id,
            vec![bar_visual.id.clone(), table_visual.id.clone()],
        )
        .expect("reorder visuals");
    assert_eq!(reordered.visuals[0].id, bar_visual.id);

    // Schema drift: refresh Opportunities without Amount -> warnings surfaced + VisualColumnMissing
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
    assert_eq!(warnings.len(), 2);
    assert!(warnings
        .iter()
        .all(|w| w.target_kind == BrokenReferenceKind::Visual && w.missing_column == "Amount"));

    assert!(matches!(
        session.query_visual(&report.id, &page1_id, &bar_visual.id, &[], 0),
        Err(CoreError::VisualColumnMissing { .. })
    ));
    assert!(matches!(
        session.query_visual(&report.id, &page1_id, &table_visual.id, &[], 0),
        Err(CoreError::VisualColumnMissing { .. })
    ));

    // Page & Report deletion constraints
    session
        .delete_page(&report.id, &page2.id)
        .expect("delete page2");
    assert!(matches!(
        session.delete_page(&report.id, &page1_id),
        Err(CoreError::InvalidPage(_))
    ));
    session
        .delete_visual(&report.id, &page1_id, &table_visual.id)
        .expect("delete visual");
    session.delete_report(&report.id).expect("delete report");
    assert!(session.list_reports().is_empty());
}

#[test]
fn executes_multi_hop_cross_dataset_visuals_over_relationships() {
    let acc_soql = "SELECT Id, Name, AnnualRevenue FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, StageName FROM Opportunity";
    let line_soql = "SELECT Id, Name, OpportunityId, New_ARR__c FROM OpportunityLineItem";
    let case_soql = "SELECT Id, Subject, AccountId FROM Case";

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
                    { "name": "AnnualRevenue", "type": "currency", "precision": 18, "scale": 2 }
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
                    { "name": "StageName", "type": "picklist" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/OpportunityLineItem/describe".to_string(),
        (
            200,
            json!({
                "name": "OpportunityLineItem",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" },
                    { "name": "OpportunityId", "type": "reference" },
                    { "name": "New_ARR__c", "type": "currency", "precision": 16, "scale": 2 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Case/describe".to_string(),
        (
            200,
            json!({
                "name": "Case",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Subject", "type": "string" },
                    { "name": "AccountId", "type": "reference" }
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
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "AnnualRevenue": 500000.00 },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "AnnualRevenue": 250000.00 }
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
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Acme Expansion", "AccountId": "001A", "StageName": "Closed Won" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Acme Renewal", "AccountId": "001A", "StageName": "Closed Won" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Globex New", "AccountId": "001B", "StageName": "Prospecting" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(line_soql),
        (
            200,
            json!({
                "totalSize": 5,
                "done": true,
                "records": [
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k1", "Name": "Platform Seat", "OpportunityId": "0061", "New_ARR__c": 1000.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k2", "Name": "Analytics Add-on", "OpportunityId": "0061", "New_ARR__c": 500.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k3", "Name": "Enterprise Tier", "OpportunityId": "0062", "New_ARR__c": 2000.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k4", "Name": "Starter Pack", "OpportunityId": "0063", "New_ARR__c": 750.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k5", "Name": "Orphan Line", "OpportunityId": "006MISSING", "New_ARR__c": 100.00 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(case_soql),
        (
            200,
            json!({
                "totalSize": 1,
                "done": true,
                "records": [
                    { "attributes": { "type": "Case" }, "Id": "5001", "Subject": "Login issue", "AccountId": "001A" }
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
    let org_id = import_dev_org(&mut session, &server.base_url);

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Accounts".to_string(),
            soql: acc_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunities".to_string(),
            soql: opp_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let line_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opp Lines".to_string(),
            soql: line_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Cases".to_string(),
            soql: case_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    for qid in [&acc_q.id, &opp_q.id, &line_q.id, &case_q.id] {
        session
            .refresh_dataset(&cli, qid, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap();
    }

    let report = session.create_report("ARR Analysis".to_string()).unwrap();
    let page_id = report.pages[0].id.clone();

    // Multi-hop Bar Chart BEFORE adding Relationships fails cleanly
    let arr_by_account = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "New ARR by Account".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acc_q.id, "Name")),
                    value_field: Some(FieldRef::new(&line_q.id, "New_ARR__c")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    let missing_rel_err = session
        .query_visual(&report.id, &page_id, &arr_by_account.id, &[], 0)
        .expect_err("must fail without Relationships");
    assert!(
        matches!(&missing_rel_err, CoreError::InvalidVisual(msg) if msg.contains("No Relationship path")),
        "unexpected error: {missing_rel_err:?}"
    );

    // Wire Data Model Relationships: Accounts -> Opportunities -> Opp Lines, and Accounts -> Cases
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: opp_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: opp_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: line_q.id.clone(),
            to_column: "OpportunityId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();

    // Now the exact same multi-hop Bar Chart executes across Accounts <- Opportunities <- Opp Lines!
    match session
        .query_visual(&report.id, &page_id, &arr_by_account.id, &[], 0)
        .expect("multi-hop bar chart succeeds")
    {
        VisualData::BarChart {
            dimension_label,
            value_label,
            categories,
            values,
            ..
        } => {
            assert_eq!(dimension_label, "Accounts.Name");
            assert_eq!(value_label, "SUM(Opp Lines.New_ARR__c)");
            assert_eq!(categories, vec!["Acme Corp", "Globex", "(Blank)"]);
            assert!((values[0].unwrap() - 3500.0).abs() < 1e-6);
            assert!((values[1].unwrap() - 750.0).abs() < 1e-6);
            assert!((values[2].unwrap() - 100.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // Multi-hop Table combining `Name` from ALL THREE Datasets (verifies alias disambiguation)
    let line_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Line Item Breakdown".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acc_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Name"),
                        FieldRef::new(&line_q.id, "Name"),
                        FieldRef::new(&line_q.id, "New_ARR__c"),
                    ],
                    sort_by: Some(FieldRef::new(&line_q.id, "New_ARR__c")),
                    sort_direction: SortDirection::Desc,
                    page_size: 10,
                    show_totals: false,
                },
            },
        )
        .unwrap();
    match session
        .query_visual(&report.id, &page_id, &line_table.id, &[], 0)
        .expect("multi-hop table succeeds")
    {
        VisualData::Table {
            columns,
            rows,
            total_rows,
            ..
        } => {
            assert_eq!(total_rows, 5);
            let labels: Vec<&str> = columns.iter().map(|c| c.label.as_str()).collect();
            assert_eq!(
                labels,
                vec![
                    "Accounts.Name",
                    "Opportunities.Name",
                    "Opp Lines.Name",
                    "Opp Lines.New_ARR__c"
                ]
            );
            assert_eq!(rows[0][0], Value::String("Acme Corp".to_string()));
            assert_eq!(rows[0][1], Value::String("Acme Renewal".to_string()));
            assert_eq!(rows[0][2], Value::String("Enterprise Tier".to_string()));
            assert_eq!(rows[0][3], Value::String("2000.00".to_string()));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // Fan-out protection: aggregating 1-side Accounts.AnnualRevenue by many-side Opp Lines.Name is rejected
    let fanout_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Fan-out Attempt".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&line_q.id, "Name")),
                    value_field: Some(FieldRef::new(&acc_q.id, "AnnualRevenue")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let fanout_err = session
        .query_visual(&report.id, &page_id, &fanout_bar.id, &[], 0)
        .expect_err("1 -> many fan-out aggregation must fail cleanly");
    assert!(
        matches!(&fanout_err, CoreError::InvalidVisual(msg) if msg.contains("1 → many")),
        "unexpected fan-out error: {fanout_err:?}"
    );

    // Chasm protection: combining unrelated many-branches (Cases + Opp Lines) in a Table or Bar Chart is rejected cleanly
    let chasm_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Chasm Attempt".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&case_q.id, "Subject"),
                        FieldRef::new(&line_q.id, "New_ARR__c"),
                    ],
                    sort_by: None,
                    sort_direction: SortDirection::Desc,
                    page_size: 10,
                    show_totals: false,
                },
            },
        )
        .unwrap();
    let chasm_err = session
        .query_visual(&report.id, &page_id, &chasm_table.id, &[], 0)
        .expect_err("unrelated many branches must fail cleanly");
    assert!(matches!(chasm_err, CoreError::InvalidVisual(_)));

    let chasm_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Chasm Bar Attempt".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&case_q.id, "Subject")),
                    value_field: Some(FieldRef::new(&line_q.id, "New_ARR__c")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let chasm_bar_err = session
        .query_visual(&report.id, &page_id, &chasm_bar.id, &[], 0)
        .expect_err("bar chart across sibling many branches must report chasm");
    assert!(
        matches!(&chasm_bar_err, CoreError::InvalidVisual(msg) if msg.contains("many-to-many branches")),
        "expected many-to-many chasm error, got {chasm_bar_err:?}"
    );

    // Cross-Dataset schema drift: dropping Accounts.Name flags the Visuals bound to it
    let drifted_acc_soql = "SELECT Id, AnnualRevenue FROM Account";
    server.set_route(
        query_route(drifted_acc_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [{ "attributes": { "type": "Account" }, "Id": "001A", "AnnualRevenue": 500000.00 }]
        })
        .to_string(),
    );
    session
        .update_query(
            &acc_q.id,
            SaveQueryInput {
                org_connection_id: org_id,
                name: "Accounts".to_string(),
                soql: drifted_acc_soql.to_string(),
                max_rows: None,
            },
        )
        .unwrap();
    session
        .refresh_dataset(&cli, &acc_q.id, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

    let warnings = session.data_model_snapshot().warnings;
    assert!(
        warnings
            .iter()
            .any(|w| w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == arr_by_account.id
                && w.dataset_name == "Accounts"
                && w.missing_column == "Name"),
        "expected cross-Dataset drift warning on Accounts.Name, got {warnings:?}"
    );
    assert!(matches!(
        session.query_visual(&report.id, &page_id, &arr_by_account.id, &[], 0),
        Err(CoreError::VisualColumnMissing { .. })
    ));
}

#[test]
fn propagates_cross_filters_across_single_multi_hop_and_bidirectional_relationships() {
    let acc_soql = "SELECT Id, Name, AnnualRevenue FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, StageName FROM Opportunity";
    let line_soql = "SELECT Id, Name, OpportunityId, New_ARR__c FROM OpportunityLineItem";
    let case_soql = "SELECT Id, Subject, AccountId FROM Case";
    let region_soql = "SELECT Id, Name FROM Region__c";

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
                    { "name": "AnnualRevenue", "type": "currency", "precision": 18, "scale": 2 }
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
                    { "name": "StageName", "type": "picklist" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/OpportunityLineItem/describe".to_string(),
        (
            200,
            json!({
                "name": "OpportunityLineItem",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" },
                    { "name": "OpportunityId", "type": "reference" },
                    { "name": "New_ARR__c", "type": "currency", "precision": 16, "scale": 2 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Case/describe".to_string(),
        (
            200,
            json!({
                "name": "Case",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Subject", "type": "string" },
                    { "name": "AccountId", "type": "reference" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Region__c/describe".to_string(),
        (
            200,
            json!({
                "name": "Region__c",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Name", "type": "string" }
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
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "AnnualRevenue": 500000.00 },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "AnnualRevenue": 250000.00 }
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
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Acme Expansion", "AccountId": "001A", "StageName": "Closed Won" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Acme Renewal", "AccountId": "001A", "StageName": "Closed Won" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Globex New", "AccountId": "001B", "StageName": "Prospecting" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(line_soql),
        (
            200,
            json!({
                "totalSize": 5,
                "done": true,
                "records": [
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k1", "Name": "Platform Seat", "OpportunityId": "0061", "New_ARR__c": 1000.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k2", "Name": "Analytics Add-on", "OpportunityId": "0061", "New_ARR__c": 500.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k3", "Name": "Enterprise Tier", "OpportunityId": "0062", "New_ARR__c": 2000.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k4", "Name": "Starter Pack", "OpportunityId": "0063", "New_ARR__c": 750.00 },
                    { "attributes": { "type": "OpportunityLineItem" }, "Id": "00k5", "Name": "Orphan Line", "OpportunityId": "006MISSING", "New_ARR__c": 100.00 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(case_soql),
        (
            200,
            json!({
                "totalSize": 2,
                "done": true,
                "records": [
                    { "attributes": { "type": "Case" }, "Id": "5001", "Subject": "Login issue", "AccountId": "001A" },
                    { "attributes": { "type": "Case" }, "Id": "5002", "Subject": "Billing question", "AccountId": "001B" }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(region_soql),
        (
            200,
            json!({
                "totalSize": 2,
                "done": true,
                "records": [
                    { "attributes": { "type": "Region__c" }, "Id": "a001", "Name": "EMEA" },
                    { "attributes": { "type": "Region__c" }, "Id": "a002", "Name": "NA" }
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
    let org_id = import_dev_org(&mut session, &server.base_url);

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Accounts".to_string(),
            soql: acc_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunities".to_string(),
            soql: opp_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let line_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opp Lines".to_string(),
            soql: line_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Cases".to_string(),
            soql: case_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let region_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id,
            name: "Regions".to_string(),
            soql: region_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    for qid in [&acc_q.id, &opp_q.id, &line_q.id, &case_q.id, &region_q.id] {
        session
            .refresh_dataset(&cli, qid, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap();
    }

    let acc_opp_rel = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: opp_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: opp_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: line_q.id.clone(),
            to_column: "OpportunityId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();

    let report = session
        .create_report("Cross-Filter Report".to_string())
        .unwrap();
    let page_id = report.pages[0].id.clone();

    let acc_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Account Revenue".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acc_q.id, "Name")),
                    value_field: Some(FieldRef::new(&acc_q.id, "AnnualRevenue")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let opp_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Opps by Stage".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&opp_q.id, "StageName")),
                    value_field: Some(FieldRef::new(&opp_q.id, "Id")),
                    measure_id: None,
                    aggregation: Aggregation::Count,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let line_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "ARR by Line".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&line_q.id, "Name")),
                    value_field: Some(FieldRef::new(&line_q.id, "New_ARR__c")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let case_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Support Cases".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![FieldRef::new(&case_q.id, "Subject")],
                    sort_by: Some(FieldRef::new(&case_q.id, "Subject")),
                    sort_direction: SortDirection::Asc,
                    page_size: 10,
                    show_totals: false,
                },
            },
        )
        .unwrap();
    let region_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Regions".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![FieldRef::new(&region_q.id, "Name")],
                    sort_by: None,
                    sort_direction: SortDirection::Asc,
                    page_size: 10,
                    show_totals: false,
                },
            },
        )
        .unwrap();

    // 1. Click "Acme Corp" on Account bar -> originates filter that propagates 1-hop & 2-hop
    let acme_filter = vec![CrossFilter {
        source_visual_id: acc_bar.id.clone(),
        field: FieldRef::new(&acc_q.id, "Name"),
        value: Some("Acme Corp".to_string()),
    }];

    // Originating Visual keeps both Accounts so user can toggle/switch
    match session
        .query_visual(&report.id, &page_id, &acc_bar.id, &acme_filter, 0)
        .unwrap()
    {
        VisualData::BarChart { categories, .. } => {
            assert_eq!(categories, vec!["Acme Corp", "Globex"]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 1-hop: Accounts -> Opportunities
    match session
        .query_visual(&report.id, &page_id, &opp_bar.id, &acme_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Closed Won"]);
            assert_eq!(values, vec![Some(2.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 1-hop parallel branch: Accounts -> Cases
    match session
        .query_visual(&report.id, &page_id, &case_table.id, &acme_filter, 0)
        .unwrap()
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 1);
            assert_eq!(rows, vec![vec![Value::String("Login issue".to_string())]]);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 2-hop: Accounts -> Opportunities -> Opp Lines
    match session
        .query_visual(&report.id, &page_id, &line_bar.id, &acme_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(
                categories,
                vec!["Enterprise Tier", "Platform Seat", "Analytics Add-on"]
            );
            assert_eq!(values, vec![Some(2000.0), Some(1000.0), Some(500.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // Disconnected Dataset (Regions) is unaffected and reports 0 applied filters
    match session
        .query_visual(&report.id, &page_id, &region_table.id, &acme_filter, 0)
        .unwrap()
    {
        VisualData::Table {
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(total_rows, 2);
            assert_eq!(applied_filter_count, 0);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 2. Single-direction isolation: filtering Opportunities.StageName = "Prospecting" flows down
    // to Opp Lines, but does NOT flow up to Accounts or across to Cases
    let prospecting_filter = vec![CrossFilter {
        source_visual_id: opp_bar.id.clone(),
        field: FieldRef::new(&opp_q.id, "StageName"),
        value: Some("Prospecting".to_string()),
    }];
    match session
        .query_visual(&report.id, &page_id, &line_bar.id, &prospecting_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories,
            values,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(categories, vec!["Starter Pack"]);
            assert_eq!(values, vec![Some(750.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
    match session
        .query_visual(&report.id, &page_id, &acc_bar.id, &prospecting_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 0);
            assert_eq!(
                categories,
                vec!["Acme Corp", "Globex"],
                "single-direction Relationship must not propagate upward to Accounts"
            );
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
    match session
        .query_visual(&report.id, &page_id, &case_table.id, &prospecting_filter, 0)
        .unwrap()
    {
        VisualData::Table {
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 0);
            assert_eq!(
                total_rows, 2,
                "single-direction Relationship must not leak across sibling Cases branch"
            );
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 3. Enable Bidirectional on Accounts <-> Opportunities:
    // Filtering Opportunities.StageName = "Closed Won" (2 Opps on Acme) propagates UP to Accounts
    // WITHOUT duplicating Acme's AnnualRevenue (still 500k, not 1M) AND onward to Cases!
    session
        .update_relationship(
            &acc_opp_rel.id,
            RelationshipInput {
                from_dataset_id: acc_q.id.clone(),
                from_column: "Id".to_string(),
                to_dataset_id: opp_q.id.clone(),
                to_column: "AccountId".to_string(),
                filter_direction: FilterDirection::Bidirectional,
            },
        )
        .unwrap();

    let won_filter = vec![CrossFilter {
        source_visual_id: opp_bar.id.clone(),
        field: FieldRef::new(&opp_q.id, "StageName"),
        value: Some("Closed Won".to_string()),
    }];
    match session
        .query_visual(&report.id, &page_id, &acc_bar.id, &won_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Acme Corp"]);
            assert!(
                (values[0].unwrap() - 500000.0).abs() < 1e-6,
                "bidirectional semi-join must not double-count Accounts.AnnualRevenue"
            );
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
    match session
        .query_visual(&report.id, &page_id, &case_table.id, &won_filter, 0)
        .unwrap()
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 1);
            assert_eq!(rows, vec![vec![Value::String("Login issue".to_string())]]);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 4. Multiple simultaneous filters (AND) across Accounts + Opportunities narrow Opp Lines
    let combined_filters = vec![
        CrossFilter {
            source_visual_id: acc_bar.id.clone(),
            field: FieldRef::new(&acc_q.id, "Name"),
            value: Some("Acme Corp".to_string()),
        },
        CrossFilter {
            source_visual_id: opp_bar.id.clone(),
            field: FieldRef::new(&opp_q.id, "Name"),
            value: Some("Acme Expansion".to_string()),
        },
    ];
    match session
        .query_visual(&report.id, &page_id, &line_bar.id, &combined_filters, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Platform Seat", "Analytics Add-on"]);
            assert_eq!(values, vec![Some(1000.0), Some(500.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 5. Multiple filters on the SAME many-side Dataset combine inside ONE subquery (no false positives):
    // Acme has "Closed Won" Opps and Globex has "Globex New" (Prospecting), so NO single Opportunity
    // matches StageName="Closed Won" AND Name="Globex New" -> Accounts must return 0 rows!
    let contradictory_opp_filters = vec![
        CrossFilter {
            source_visual_id: "src-1".to_string(),
            field: FieldRef::new(&opp_q.id, "StageName"),
            value: Some("Closed Won".to_string()),
        },
        CrossFilter {
            source_visual_id: "src-2".to_string(),
            field: FieldRef::new(&opp_q.id, "Name"),
            value: Some("Globex New".to_string()),
        },
    ];
    match session
        .query_visual(
            &report.id,
            &page_id,
            &acc_bar.id,
            &contradictory_opp_filters,
            0,
        )
        .unwrap()
    {
        VisualData::BarChart { categories, .. } => {
            assert!(
                categories.is_empty(),
                "combined subquery on Opportunities must yield 0 Accounts, got {categories:?}"
            );
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 6. Typed DECIMAL filter (`"2000"` matches DECIMAL(16,2) 2000.00 via TRY_CAST)
    let decimal_filter = vec![CrossFilter {
        source_visual_id: "src-dec".to_string(),
        field: FieldRef::new(&line_q.id, "New_ARR__c"),
        value: Some("2000".to_string()),
    }];
    match session
        .query_visual(&report.id, &page_id, &line_bar.id, &decimal_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Enterprise Tier"]);
            assert_eq!(values, vec![Some(2000.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 7. NULL / (Blank) filter on Accounts.Name isolates Orphan Line on BOTH a cross-Dataset Visual
    // AND a standalone Opp Lines Visual (2-hop forward propagation)!
    let cross_bar = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "ARR by Account".to_string(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acc_q.id, "Name")),
                    value_field: Some(FieldRef::new(&line_q.id, "New_ARR__c")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    let blank_filter = vec![CrossFilter {
        source_visual_id: "external-source".to_string(),
        field: FieldRef::new(&acc_q.id, "Name"),
        value: None,
    }];
    match session
        .query_visual(&report.id, &page_id, &cross_bar.id, &blank_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["(Blank)"]);
            assert_eq!(values, vec![Some(100.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
    match session
        .query_visual(&report.id, &page_id, &line_bar.id, &blank_filter, 0)
        .unwrap()
    {
        VisualData::BarChart {
            categories,
            values,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(categories, vec!["Orphan Line"]);
            assert_eq!(values, vec![Some(100.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
}

#[test]
fn executes_expanded_visualizations_multi_measure_legend_combo_kpi_scatter_matrix_and_table_totals()
{
    let acc_soql = "SELECT Id, Name, Industry, NumberOfEmployees FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, StageName, Amount, Probability FROM Opportunity";
    let case_soql = "SELECT Id, Subject, AccountId, Priority FROM Case";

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
                    { "name": "Industry", "type": "picklist" },
                    { "name": "NumberOfEmployees", "type": "int" }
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
                    { "name": "StageName", "type": "picklist" },
                    { "name": "Amount", "type": "currency", "precision": 18, "scale": 2 },
                    { "name": "Probability", "type": "percent", "precision": 5, "scale": 2 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Case/describe".to_string(),
        (
            200,
            json!({
                "name": "Case",
                "fields": [
                    { "name": "Id", "type": "id" },
                    { "name": "Subject", "type": "string" },
                    { "name": "AccountId", "type": "reference" },
                    { "name": "Priority", "type": "picklist" }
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
                "totalSize": 3,
                "done": true,
                "records": [
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "Industry": "Technology", "NumberOfEmployees": 500 },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "Industry": "Manufacturing", "NumberOfEmployees": 250 },
                    { "attributes": { "type": "Account" }, "Id": "001C", "Name": "Initech", "Industry": "Technology", "NumberOfEmployees": 100 }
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
                "totalSize": 5,
                "done": true,
                "records": [
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "Acme Enterprise", "AccountId": "001A", "StageName": "Closed Won", "Amount": 1000.00, "Probability": 100.0 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "Acme Expansion", "AccountId": "001A", "StageName": "Closed Won", "Amount": 2000.00, "Probability": 100.0 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "Acme Renewal", "AccountId": "001A", "StageName": "Proposal", "Amount": 500.00, "Probability": 60.0 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0064", "Name": "Globex Platform", "AccountId": "001B", "StageName": "Closed Won", "Amount": 800.00, "Probability": 100.0 },
                    { "attributes": { "type": "Opportunity" }, "Id": "0065", "Name": "Initech Pilot", "AccountId": "001C", "StageName": "Proposal", "Amount": 300.00, "Probability": 40.0 }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        query_route(case_soql),
        (
            200,
            json!({
                "totalSize": 3,
                "done": true,
                "records": [
                    { "attributes": { "type": "Case" }, "Id": "5001", "Subject": "SSO issue", "AccountId": "001A", "Priority": "High" },
                    { "attributes": { "type": "Case" }, "Id": "5002", "Subject": "Billing Q", "AccountId": "001A", "Priority": "Low" },
                    { "attributes": { "type": "Case" }, "Id": "5003", "Subject": "Onboarding", "AccountId": "001B", "Priority": "High" }
                ]
            })
            .to_string(),
        ),
    );

    let server = MockServer::start(routes);
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().unwrap();
    let org_id = import_dev_org(&mut session, &server.base_url);

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Accounts".into(),
            soql: acc_soql.into(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunities".into(),
            soql: opp_soql.into(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id,
            name: "Cases".into(),
            soql: case_soql.into(),
            max_rows: None,
        })
        .unwrap()
        .query;

    for qid in [&acc_q.id, &opp_q.id, &case_q.id] {
        session
            .refresh_dataset(&cli, qid, Arc::new(AtomicBool::new(false)), |_| {})
            .unwrap();
    }

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_q.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: case_q.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();

    let report = session.create_report("Executive Gallery".into()).unwrap();
    let page_id = report.pages[0].id.clone();

    // 1. Stacked Column with Legend across Relationships: SUM(Opportunities.Amount) by Accounts.Industry split by Opportunities.StageName
    let stacked = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Pipeline by Industry & Stage".into(),
                layout: GridLayout::default(),
                config: VisualConfig::StackedColumn {
                    dimension: Some(FieldRef::new(&acc_q.id, "Industry")),
                    legend: Some(FieldRef::new(&opp_q.id, "StageName")),
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_q.id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &stacked.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            dimension_label,
            legend_label,
            categories,
            series,
            ..
        } => {
            assert_eq!(dimension_label, "Accounts.Industry");
            assert_eq!(legend_label.as_deref(), Some("Opportunities.StageName"));
            assert_eq!(categories, vec!["Technology", "Manufacturing"]);
            assert_eq!(series.len(), 2);
            let closed_won = series.iter().find(|s| s.name == "Closed Won").unwrap();
            let proposal = series.iter().find(|s| s.name == "Proposal").unwrap();
            assert_eq!(closed_won.values, vec![Some(3000.0), Some(800.0)]);
            assert_eq!(proposal.values, vec![Some(800.0), None]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 2. Multi-grain Combo Chart: Column = SUM(Opportunities.Amount) + Line = COUNT(Cases.Id) by Accounts.Name
    // Verifies zero fan-out / double-counting across separate fact Datasets!
    let combo = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Revenue vs Case Volume".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(FieldRef::new(&acc_q.id, "Name")),
                    legend: None,
                    column_values: vec![ValueField::new(
                        FieldRef::new(&opp_q.id, "Amount"),
                        Aggregation::Sum,
                    )],
                    line_values: vec![ValueField::new(
                        FieldRef::new(&case_q.id, "Id"),
                        Aggregation::Count,
                    )],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &combo.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories,
            series,
            value_labels,
            secondary_value_labels,
            ..
        } => {
            assert_eq!(categories, vec!["Acme Corp", "Globex", "Initech"]);
            assert_eq!(value_labels, vec!["SUM(Opportunities.Amount)"]);
            assert_eq!(secondary_value_labels, vec!["COUNT(Cases.Id)"]);
            assert_eq!(series.len(), 2);
            assert_eq!(series[0].render_as, "bar");
            assert_eq!(series[0].y_axis_index, 0);
            assert_eq!(
                series[0].values,
                vec![Some(3500.0), Some(800.0), Some(300.0)]
            );
            assert_eq!(series[1].render_as, "line");
            assert_eq!(series[1].y_axis_index, 1);
            assert_eq!(series[1].values, vec![Some(2.0), Some(1.0), None]);
        }
        other => panic!("expected Combo SeriesChart, got {other:?}"),
    }

    // 3. KPI Card with cross-filter applied
    let kpi = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Total Pipeline".into(),
                layout: GridLayout {
                    col_span: 4,
                    row_span: 1,
                },
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_q.id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();
    let tech_filter = vec![CrossFilter {
        source_visual_id: stacked.id.clone(),
        field: FieldRef::new(&acc_q.id, "Industry"),
        value: Some("Technology".into()),
    }];
    match session
        .query_visual(&report.id, &page_id, &kpi.id, &tech_filter, 0)
        .unwrap()
    {
        VisualData::KpiCard {
            value,
            record_count,
            format,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(format, NumberFormat::Currency);
            assert_eq!(record_count, 4);
            assert!((value.unwrap() - 3800.0).abs() < 1e-6);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // 4. Table Totals row reflects ALL filtered rows even when paginated (page_size = 2)
    // and handles both DECIMAL and BIGINT (DuckDB HugeInt sum) cleanly!
    let acc_table_bigint = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Accounts with BIGINT Totals".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acc_q.id, "Name"),
                        FieldRef::new(&acc_q.id, "NumberOfEmployees"),
                    ],
                    sort_by: None,
                    sort_direction: SortDirection::Desc,
                    page_size: 2,
                    show_totals: true,
                },
            },
        )
        .unwrap();
    match session
        .query_visual(&report.id, &page_id, &acc_table_bigint.id, &[], 0)
        .unwrap()
    {
        VisualData::Table { totals, .. } => {
            let totals = totals.expect("BIGINT totals row must be present");
            assert_eq!(totals[0], Value::Null);
            assert_eq!(totals[1], json!(850));
        }
        other => panic!("expected Table with BIGINT totals, got {other:?}"),
    }

    let table_with_totals = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Deals with Totals".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acc_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Name"),
                        FieldRef::new(&opp_q.id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_q.id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 2,
                    show_totals: true,
                },
            },
        )
        .unwrap();
    match session
        .query_visual(&report.id, &page_id, &table_with_totals.id, &[], 0)
        .unwrap()
    {
        VisualData::Table {
            rows,
            total_rows,
            totals,
            ..
        } => {
            assert_eq!(rows.len(), 2);
            assert_eq!(total_rows, 5);
            let totals = totals.expect("totals row must be present");
            assert_eq!(totals[0], Value::Null);
            assert_eq!(totals[1], Value::Null);
            assert_eq!(totals[2], Value::String("4600.00".into()));
        }
        other => panic!("expected Table with totals, got {other:?}"),
    }

    // 5. Matrix / Pivot Table: Rows = Accounts.Industry, Columns = Opportunities.StageName,
    // Values = [SUM(Amount), AVG(Probability)] -> verifies exact weighted AVG totals!
    let matrix = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Industry x Stage Matrix".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&acc_q.id, "Industry")],
                    columns: vec![FieldRef::new(&opp_q.id, "StageName")],
                    values: vec![
                        ValueField::new(FieldRef::new(&opp_q.id, "Amount"), Aggregation::Sum),
                        ValueField::new(FieldRef::new(&opp_q.id, "Probability"), Aggregation::Avg),
                    ],
                    sort_direction: SortDirection::Desc,
                    row_limit: 50,
                    column_limit: 10,
                    show_row_totals: true,
                    show_column_totals: true,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &matrix.id, &[], 0)
        .unwrap()
    {
        VisualData::Matrix {
            row_labels,
            column_labels,
            column_keys,
            rows,
            column_totals,
            grand_totals,
            ..
        } => {
            assert_eq!(row_labels, vec!["Accounts.Industry"]);
            assert_eq!(column_labels, vec!["Opportunities.StageName"]);
            assert_eq!(
                column_keys,
                vec![vec!["Closed Won".to_string()], vec!["Proposal".to_string()]]
            );
            assert_eq!(rows.len(), 2);
            // Technology row (sorted first: 3800 > 800)
            assert_eq!(rows[0].row_keys, vec!["Technology"]);
            assert_eq!(rows[0].cells[0], vec![Some(3000.0), Some(100.0)]); // Closed Won
            assert_eq!(rows[0].cells[1], vec![Some(800.0), Some(50.0)]); // Proposal (60 & 40 -> avg 50)
                                                                         // Exact weighted AVG across all 4 Technology opps = (100+100+60+40)/4 = 75.0
            assert_eq!(rows[0].row_totals, vec![Some(3800.0), Some(75.0)]);
            // Column totals
            assert_eq!(column_totals[0], vec![Some(3800.0), Some(100.0)]);
            assert_eq!(column_totals[1], vec![Some(800.0), Some(50.0)]);
            // Grand total: 4600, AVG(100,100,60,100,40) = 80.0
            assert_eq!(grand_totals, vec![Some(4600.0), Some(80.0)]);
        }
        other => panic!("expected Matrix, got {other:?}"),
    }

    // 6. Scatter / Bubble grouped by Accounts.Name across Opportunities & Cases (multi-grain!)
    let scatter = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Account Revenue vs Cases".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Scatter {
                    detail: Some(FieldRef::new(&acc_q.id, "Name")),
                    legend: Some(FieldRef::new(&acc_q.id, "Industry")),
                    x_field: Some(ValueField::new(
                        FieldRef::new(&opp_q.id, "Amount"),
                        Aggregation::Sum,
                    )),
                    y_field: Some(ValueField::new(
                        FieldRef::new(&case_q.id, "Id"),
                        Aggregation::Count,
                    )),
                    size_field: Some(ValueField::new(
                        FieldRef::new(&opp_q.id, "Probability"),
                        Aggregation::Avg,
                    )),
                    limit: 50,
                },
            },
        )
        .unwrap();

    match session
        .query_visual(&report.id, &page_id, &scatter.id, &[], 0)
        .unwrap()
    {
        VisualData::Scatter {
            series, size_label, ..
        } => {
            assert_eq!(
                size_label.as_deref(),
                Some("AVG(Opportunities.Probability)")
            );
            // All 3 accounts plot: Initech has 0 Cases so COUNT(Cases.Id) defaults to 0.0
            let all_pts: Vec<_> = series.iter().flat_map(|s| s.points.iter()).collect();
            assert_eq!(all_pts.len(), 3);
            let acme = all_pts
                .iter()
                .find(|p| p.label.as_deref() == Some("Acme Corp"))
                .unwrap();
            assert!((acme.x - 3500.0).abs() < 1e-6);
            assert!((acme.y - 2.0).abs() < 1e-6);
            assert!((acme.size.unwrap() - (260.0 / 3.0)).abs() < 1e-5);
            let initech = all_pts
                .iter()
                .find(|p| p.label.as_deref() == Some("Initech"))
                .unwrap();
            assert!((initech.x - 300.0).abs() < 1e-6);
            assert!((initech.y - 0.0).abs() < 1e-6);
        }
        other => panic!("expected Scatter, got {other:?}"),
    }

    // 7. Pie, Funnel, Treemap (2-level with Legend)
    let treemap = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Industry Treemap".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Treemap {
                    dimension: Some(FieldRef::new(&acc_q.id, "Industry")),
                    legend: Some(FieldRef::new(&opp_q.id, "StageName")),
                    value_field: Some(FieldRef::new(&opp_q.id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();
    assert!(matches!(
        session
            .query_visual(&report.id, &page_id, &treemap.id, &[], 0)
            .unwrap(),
        VisualData::SeriesChart { ref categories, ref series, .. }
            if categories.len() == 2 && series.len() == 2
    ));

    // 8. Backwards compatibility: v1 Table JSON without `showTotals` deserializes cleanly
    let legacy_table: VisualConfig = serde_json::from_value(json!({
        "kind": "table",
        "columns": [{ "datasetId": "d1", "column": "Name" }],
        "sortBy": null,
        "sortDirection": "desc",
        "pageSize": 50
    }))
    .expect("legacy table json must deserialize");
    assert!(matches!(
        legacy_table,
        VisualConfig::Table {
            show_totals: false,
            ..
        }
    ));
}
