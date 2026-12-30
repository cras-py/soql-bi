use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::json;
use soql_bi_core::{
    BrokenReferenceKind, CliRunner, CoreError, DiscoveredSfOrg, FilterDirection, NodePosition,
    QueryDefinition, RelationshipInput, SaveDerivedTableInput, SaveQueryInput, WorkbookSession,
    SOFT_QUERY_LIMIT,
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

struct DynamicMockServer {
    base_url: String,
    routes: Arc<Mutex<HashMap<String, (u16, String)>>>,
    max_in_flight: Arc<AtomicUsize>,
    shutdown: Arc<AtomicBool>,
}

impl DynamicMockServer {
    fn start(routes: HashMap<String, (u16, String)>, delay: Duration) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        listener.set_nonblocking(true).expect("nonblocking");

        let routes = Arc::new(Mutex::new(routes));
        let routes_clone = Arc::clone(&routes);
        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_in_flight = Arc::new(AtomicUsize::new(0));
        let max_clone = Arc::clone(&max_in_flight);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_clone = Arc::clone(&shutdown);

        thread::spawn(move || {
            while !shutdown_clone.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let routes_req = Arc::clone(&routes_clone);
                        let in_flight_req = Arc::clone(&in_flight);
                        let max_req = Arc::clone(&max_clone);
                        thread::spawn(move || {
                            stream.set_nonblocking(false).ok();
                            let mut reader = BufReader::new(&stream);
                            let mut line = String::new();
                            if reader.read_line(&mut line).is_err() {
                                return;
                            }
                            let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                            loop {
                                let mut h = String::new();
                                if reader.read_line(&mut h).is_err() || h.trim().is_empty() {
                                    break;
                                }
                            }

                            let is_query = path.contains("/query?");
                            if is_query {
                                let cur = in_flight_req.fetch_add(1, Ordering::SeqCst) + 1;
                                max_req.fetch_max(cur, Ordering::SeqCst);
                                if !delay.is_zero() {
                                    thread::sleep(delay);
                                }
                            }

                            let (status, body) = routes_req
                                .lock()
                                .unwrap()
                                .get(&path)
                                .cloned()
                                .unwrap_or((404, r#"[{"message":"not found"}]"#.to_string()));

                            if is_query {
                                in_flight_req.fetch_sub(1, Ordering::SeqCst);
                            }

                            let status_text = if status == 200 { "OK" } else { "Not Found" };
                            let resp = format!(
                                "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = stream.write_all(resp.as_bytes());
                        });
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
            max_in_flight,
            shutdown,
        }
    }

    fn set_route(&self, path: String, status: u16, body: String) {
        self.routes.lock().unwrap().insert(path, (status, body));
    }

    fn max_concurrent_queries(&self) -> usize {
        self.max_in_flight.load(Ordering::SeqCst)
    }
}

impl Drop for DynamicMockServer {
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

fn seed_org(session: &mut WorkbookSession, instance_url: &str) -> String {
    session
        .import_org_connection(
            Some("Dev".to_string()),
            DiscoveredSfOrg {
                alias: Some("my-dev".to_string()),
                username: "analyst@example.com".to_string(),
                org_id: "00D1".to_string(),
                instance_url: instance_url.to_string(),
                api_version: "64.0".to_string(),
                is_sandbox: false,
                connected_status: Some("Connected".to_string()),
            },
        )
        .id
}

#[test]
fn manages_multiple_queries_with_soft_warning_above_20() {
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let org_id = seed_org(&mut session, "http://127.0.0.1:9");

    assert_eq!(SOFT_QUERY_LIMIT, 20);

    let mut created: Vec<QueryDefinition> = Vec::new();
    for i in 1..=21 {
        let saved = session
            .create_query(SaveQueryInput {
                org_connection_id: org_id.clone(),
                name: format!("Query {i}"),
                soql: "SELECT Id FROM Account".to_string(),
                max_rows: None,
            })
            .expect("create query");
        if i <= 20 {
            assert!(saved.warning.is_none(), "no warning at {i} queries");
        } else {
            assert!(
                saved.warning.as_deref().is_some_and(|w| w.contains("20")),
                "soft warning expected above 20 queries"
            );
        }
        created.push(saved.query);
    }

    assert_eq!(session.list_queries().len(), 21);
    assert!(session.data_model_snapshot().query_limit_warning.is_some());

    // Rename & edit a Query
    let renamed = session
        .update_query(
            &created[0].id,
            SaveQueryInput {
                org_connection_id: org_id,
                name: "Primary Accounts".to_string(),
                soql: "SELECT Id, Name FROM Account".to_string(),
                max_rows: Some(10_000),
            },
        )
        .expect("update query");
    assert_eq!(renamed.name, "Primary Accounts");
    assert_eq!(renamed.max_rows, 10_000);

    // Delete 21st Query — drops back to 20 and clears soft warning
    session.delete_query(&created[20].id).expect("delete query");
    assert_eq!(session.list_queries().len(), 20);
    assert!(session.data_model_snapshot().query_limit_warning.is_none());
}

#[test]
fn refreshes_all_with_bounded_concurrency_and_surfaces_non_destructive_schema_drift() {
    let q_acc = "SELECT Id, Name FROM Account";
    let q_opp = "SELECT Id, AccountId, Amount FROM Opportunity";
    let q_case = "SELECT Id, AccountId, Subject FROM Case";
    let q_con = "SELECT Id, AccountId FROM Contact";
    let q_task = "SELECT Id, WhatId FROM Task";

    let mut routes = HashMap::new();
    for (soql, sobject, record) in [
        (
            q_acc,
            "Account",
            json!({ "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme" }),
        ),
        (
            q_opp,
            "Opportunity",
            json!({ "attributes": { "type": "Opportunity" }, "Id": "006A", "AccountId": "001A", "Amount": 100.0 }),
        ),
        (
            q_case,
            "Case",
            json!({ "attributes": { "type": "Case" }, "Id": "500A", "AccountId": "001A", "Subject": "Help" }),
        ),
        (
            q_con,
            "Contact",
            json!({ "attributes": { "type": "Contact" }, "Id": "003A", "AccountId": "001A" }),
        ),
        (
            q_task,
            "Task",
            json!({ "attributes": { "type": "Task" }, "Id": "00TA", "WhatId": "001A" }),
        ),
    ] {
        routes.insert(
            query_route(soql),
            (
                200,
                json!({ "totalSize": 1, "done": true, "records": [record] }).to_string(),
            ),
        );
        routes.insert(
            format!("/services/data/v64.0/sobjects/{sobject}/describe"),
            (200, json!({ "name": sobject, "fields": [] }).to_string()),
        );
    }

    let server = DynamicMockServer::start(routes, Duration::from_millis(60));
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let org_id = seed_org(&mut session, &server.base_url);

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Accounts".to_string(),
            soql: q_acc.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunities".to_string(),
            soql: q_opp.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    for (name, soql) in [("Cases", q_case), ("Contacts", q_con), ("Tasks", q_task)] {
        session
            .create_query(SaveQueryInput {
                org_connection_id: org_id.clone(),
                name: name.to_string(),
                soql: soql.to_string(),
                max_rows: None,
            })
            .unwrap();
    }

    // Refresh All with concurrency = 2 across 5 queries
    let outcome = session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh all succeeds");
    assert_eq!(outcome.refreshed.len(), 5);
    assert!(outcome.failures.is_empty());
    assert!(outcome.warnings.is_empty());
    assert_eq!(
        server.max_concurrent_queries(),
        2,
        "Refresh All must run concurrently up to the configured bound"
    );

    // Register Relationship: Accounts.Id -> Opportunities.AccountId
    let rel = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: opp_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect("relationship created");
    assert_eq!(rel.filter_direction, FilterDirection::Single);

    // Edit Opportunities query to drop AccountId (schema drift!) and refresh
    let drifted_soql = "SELECT Id, Amount FROM Opportunity";
    server.set_route(
        query_route(drifted_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [{ "attributes": { "type": "Opportunity" }, "Id": "006A", "Amount": 250.0 }]
        })
        .to_string(),
    );
    session
        .update_query(
            &opp_q.id,
            SaveQueryInput {
                org_connection_id: org_id.clone(),
                name: "Opportunities".to_string(),
                soql: drifted_soql.to_string(),
                max_rows: None,
            },
        )
        .unwrap();
    session
        .refresh_dataset(&cli, &opp_q.id, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh with schema drift succeeds non-destructively");

    let snapshot = session.data_model_snapshot();
    assert_eq!(
        snapshot.relationships.len(),
        1,
        "Relationship must be preserved on schema drift, not silently deleted"
    );
    assert_eq!(snapshot.warnings.len(), 1);
    assert_eq!(
        snapshot.warnings[0].target_kind,
        BrokenReferenceKind::Relationship
    );
    assert_eq!(snapshot.warnings[0].target_id, rel.id);
    assert_eq!(snapshot.warnings[0].missing_column, "AccountId");

    // Restoring AccountId and refreshing clears the schema-drift warning
    session
        .update_query(
            &opp_q.id,
            SaveQueryInput {
                org_connection_id: org_id,
                name: "Opportunities".to_string(),
                soql: q_opp.to_string(),
                max_rows: None,
            },
        )
        .unwrap();
    session
        .refresh_dataset(&cli, &opp_q.id, Arc::new(AtomicBool::new(false)), |_| {})
        .expect("refresh restoring column");
    assert!(session.data_model_snapshot().warnings.is_empty());
}

#[test]
fn validates_relationships_and_rejects_bidirectional_filter_cycles() {
    let q_acc = "SELECT Id FROM Account";
    let q_opp = "SELECT Id, AccountId FROM Opportunity";
    let q_case = "SELECT Id, AccountId, OpportunityId__c FROM Case";

    let mut routes = HashMap::new();
    for (soql, sobject, rec) in [
        (
            q_acc,
            "Account",
            json!({ "attributes": { "type": "Account" }, "Id": "001" }),
        ),
        (
            q_opp,
            "Opportunity",
            json!({ "attributes": { "type": "Opportunity" }, "Id": "006", "AccountId": "001" }),
        ),
        (
            q_case,
            "Case",
            json!({ "attributes": { "type": "Case" }, "Id": "500", "AccountId": "001", "OpportunityId__c": "006" }),
        ),
    ] {
        routes.insert(
            query_route(soql),
            (
                200,
                json!({ "totalSize": 1, "done": true, "records": [rec] }).to_string(),
            ),
        );
        routes.insert(
            format!("/services/data/v64.0/sobjects/{sobject}/describe"),
            (200, json!({ "name": sobject, "fields": [] }).to_string()),
        );
    }

    let server = DynamicMockServer::start(routes, Duration::ZERO);
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let org_id = seed_org(&mut session, &server.base_url);

    let acc = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Account".to_string(),
            soql: q_acc.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Opportunity".to_string(),
            soql: q_opp.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id,
            name: "Case".to_string(),
            soql: q_case.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

    // Self-relationship rejected
    let self_err = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: acc.id.clone(),
            to_column: "Id".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect_err("self relationship must fail");
    assert!(matches!(self_err, CoreError::InvalidRelationship(_)));

    // Valid acyclic bidirectional star: Account <-> Opportunity and Account <-> Case
    let r1 = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: opp.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Bidirectional,
        })
        .expect("Account <-> Opportunity is acyclic");

    let r2 = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acc.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Bidirectional,
        })
        .expect("Account <-> Case is acyclic");

    // Adding Opportunity -> Case closes a cycle: Case -> Account -> Opportunity -> Case!
    let cycle_err = session
        .create_relationship(RelationshipInput {
            from_dataset_id: opp.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "OpportunityId__c".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect_err("triangle with bidirectional legs must be rejected as cycle");
    assert!(matches!(cycle_err, CoreError::RelationshipCycle(_)));

    // Downgrading both Account relationships to Single still rejects Opportunity -> Case
    // because Account -> Case AND Account -> Opportunity -> Case creates an ambiguous multi-path filter!
    session
        .update_relationship(
            &r1.id,
            RelationshipInput {
                from_dataset_id: acc.id.clone(),
                from_column: "Id".to_string(),
                to_dataset_id: opp.id.clone(),
                to_column: "AccountId".to_string(),
                filter_direction: FilterDirection::Single,
            },
        )
        .expect("downgrade r1 to Single");
    session
        .update_relationship(
            &r2.id,
            RelationshipInput {
                from_dataset_id: acc.id.clone(),
                from_column: "Id".to_string(),
                to_dataset_id: case_q.id.clone(),
                to_column: "AccountId".to_string(),
                filter_direction: FilterDirection::Single,
            },
        )
        .expect("downgrade r2 to Single");

    let diamond_err = session
        .create_relationship(RelationshipInput {
            from_dataset_id: opp.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "OpportunityId__c".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .expect_err("ambiguous diamond filter paths must be rejected");
    assert!(matches!(diamond_err, CoreError::RelationshipCycle(_)));

    // Removing Account -> Case leaves a clean chain Account -> Opportunity -> Case
    session.delete_relationship(&r2.id).expect("delete r2");
    let r3 = session
        .create_relationship(RelationshipInput {
            from_dataset_id: opp.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "OpportunityId__c".to_string(),
            filter_direction: FilterDirection::Bidirectional,
        })
        .expect("unambiguous chain with bidirectional link is valid");

    assert_eq!(session.list_relationships().len(), 2);
    session.delete_relationship(&r3.id).expect("delete r3");
    assert_eq!(session.list_relationships().len(), 1);
}

#[test]
fn persists_prunes_and_validates_model_layout_across_workbook_and_template_round_trips() {
    use std::fs::File;
    use std::io::Read;
    use zip::ZipArchive;

    let q_acc = "SELECT Id, Name FROM Account";
    let q_opp = "SELECT Id, AccountId, Amount FROM Opportunity";

    let mut routes = HashMap::new();
    for (soql, sobject, rec) in [
        (
            q_acc,
            "Account",
            json!({ "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme" }),
        ),
        (
            q_opp,
            "Opportunity",
            json!({ "attributes": { "type": "Opportunity" }, "Id": "006A", "AccountId": "001A", "Amount": 500.0 }),
        ),
    ] {
        routes.insert(
            query_route(soql),
            (
                200,
                json!({ "totalSize": 1, "done": true, "records": [rec] }).to_string(),
            ),
        );
        routes.insert(
            format!("/services/data/v64.0/sobjects/{sobject}/describe"),
            (200, json!({ "name": sobject, "fields": [] }).to_string()),
        );
    }

    let server = DynamicMockServer::start(routes, Duration::ZERO);
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let org_id = seed_org(&mut session, &server.base_url);

    let acc = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id.clone(),
            name: "Accounts".to_string(),
            soql: q_acc.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    let opp = session
        .create_query(SaveQueryInput {
            org_connection_id: org_id,
            name: "Opportunities".to_string(),
            soql: q_opp.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;
    session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

    let dt = session
        .create_derived_table(SaveDerivedTableInput {
            name: "BigDeals".to_string(),
            sql: "SELECT Id, Amount FROM Opportunities WHERE Amount >= 100".to_string(),
        })
        .expect("create derived table")
        .definition;

    // Default snapshot has empty model_layout.
    assert!(session.data_model_snapshot().model_layout.is_empty());

    // Saving an empty layout omits `modelLayout` from workbook.json (strict additive compat).
    let tmp_dir = std::env::temp_dir().join(format!("soql-bi-layout-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&tmp_dir).unwrap();
    let empty_layout_path = tmp_dir.join("empty-layout.soqlbi");
    session
        .save_workbook(Some(&empty_layout_path))
        .expect("save workbook with empty layout");
    {
        let mut archive = ZipArchive::new(File::open(&empty_layout_path).unwrap()).unwrap();
        let mut raw = String::new();
        archive
            .by_name("workbook.json")
            .unwrap()
            .read_to_string(&mut raw)
            .unwrap();
        assert!(
            !raw.contains("\"modelLayout\""),
            "empty model_layout should be omitted from workbook.json, got: {raw}"
        );
    }

    // Non-finite coordinates are rejected.
    let mut bad_layout = HashMap::new();
    bad_layout.insert(
        acc.id.clone(),
        NodePosition {
            x: f64::NAN,
            y: 120.0,
        },
    );
    let err = session
        .save_model_layout(bad_layout)
        .expect_err("NaN coordinates must be rejected");
    assert!(matches!(err, CoreError::InvalidModelLayout(_)));

    // Valid positions persist; unknown/stale dataset IDs are pruned automatically.
    let mut layout = HashMap::new();
    layout.insert(acc.id.clone(), NodePosition { x: 40.0, y: 80.0 });
    layout.insert(opp.id.clone(), NodePosition { x: 420.0, y: 120.0 });
    layout.insert(dt.id.clone(), NodePosition { x: 800.0, y: 160.0 });
    layout.insert(
        "stale-unknown-id".to_string(),
        NodePosition { x: 999.0, y: 999.0 },
    );

    let saved = session
        .save_model_layout(layout)
        .expect("save valid model layout");
    assert_eq!(saved.len(), 3);
    assert!(!saved.contains_key("stale-unknown-id"));
    assert_eq!(saved.get(&acc.id), Some(&NodePosition { x: 40.0, y: 80.0 }));
    assert_eq!(
        saved.get(&opp.id),
        Some(&NodePosition { x: 420.0, y: 120.0 })
    );
    assert_eq!(
        saved.get(&dt.id),
        Some(&NodePosition { x: 800.0, y: 160.0 })
    );
    assert_eq!(session.data_model_snapshot().model_layout, saved);

    // Round-trip through .soqlbi Workbook preserves model_layout.
    let wb_path = tmp_dir.join("with-layout.soqlbi");
    session
        .save_workbook(Some(&wb_path))
        .expect("save workbook with layout");
    let (reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &cli).expect("reopen workbook with layout");
    assert_eq!(reopened.data_model_snapshot().model_layout, saved);

    // Round-trip through .soqlbit Template also preserves model_layout.
    let tpl_path = tmp_dir.join("with-layout.soqlbit");
    session
        .export_template(&tpl_path)
        .expect("export template with layout");
    let (reopened_tpl, open_res) =
        WorkbookSession::open_workbook(&tpl_path, &cli).expect("reopen template with layout");
    assert!(open_res.is_template);
    assert_eq!(reopened_tpl.data_model_snapshot().model_layout, saved);

    // Deleting a Derived Table prunes its layout entry.
    session
        .delete_derived_table(&dt.id)
        .expect("delete derived table");
    let after_dt_del = session.data_model_snapshot().model_layout;
    assert_eq!(after_dt_del.len(), 2);
    assert!(!after_dt_del.contains_key(&dt.id));

    // Deleting a raw Dataset (Query) prunes its layout entry.
    session.delete_query(&opp.id).expect("delete query");
    let after_q_del = session.data_model_snapshot().model_layout;
    assert_eq!(after_q_del.len(), 1);
    assert!(!after_q_del.contains_key(&opp.id));
    assert_eq!(
        after_q_del.get(&acc.id),
        Some(&NodePosition { x: 40.0, y: 80.0 })
    );

    let _ = std::fs::remove_dir_all(&tmp_dir);
}
