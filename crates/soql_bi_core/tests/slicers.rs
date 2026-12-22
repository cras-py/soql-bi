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
    Aggregation, BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, CrossFilter,
    DiscoveredSfOrg, FieldRef, FilterDirection, GridLayout, NumberFormat, RelationshipInput,
    SaveDerivedTableInput, SaveMeasureInput, SaveQueryInput, SlicerInput, SlicerMode,
    SlicerOptions, SlicerSelection, SortDirection, ValueField, VisualConfig, VisualData,
    VisualInput, WorkbookSession,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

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

fn describe_account() -> String {
    json!({
        "name": "Account",
        "fields": [
            { "name": "Id", "type": "id" },
            { "name": "Name", "type": "string" },
            { "name": "Industry", "type": "picklist" }
        ]
    })
    .to_string()
}

fn describe_opportunity() -> String {
    json!({
        "name": "Opportunity",
        "fields": [
            { "name": "Id", "type": "id" },
            { "name": "AccountId", "type": "reference" },
            { "name": "StageName", "type": "picklist" },
            { "name": "Amount", "type": "currency" },
            { "name": "CloseDate", "type": "date" },
            { "name": "CreatedDate", "type": "datetime" }
        ]
    })
    .to_string()
}

struct Fixture {
    session: WorkbookSession,
    server: MockServer,
    cli: MockCli,
    accounts_id: String,
    opps_id: String,
    targets_id: String,
    revenue_measure_id: String,
    report_id: String,
    page1_id: String,
    page2_id: String,
}

fn build_fixture() -> Fixture {
    let acc_soql = "SELECT Id, Name, Industry FROM Account";
    let opp_soql =
        "SELECT Id, AccountId, StageName, Amount, CloseDate, CreatedDate FROM Opportunity";

    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects/Account/describe".to_string(),
        (200, describe_account()),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Opportunity/describe".to_string(),
        (200, describe_opportunity()),
    );
    routes.insert(
        query_route(acc_soql),
        (
            200,
            json!({
                "totalSize": 4,
                "done": true,
                "records": [
                    { "Id": "A1", "Name": "Acme Tech", "Industry": "Technology" },
                    { "Id": "A2", "Name": "Beacon Bank", "Industry": "Finance" },
                    { "Id": "A3", "Name": "Cedar Health", "Industry": "Healthcare" },
                    { "Id": "A4", "Name": "Delta Unclassified", "Industry": null }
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
                "totalSize": 6,
                "done": true,
                "records": [
                    {
                        "Id": "O1", "AccountId": "A1", "StageName": "Closed Won",
                        "Amount": 100.0, "CloseDate": "2025-01-15",
                        "CreatedDate": "2025-01-10T09:00:00.000+0000"
                    },
                    {
                        "Id": "O2", "AccountId": "A1", "StageName": "Proposal",
                        "Amount": 250.0, "CloseDate": "2025-02-20",
                        "CreatedDate": "2025-02-10T14:00:00.000+0000"
                    },
                    {
                        "Id": "O3", "AccountId": "A2", "StageName": "Closed Won",
                        "Amount": 500.0, "CloseDate": "2025-03-15",
                        "CreatedDate": "2025-03-15T18:30:00.000+0000"
                    },
                    {
                        "Id": "O4", "AccountId": "A3", "StageName": "Negotiation",
                        "Amount": 50.0, "CloseDate": "2025-04-01",
                        "CreatedDate": "2025-04-01T10:00:00.000+0000"
                    },
                    {
                        "Id": "O5", "AccountId": "A4", "StageName": "Closed Lost",
                        "Amount": 300.0, "CloseDate": "2025-02-28",
                        "CreatedDate": "2025-02-28T23:15:00.000+0000"
                    },
                    {
                        "Id": "O6", "AccountId": null, "StageName": null,
                        "Amount": 75.0, "CloseDate": "2025-03-01",
                        "CreatedDate": "2025-03-01T12:00:00.000+0000"
                    }
                ]
            })
            .to_string(),
        ),
    );

    let server = MockServer::start(routes);
    let org = DiscoveredSfOrg {
        alias: Some("dev".into()),
        username: "dev@example.com".into(),
        org_id: "00D1".into(),
        instance_url: server.base_url.clone(),
        api_version: "64.0".into(),
        is_sandbox: true,
        connected_status: Some("Connected".into()),
    };
    let cli = MockCli {
        instance_url: server.base_url.clone(),
        local_orgs: vec![org.clone()],
    };

    let mut session = WorkbookSession::open_in_memory().unwrap();
    let conn = session.import_org_connection(Some("Dev".into()), org);

    let acc_q = session
        .create_query(SaveQueryInput {
            org_connection_id: conn.id.clone(),
            name: "Accounts".into(),
            soql: acc_soql.into(),
            max_rows: Some(1000),
        })
        .unwrap()
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: conn.id.clone(),
            name: "Opportunities".into(),
            soql: opp_soql.into(),
            max_rows: Some(1000),
        })
        .unwrap()
        .query;

    let cancel = Arc::new(AtomicBool::new(false));
    session
        .refresh_dataset(&cli, &acc_q.id, Arc::clone(&cancel), |_| {})
        .unwrap();
    session
        .refresh_dataset(&cli, &opp_q.id, Arc::clone(&cancel), |_| {})
        .unwrap();

    // Derived Table with per-account target so we test Slicers on & across Derived Tables too
    let dt = session
        .create_derived_table(SaveDerivedTableInput {
            name: "AccountTargets".into(),
            sql: "SELECT Id AS AccountId, CASE WHEN Industry = 'Technology' THEN 1000 WHEN Industry = 'Finance' THEN 600 ELSE 200 END AS Target FROM Accounts".into(),
        })
        .unwrap();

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
            to_dataset_id: dt.summary.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Bidirectional,
        })
        .unwrap();

    let revenue_measure = session
        .create_measure(SaveMeasureInput {
            name: "Total Revenue".into(),
            dataset_id: opp_q.id.clone(),
            expression: "SUM(Amount)".into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .unwrap();

    let report = session.create_report("Executive".into()).unwrap();
    let page1_id = report.pages[0].id.clone();
    let page2 = session.create_page(&report.id, "Page 2".into()).unwrap();

    Fixture {
        session,
        server,
        cli,
        accounts_id: acc_q.id,
        opps_id: opp_q.id,
        targets_id: dt.summary.id,
        revenue_measure_id: revenue_measure.id,
        report_id: report.id,
        page1_id,
        page2_id: page2.id,
    }
}

fn temp_file(stem: &str, ext: &str) -> PathBuf {
    let mut path = std::env::temp_dir();
    path.push(format!("soql_bi_{stem}_{}.{ext}", uuid::Uuid::new_v4()));
    path
}

#[test]
fn validates_slicer_crud_bounds_and_rejects_invalid_modes_or_ranges() {
    let mut fx = build_fixture();

    // Empty title
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "   ".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // Non-numeric column rejected for NumericRange
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Industry Range".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::NumericRange,
                selection: None,
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // Non-date column rejected for DateRange
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Amount Date".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::DateRange,
                selection: None,
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // Inverted numeric range rejected
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(500.0),
                    max: Some(100.0),
                }),
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // NaN / Infinity rejected
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let err = fx
            .session
            .save_slicer(
                &fx.report_id,
                &fx.page1_id,
                SlicerInput {
                    id: None,
                    title: "Amount".into(),
                    field: FieldRef::new(&fx.opps_id, "Amount"),
                    mode: SlicerMode::NumericRange,
                    selection: Some(SlicerSelection::NumericRange {
                        min: Some(bad),
                        max: None,
                    }),
                },
            )
            .unwrap_err();
        assert!(matches!(err, CoreError::InvalidSlicer(_)));
    }

    // Invalid date string & inverted date range rejected
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&fx.opps_id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: Some(SlicerSelection::DateRange {
                    start: Some("not-a-date".into()),
                    end: None,
                }),
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&fx.opps_id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: Some(SlicerSelection::DateRange {
                    start: Some("2025-05-01".into()),
                    end: Some("2025-01-01".into()),
                }),
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // Mode / selection mismatch rejected
    let err = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["100".into()],
                    include_null: false,
                }),
            },
        )
        .unwrap_err();
    assert!(matches!(err, CoreError::InvalidSlicer(_)));

    // Create categorical slicer with duplicate values -> deduplicated
    let created = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "  Industry  ".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into(), "Finance".into(), "Technology".into()],
                    include_null: false,
                }),
            },
        )
        .unwrap();
    assert_eq!(created.title, "Industry");
    assert_eq!(
        created.selection,
        Some(SlicerSelection::Categorical {
            values: vec!["Technology".into(), "Finance".into()],
            include_null: false,
        })
    );

    // Updating with empty selection collapses to None
    let updated = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(created.id.clone()),
                title: "Account Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec![],
                    include_null: false,
                }),
            },
        )
        .unwrap();
    assert_eq!(updated.id, created.id);
    assert_eq!(updated.title, "Account Industry");
    assert_eq!(updated.selection, None);

    // Re-select and clear via clear_page_slicers
    fx.session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(created.id.clone()),
                title: "Account Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into()],
                    include_null: false,
                }),
            },
        )
        .unwrap();
    let cleared_page = fx
        .session
        .clear_page_slicers(&fx.report_id, &fx.page1_id)
        .unwrap();
    assert_eq!(cleared_page.slicers.len(), 1);
    assert_eq!(cleared_page.slicers[0].selection, None);

    // Delete & not-found check
    fx.session
        .delete_slicer(&fx.report_id, &fx.page1_id, &created.id)
        .unwrap();
    let err = fx
        .session
        .delete_slicer(&fx.report_id, &fx.page1_id, &created.id)
        .unwrap_err();
    assert!(matches!(err, CoreError::SlicerNotFound(_)));
}

#[test]
fn filters_visuals_with_categorical_numeric_and_date_slicers_across_relationships_derived_tables_and_measures(
) {
    let mut fx = build_fixture();

    // KPI Card bound to Measure `Total Revenue` on Page 1
    let kpi_p1 = fx
        .session
        .save_visual(
            &fx.report_id,
            &fx.page1_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Total Revenue".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(fx.revenue_measure_id.clone()),
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Auto,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();

    // Multi-grain Combo chart combining Opportunities.Amount (Measure) and Derived Table AccountTargets.Target by Accounts.Industry
    let combo_p1 = fx
        .session
        .save_visual(
            &fx.report_id,
            &fx.page1_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Revenue vs Target".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(FieldRef::new(&fx.accounts_id, "Industry")),
                    legend: None,
                    column_values: vec![ValueField::new_measure(&fx.revenue_measure_id)],
                    line_values: vec![ValueField::new(
                        FieldRef::new(&fx.targets_id, "Target"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    // Page 2 KPI Card (should remain unaffected by Page 1 Slicers!)
    let kpi_p2 = fx
        .session
        .save_visual(
            &fx.report_id,
            &fx.page2_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Page 2 Revenue".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(fx.revenue_measure_id.clone()),
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Auto,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();

    // Baseline unfiltered total: 100 + 250 + 500 + 50 + 300 + 75 = 1275
    let query_kpi = |session: &WorkbookSession,
                     page_id: &str,
                     vid: &str,
                     cf: &[CrossFilter]|
     -> (Option<f64>, usize) {
        match session
            .query_visual(&fx.report_id, page_id, vid, cf, 0)
            .unwrap()
        {
            VisualData::KpiCard {
                value,
                applied_filter_count,
                ..
            } => (value, applied_filter_count),
            other => panic!("expected KpiCard, got {other:?}"),
        }
    };
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(1275.0), 0)
    );

    // 1. Categorical multi-select on parent Accounts.Industry -> propagates to Opportunities
    // Technology (100+250=350) + Finance (500) = 850
    let ind_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into(), "Finance".into()],
                    include_null: false,
                }),
            },
        )
        .unwrap();
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(850.0), 1)
    );
    // Page 2 is completely unaffected!
    assert_eq!(
        query_kpi(&fx.session, &fx.page2_id, &kpi_p2.id, &[]),
        (Some(1275.0), 0)
    );

    // Multi-grain Combo visual obeys Industry slicer across both Opportunities and Derived Table AccountTargets
    match fx
        .session
        .query_visual(&fx.report_id, &fx.page1_id, &combo_p1.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(categories.len(), 2);
            assert!(categories.contains(&"Technology".to_string()));
            assert!(categories.contains(&"Finance".to_string()));
            // Target series should sum 1000 for Technology and 600 for Finance
            let tech_idx = categories.iter().position(|c| c == "Technology").unwrap();
            let fin_idx = categories.iter().position(|c| c == "Finance").unwrap();
            assert_eq!(series[0].values[tech_idx], Some(350.0));
            assert_eq!(series[0].values[fin_idx], Some(500.0));
            assert_eq!(series[1].values[tech_idx], Some(1000.0));
            assert_eq!(series[1].values[fin_idx], Some(600.0));
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 2. Categorical multi-select WITH include_null: true on parent Accounts.Industry
    // Technology (350) + Account A4 Industry=NULL (300) + Orphan Opp O6 AccountId=NULL (75) = 725!
    fx.session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(ind_slicer.id.clone()),
                title: "Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into()],
                    include_null: true,
                }),
            },
        )
        .unwrap();
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(725.0), 1)
    );

    // AND-combined with ephemeral click CrossFilter on StageName = "Closed Won" -> only O1 (100)
    let cf = vec![CrossFilter {
        source_visual_id: "other-visual".into(),
        field: FieldRef::new(&fx.opps_id, "StageName"),
        value: Some("Closed Won".into()),
    }];
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &cf),
        (Some(100.0), 2)
    );

    // Clear Industry slicer before testing Numeric & Date ranges independently
    fx.session
        .clear_page_slicers(&fx.report_id, &fx.page1_id)
        .unwrap();

    // 3. Numeric Range Slicer on Opportunities.Amount (DECIMAL)
    let amt_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(100.0),
                    max: Some(300.0),
                }),
            },
        )
        .unwrap();
    // Inclusive [100, 300] matches O1 (100), O2 (250), O5 (300) = 650
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(650.0), 1)
    );

    // Open-ended min-only >= 250 -> O2 (250), O3 (500), O5 (300) = 1050
    fx.session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(amt_slicer.id.clone()),
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(250.0),
                    max: None,
                }),
            },
        )
        .unwrap();
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(1050.0), 1)
    );

    // 4. Bidirectional Slicer on Derived Table AccountTargets.Target >= 600
    // Propagates AccountTargets -> Accounts (bidirectional) -> Opportunities (single)!
    // Matches A1 (Target=1000 -> O1=100, O2=250) and A2 (Target=600 -> O3=500);
    // combined with Amount >= 250 -> O2 (250) + O3 (500) = 750!
    let target_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Target".into(),
                field: FieldRef::new(&fx.targets_id, "Target"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(600.0),
                    max: None,
                }),
            },
        )
        .unwrap();
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(750.0), 2)
    );

    fx.session
        .delete_slicer(&fx.report_id, &fx.page1_id, &amt_slicer.id)
        .unwrap();
    fx.session
        .delete_slicer(&fx.report_id, &fx.page1_id, &target_slicer.id)
        .unwrap();

    // 5. Date Range Slicer on DATE column (Opportunities.CloseDate)
    let close_date_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&fx.opps_id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: Some(SlicerSelection::DateRange {
                    start: Some("2025-02-01".into()),
                    end: Some("2025-03-15".into()),
                }),
            },
        )
        .unwrap();
    // Matches O2 (02-20: 250), O3 (03-15: 500), O5 (02-28: 300), O6 (03-01: 75) = 1125
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(1125.0), 1)
    );
    fx.session
        .delete_slicer(&fx.report_id, &fx.page1_id, &close_date_slicer.id)
        .unwrap();

    // 6. Date Range Slicer on TIMESTAMPTZ column (Opportunities.CreatedDate) with date-only end="2025-03-15"
    // Must INCLUDE O3 whose CreatedDate is 2025-03-15T18:30:00.000+0000!
    let created_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Created Date".into(),
                field: FieldRef::new(&fx.opps_id, "CreatedDate"),
                mode: SlicerMode::DateRange,
                selection: Some(SlicerSelection::DateRange {
                    start: Some("2025-03-01".into()),
                    end: Some("2025-03-15".into()),
                }),
            },
        )
        .unwrap();
    // Matches O6 (03-01T12:00: 75) and O3 (03-15T18:30: 500) = 575
    assert_eq!(
        query_kpi(&fx.session, &fx.page1_id, &kpi_p1.id, &[]),
        (Some(575.0), 1)
    );
    // Also verify query_slicer_options works cleanly on TIMESTAMPTZ columns
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &created_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::DateRange { min, max } => {
            assert_eq!(min.as_deref(), Some("2025-01-10"));
            assert_eq!(max.as_deref(), Some("2025-04-01"));
        }
        other => panic!("expected DateRange options for TIMESTAMPTZ, got {other:?}"),
    }
}

#[test]
fn cascades_sibling_slicers_ignores_cross_filters_handles_drift_and_persists_with_v1_compat() {
    let mut fx = build_fixture();

    let ind_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .unwrap();
    let stage_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Stage".into(),
                field: FieldRef::new(&fx.opps_id, "StageName"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .unwrap();
    let amt_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: None,
            },
        )
        .unwrap();
    let date_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&fx.opps_id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: None,
            },
        )
        .unwrap();

    // Unfiltered Stage options: 4 distinct non-null stages + 1 NULL row (O6)
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &stage_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::Categorical {
            options,
            has_null,
            null_count,
            total_distinct,
            truncated,
        } => {
            assert_eq!(total_distinct, 4);
            assert_eq!(options.len(), 4);
            assert!(has_null);
            assert_eq!(null_count, 1);
            assert!(!truncated);
            assert_eq!(options[0].value, "Closed Won");
            assert_eq!(options[0].count, 2);
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }

    // Search + limit / truncated on Categorical options
    match fx
        .session
        .query_slicer_options(
            &fx.report_id,
            &fx.page1_id,
            &stage_slicer.id,
            Some("closed"),
            Some(1),
        )
        .unwrap()
    {
        SlicerOptions::Categorical {
            options,
            total_distinct,
            truncated,
            ..
        } => {
            assert_eq!(total_distinct, 2); // Closed Won, Closed Lost
            assert_eq!(options.len(), 1);
            assert!(truncated);
            assert_eq!(options[0].value, "Closed Won");
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }

    // Activate Industry = ["Technology"] -> sibling Slicers on Opportunities cascade!
    fx.session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(ind_slicer.id.clone()),
                title: "Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into()],
                    include_null: false,
                }),
            },
        )
        .unwrap();

    // Industry slicer itself does NOT narrow on its own selection
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &ind_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::Categorical {
            total_distinct,
            has_null,
            ..
        } => {
            assert_eq!(total_distinct, 3); // Technology, Finance, Healthcare
            assert!(has_null); // A4
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }

    // Sibling Stage slicer cascades to only Technology Opportunities (O1: Closed Won, O2: Proposal)
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &stage_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::Categorical {
            options,
            has_null,
            total_distinct,
            ..
        } => {
            assert_eq!(total_distinct, 2);
            assert!(!has_null);
            let vals: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert!(vals.contains(&"Closed Won"));
            assert!(vals.contains(&"Proposal"));
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }

    // Sibling NumericRange cascades to [100.0, 250.0]
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &amt_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::NumericRange { min, max } => {
            assert_eq!(min, Some(100.0));
            assert_eq!(max, Some(250.0));
        }
        other => panic!("expected NumericRange options, got {other:?}"),
    }

    // Sibling DateRange cascades to ["2025-01-15", "2025-02-20"]
    match fx
        .session
        .query_slicer_options(&fx.report_id, &fx.page1_id, &date_slicer.id, None, None)
        .unwrap()
    {
        SlicerOptions::DateRange { min, max } => {
            assert_eq!(min.as_deref(), Some("2025-01-15"));
            assert_eq!(max.as_deref(), Some("2025-02-20"));
        }
        other => panic!("expected DateRange options, got {other:?}"),
    }

    // Persist to .soqlbi Workbook & .soqlbit Template and verify Slicers + active selections survive
    let wb_path = temp_file("slicer_wb", "soqlbi");
    let tpl_path = temp_file("slicer_tpl", "soqlbit");
    fx.session.save_workbook(Some(&wb_path)).unwrap();
    fx.session.export_template(&tpl_path).unwrap();

    let (reopened_wb, _) = WorkbookSession::open_workbook(&wb_path, &fx.cli).unwrap();
    let wb_reports = reopened_wb.list_reports();
    assert_eq!(wb_reports[0].pages[0].slicers.len(), 4);
    assert_eq!(
        wb_reports[0].pages[0].slicers[0].selection,
        Some(SlicerSelection::Categorical {
            values: vec!["Technology".into()],
            include_null: false,
        })
    );

    let (reopened_tpl, open_res) = WorkbookSession::open_workbook(&tpl_path, &fx.cli).unwrap();
    assert!(open_res.is_template);
    let tpl_reports = reopened_tpl.list_reports();
    assert_eq!(tpl_reports[0].pages[0].slicers.len(), 4);
    assert_eq!(
        tpl_reports[0].pages[0].slicers[0].selection,
        Some(SlicerSelection::Categorical {
            values: vec!["Technology".into()],
            include_null: false,
        })
    );
    let _ = std::fs::remove_file(&wb_path);
    let _ = std::fs::remove_file(&tpl_path);

    // Schema drift: refresh Accounts dropping Industry column -> non-destructive BrokenReferenceKind::Slicer warning
    let drifted_soql = "SELECT Id, Name FROM Account";
    fx.server.set_route(
        query_route(drifted_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [{ "Id": "A1", "Name": "Acme Tech" }]
        })
        .to_string(),
    );
    let acc_org_id = fx
        .session
        .get_query(&fx.accounts_id)
        .unwrap()
        .org_connection_id;
    fx.session
        .update_query(
            &fx.accounts_id,
            SaveQueryInput {
                org_connection_id: acc_org_id,
                name: "Accounts".into(),
                soql: drifted_soql.into(),
                max_rows: Some(1000),
            },
        )
        .unwrap();
    let cancel = Arc::new(AtomicBool::new(false));
    fx.session
        .refresh_dataset(&fx.cli, &fx.accounts_id, cancel, |_| {})
        .unwrap();

    let warnings = fx.session.data_model_snapshot().warnings;
    assert!(
        warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Slicer
                && w.target_id == ind_slicer.id
                && w.missing_column == "Industry"
        }),
        "expected Slicer schema drift warning, got: {warnings:?}"
    );

    // Clearing the drifted Slicer succeeds cleanly instead of failing with ColumnNotFound
    let cleared = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.page1_id,
            SlicerInput {
                id: Some(ind_slicer.id.clone()),
                title: "Industry".into(),
                field: FieldRef::new(&fx.accounts_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .unwrap();
    assert_eq!(cleared.selection, None);

    // Backwards compatibility: raw v1 .soqlbi archive without Page.slicers opens cleanly
    let v1_path = temp_file("v1_compat", "soqlbi");
    {
        let file = File::create(&v1_path).unwrap();
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        let v1_manifest = json!({
            "formatVersion": 1,
            "appVersion": "0.1.0",
            "savedAt": "2025-01-01T00:00:00Z",
            "orgConnections": [],
            "queries": [],
            "datasets": [],
            "relationships": [],
            "reports": [
                {
                    "id": "r-v1",
                    "name": "Legacy Report",
                    "pages": [
                        {
                            "id": "p-v1",
                            "name": "Page 1",
                            "visuals": []
                        }
                    ]
                }
            ]
        });
        zip.start_file("workbook.json", opts).unwrap();
        zip.write_all(
            serde_json::to_string_pretty(&v1_manifest)
                .unwrap()
                .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
    }

    let (v1_session, _) = WorkbookSession::open_workbook(&v1_path, &fx.cli).unwrap();
    let v1_reports = v1_session.list_reports();
    assert_eq!(v1_reports.len(), 1);
    assert_eq!(v1_reports[0].pages[0].slicers.len(), 0);
    let _ = std::fs::remove_file(&v1_path);
}
