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
    BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, CrossFilter, DiscoveredSfOrg, FieldRef,
    FilterDirection, GridLayout, NumberFormat, RelationshipInput, SaveDerivedTableInput,
    SaveMeasureInput, SaveQueryInput, SortDirection, ValueField, VisualConfig, VisualData,
    VisualInput, WorkbookManifest, WorkbookSession,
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

struct OfflineCli;
impl CliRunner for OfflineCli {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Err(CoreError::SfCli("offline".into()))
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
    std::env::temp_dir().join(format!("soql-bi-m-test-{}-{name}", uuid::Uuid::new_v4()))
}

struct MeasureFixture {
    session: WorkbookSession,
    server: MockServer,
    cli: MockCli,
    org: DiscoveredSfOrg,
    conn_id: String,
    acc_id: String,
    opp_id: String,
    case_id: String,
}

fn setup_multi_grain_fixture() -> MeasureFixture {
    let acc_soql = "SELECT Id, Name, Industry FROM Account";
    let opp_soql = "SELECT Id, Name, AccountId, Amount, StageName, CloseDate FROM Opportunity";
    let case_soql = "SELECT Id, AccountId, Status, Priority FROM Case";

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
                    { "name": "StageName", "type": "string" },
                    { "name": "CloseDate", "type": "date" }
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
                    { "name": "AccountId", "type": "reference" },
                    { "name": "Status", "type": "string" },
                    { "name": "Priority", "type": "string" }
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
                    { "attributes": { "type": "Account" }, "Id": "001A", "Name": "Acme Corp", "Industry": "Tech" },
                    { "attributes": { "type": "Account" }, "Id": "001B", "Name": "Globex", "Industry": "Tech" },
                    { "attributes": { "type": "Account" }, "Id": "001C", "Name": "Initech", "Industry": "Finance" }
                ]
            })
            .to_string(),
        ),
    );
    // Tech: Acme (Won 1000, Lost 1000), Globex (Won 2000) -> Won 3000 / Total 4000 = 0.75
    // Finance: Initech (Won 500, Lost 1500) -> Won 500 / Total 2000 = 0.25
    // Grand total: Won 3500 / Total 6000 = 0.583333...
    routes.insert(
        query_route(opp_soql),
        (
            200,
            json!({
                "totalSize": 5,
                "done": true,
                "records": [
                    { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "D1", "AccountId": "001A", "Amount": 1000.00, "StageName": "Closed Won", "CloseDate": "2026-03-01" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0062", "Name": "D2", "AccountId": "001A", "Amount": 1000.00, "StageName": "Closed Lost", "CloseDate": "2026-04-01" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0063", "Name": "D3", "AccountId": "001B", "Amount": 2000.00, "StageName": "Closed Won", "CloseDate": "2026-05-01" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0064", "Name": "D4", "AccountId": "001C", "Amount": 500.00, "StageName": "Closed Won", "CloseDate": "2026-06-01" },
                    { "attributes": { "type": "Opportunity" }, "Id": "0065", "Name": "D5", "AccountId": "001C", "Amount": 1500.00, "StageName": "Closed Lost", "CloseDate": "2026-07-01" }
                ]
            })
            .to_string(),
        ),
    );
    // Cases: Tech has 2 Open + 1 Closed = 2 Open; Finance has 1 Open
    routes.insert(
        query_route(case_soql),
        (
            200,
            json!({
                "totalSize": 4,
                "done": true,
                "records": [
                    { "attributes": { "type": "Case" }, "Id": "5001", "AccountId": "001A", "Status": "Open", "Priority": "High" },
                    { "attributes": { "type": "Case" }, "Id": "5002", "AccountId": "001A", "Status": "Open", "Priority": "Low" },
                    { "attributes": { "type": "Case" }, "Id": "5003", "AccountId": "001B", "Status": "Closed", "Priority": "Low" },
                    { "attributes": { "type": "Case" }, "Id": "5004", "AccountId": "001C", "Status": "Open", "Priority": "High" }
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
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: conn.id.clone(),
            name: "Cases".to_string(),
            soql: case_soql.to_string(),
            max_rows: None,
        })
        .unwrap()
        .query;

    session
        .refresh_all_datasets(&cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();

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
            from_dataset_id: acc_q.id.clone(),
            from_column: "Id".to_string(),
            to_dataset_id: case_q.id.clone(),
            to_column: "AccountId".to_string(),
            filter_direction: FilterDirection::Single,
        })
        .unwrap();

    MeasureFixture {
        session,
        server,
        cli,
        org,
        conn_id: conn.id,
        acc_id: acc_q.id,
        opp_id: opp_q.id,
        case_id: case_q.id,
    }
}

#[test]
fn validates_measure_sql_composition_and_rejects_cycles_and_unsafe_expressions() {
    let mut fx = setup_multi_grain_fixture();

    // 1. Rejects unsafe SQL, subqueries, bare non-aggregates, non-numeric return types, and invalid names
    for bad_expr in [
        "   ",
        "\"Amount\"",
        "\"Amount\" * 2",
        "MAX(\"Name\")",
        "SUM(\"MissingCol\")",
        "SUM(\"Amount\"); DROP TABLE Accounts",
        "(SELECT COUNT(*) FROM Accounts)",
        "SUM(\"Amount\") + (TABLE Accounts)",
        "ROW_NUMBER() OVER ()",
        "SUM(SUM(\"Amount\")) OVER ()",
        "SUM(t0.\"Amount\")",
        "SUM(\"Amount\") /* /* */ ' */ + (SELECT COUNT(*) FROM duckdb_secrets()) -- '",
        "SUM(read_parquet('/etc/passwd'))",
        "SUM(\"read_parquet\"('/etc/passwd'))",
        "SUM(\"Amount\") + getenv('HOME')",
        "COUNT(1) FROM Opportunities",
        "{{Unclosed",
        "{{}}",
        "{{Does Not Exist}}",
    ] {
        let err = fx
            .session
            .create_measure(SaveMeasureInput {
                name: "Bad Measure".into(),
                dataset_id: fx.opp_id.clone(),
                expression: bad_expr.into(),
                number_format: NumberFormat::Auto,
                decimals: None,
            })
            .expect_err(&format!("expression should be rejected: {bad_expr}"));
        assert!(
            matches!(err, CoreError::InvalidMeasure(_)),
            "expected InvalidMeasure for `{bad_expr}`, got {err:?}"
        );
    }

    assert!(matches!(
        fx.session.create_measure(SaveMeasureInput {
            name: "Bad {{Name}}".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "COUNT(*)".into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        }),
        Err(CoreError::InvalidMeasure(_))
    ));

    // 2. Valid creation with EXTRACT(... FROM ...), FILTER (WHERE ...), and string literal containing `{{Self}}`
    let m_total = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Total Amount".into(),
            dataset_id: fx.opp_id.clone(),
            expression: r#"SUM(CASE WHEN EXTRACT(YEAR FROM "CloseDate") = 2026 AND "Name" <> '{{Total Amount}}' THEN "Amount" ELSE 0 END)"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create Total Amount");

    let m_won = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Won Amount".into(),
            dataset_id: fx.opp_id.clone(),
            expression: r#"SUM("Amount") FILTER (WHERE "StageName" = 'Closed Won')"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(2),
        })
        .expect("create Won Amount");

    // Duplicate name (case-insensitive) on same home table rejected
    assert!(matches!(
        fx.session.create_measure(SaveMeasureInput {
            name: "won amount".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "COUNT(*)".into(),
            number_format: NumberFormat::Number,
            decimals: None,
        }),
        Err(CoreError::InvalidMeasure(_))
    ));

    // Same exact name on a DIFFERENT home table is allowed!
    let m_same_name_other_table = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Won Amount".into(),
            dataset_id: fx.case_id.clone(),
            expression: "COUNT(*)".into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        })
        .expect("same Measure name on a different home table must succeed");
    fx.session
        .delete_measure(&m_same_name_other_table.id)
        .unwrap();

    let m_case_open = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Open Cases".into(),
            dataset_id: fx.case_id.clone(),
            expression: r#"COUNT(*) FILTER (WHERE "Status" = 'Open')"#.into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        })
        .expect("create Open Cases on Cases");

    // Cross-table Measure reference rejected with clear error
    let cross_err = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Cross Ref".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "{{Won Amount}} / NULLIF({{Open Cases}}, 0)".into(),
            number_format: NumberFormat::Number,
            decimals: Some(2),
        })
        .expect_err("cross-table measure reference must fail");
    assert!(
        matches!(cross_err, CoreError::InvalidMeasure(ref msg) if msg.contains("different home Dataset"))
    );

    // 3. Same-table composition with trailing `-- comment` inside composed Measure & `{{Ref}}` in comments
    let m_commented = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Commented Sum".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "SUM(\"Amount\") + 100 -- trailing comment with {{Loop}}".into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create measure ending in line comment");

    let m_win_rate = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Win Rate".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "100.0 * {{Won Amount}} / NULLIF({{Total Amount}}, 0) /* {{Ignored}} */"
                .into(),
            number_format: NumberFormat::Percent,
            decimals: Some(1),
        })
        .expect("create Win Rate composed measure");

    // Live validation works even when name is empty (no spurious duplicate-name error)
    let live_ok = fx.session.validate_measure(
        &SaveMeasureInput {
            name: "".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "{{Commented Sum}} * 2".into(),
            number_format: NumberFormat::Number,
            decimals: Some(1),
        },
        None,
    );
    assert!(live_ok.valid, "live validation failed: {:?}", live_ok.error);
    assert!(live_ok.resolved_sql.is_some());

    // Renaming a Measure automatically rewrites dependent same-table `{{Old Name}}` references!
    let renamed_total = fx
        .session
        .update_measure(
            &m_total.id,
            SaveMeasureInput {
                name: "Pipeline Total".into(),
                dataset_id: fx.opp_id.clone(),
                expression: m_total.expression.clone(),
                number_format: NumberFormat::Currency,
                decimals: Some(0),
            },
        )
        .expect("rename Total Amount -> Pipeline Total");
    assert_eq!(renamed_total.name, "Pipeline Total");
    let updated_wr = fx
        .session
        .list_measures()
        .into_iter()
        .find(|m| m.id == m_win_rate.id)
        .unwrap();
    assert!(
        updated_wr.expression.contains("{{Pipeline Total}}"),
        "expected Win Rate expression to rewrite reference, got: {}",
        updated_wr.expression
    );

    // 4. Rejects direct self-cycle, 2-hop cycle, and 3-hop cycle (M1 -> M2 -> M3 -> M1)
    let self_cycle = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Loop".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "{{Loop}} + 1".into(),
            number_format: NumberFormat::Number,
            decimals: None,
        })
        .expect_err("self cycle must fail");
    assert!(matches!(self_cycle, CoreError::MeasureCycle(_)));

    let cycle_2hop = fx
        .session
        .update_measure(
            &m_won.id,
            SaveMeasureInput {
                name: m_won.name.clone(),
                dataset_id: fx.opp_id.clone(),
                expression: "{{Win Rate}} * 1000".into(),
                number_format: NumberFormat::Currency,
                decimals: Some(2),
            },
        )
        .expect_err("2-hop cycle Won Amount -> Win Rate -> Won Amount must fail");
    assert!(matches!(cycle_2hop, CoreError::MeasureCycle(_)));

    let m_tier3 = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Tier3".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "{{Win Rate}} * 2".into(),
            number_format: NumberFormat::Number,
            decimals: None,
        })
        .unwrap();
    let cycle_3hop = fx
        .session
        .update_measure(
            &m_won.id,
            SaveMeasureInput {
                name: m_won.name.clone(),
                dataset_id: fx.opp_id.clone(),
                expression: "{{Tier3}} + 1".into(),
                number_format: NumberFormat::Currency,
                decimals: Some(2),
            },
        )
        .expect_err("3-hop cycle Won Amount -> Tier3 -> Win Rate -> Won Amount must fail");
    assert!(matches!(cycle_3hop, CoreError::MeasureCycle(_)));
    fx.session.delete_measure(&m_tier3.id).unwrap();
    fx.session.delete_measure(&m_commented.id).unwrap();

    // Unused bindings check
    assert_eq!(fx.session.list_measures().len(), 4);
    assert_ne!(m_total.id, m_case_open.id);
    assert_ne!(m_win_rate.id, m_won.id);
}

#[test]
fn evaluates_measures_across_visuals_multi_grain_cross_filters_drift_and_persistence() {
    let mut fx = setup_multi_grain_fixture();

    let m_total = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Total Amount".into(),
            dataset_id: fx.opp_id.clone(),
            expression: r#"SUM("Amount")"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .unwrap();
    let m_won = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Won Amount".into(),
            dataset_id: fx.opp_id.clone(),
            expression: r#"SUM(CASE WHEN "StageName" = 'Closed Won' THEN "Amount" ELSE 0 END)"#
                .into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .unwrap();
    let m_win_rate = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Win Rate".into(),
            dataset_id: fx.opp_id.clone(),
            expression: "{{Won Amount}} / NULLIF({{Total Amount}}, 0)".into(),
            number_format: NumberFormat::Percent,
            decimals: Some(1),
        })
        .unwrap();
    let m_open_cases = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Open Cases".into(),
            dataset_id: fx.case_id.clone(),
            expression: r#"COUNT(*) FILTER (WHERE "Status" = 'Open')"#.into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        })
        .unwrap();

    // Also anchor a Measure to a Derived Table!
    let dt_high_val = fx
        .session
        .create_derived_table(SaveDerivedTableInput {
            name: "Large Deals".into(),
            sql:
                r#"SELECT "Id", "AccountId", "Amount" FROM "Opportunities" WHERE "Amount" >= 1000"#
                    .into(),
        })
        .unwrap();
    let m_large_avg = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Avg Large Deal".into(),
            dataset_id: dt_high_val.definition.id.clone(),
            expression: r#"AVG("Amount")"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(2),
        })
        .unwrap();

    let report = fx.session.create_report("Measures Report".into()).unwrap();
    let page_id = report.pages[0].id.clone();

    // 1. KPI Card inherits Measure format & decimals when Auto/None, and honors explicit override
    let kpi_inherit = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Headline Win Rate".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(m_win_rate.id.clone()),
                    aggregation: Default::default(),
                    format: NumberFormat::Auto,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &kpi_inherit.id, &[], 0)
        .unwrap()
    {
        VisualData::KpiCard {
            value_label,
            value,
            format,
            decimals,
            ..
        } => {
            assert_eq!(value_label, "Win Rate");
            assert!((value.unwrap() - (3500.0 / 6000.0)).abs() < 1e-6);
            assert_eq!(format, NumberFormat::Percent);
            assert_eq!(decimals, Some(1));
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // KPI override + CrossFilter (Tech only -> 3000 / 4000 = 0.75)
    let kpi_override = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Overridden Win Rate".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(m_win_rate.id.clone()),
                    aggregation: Default::default(),
                    format: NumberFormat::Number,
                    decimals: Some(3),
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();
    let tech_filter = vec![CrossFilter {
        source_visual_id: "src-1".into(),
        field: FieldRef::new(&fx.acc_id, "Industry"),
        value: Some("Tech".into()),
    }];
    match fx
        .session
        .query_visual(&report.id, &page_id, &kpi_override.id, &tech_filter, 0)
        .unwrap()
    {
        VisualData::KpiCard {
            value,
            format,
            decimals,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert!((value.unwrap() - 0.75).abs() < 1e-6);
            assert_eq!(format, NumberFormat::Number);
            assert_eq!(decimals, Some(3));
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // 2. Derived Table Measure KPI (Deals >= 1000: 1000, 1000, 2000, 1500 -> AVG = 1375.0)
    let kpi_dt = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Avg Large Deal".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(m_large_avg.id.clone()),
                    aggregation: Default::default(),
                    format: NumberFormat::Auto,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &kpi_dt.id, &[], 0)
        .unwrap()
    {
        VisualData::KpiCard { value, format, .. } => {
            assert!((value.unwrap() - 1375.0).abs() < 1e-6);
            assert_eq!(format, NumberFormat::Currency);
        }
        other => panic!("expected KpiCard for DT measure, got {other:?}"),
    }

    // 3. Multi-grain Combo Visual: Opportunities Measure (Win Rate) + Cases Measure (Open Cases) grouped by Accounts.Industry!
    let combo = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Open Cases vs Win Rate by Industry".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(FieldRef::new(&fx.acc_id, "Industry")),
                    legend: None,
                    column_values: vec![ValueField::new_measure(&m_open_cases.id)],
                    line_values: vec![ValueField::new_measure(&m_win_rate.id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &combo.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Tech", "Finance"]);
            assert_eq!(series.len(), 2);
            // Open Cases (Cases grain): Tech = 2, Finance = 1 (zero fan-out despite 3 Tech opps!)
            assert_eq!(series[0].name, "Open Cases");
            assert_eq!(series[0].number_format, Some(NumberFormat::Number));
            assert!((series[0].values[0].unwrap() - 2.0).abs() < 1e-6);
            assert!((series[0].values[1].unwrap() - 1.0).abs() < 1e-6);
            // Win Rate (Opportunities grain): Tech = 0.75, Finance = 0.25
            assert_eq!(series[1].name, "Win Rate");
            assert_eq!(series[1].number_format, Some(NumberFormat::Percent));
            assert_eq!(series[1].decimals, Some(1));
            assert!((series[1].values[0].unwrap() - 0.75).abs() < 1e-6);
            assert!((series[1].values[1].unwrap() - 0.25).abs() < 1e-6);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 4. Distribution (Pie) with Measure
    let pie = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Won Amount by Industry".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Pie {
                    dimension: Some(FieldRef::new(&fx.acc_id, "Industry")),
                    value_field: None,
                    measure_id: Some(m_won.id.clone()),
                    aggregation: Default::default(),
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &pie.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Tech", "Finance"]);
            assert!((series[0].values[0].unwrap() - 3000.0).abs() < 1e-6);
            assert!((series[0].values[1].unwrap() - 500.0).abs() < 1e-6);
        }
        other => panic!("expected SeriesChart for Pie, got {other:?}"),
    }

    // 5. Matrix with Measures verifies exact ratio-of-sums in totals & Measure numberFormat propagation
    let matrix = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Industry Matrix".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&fx.acc_id, "Industry")],
                    columns: vec![],
                    values: vec![
                        ValueField::new_measure(&m_won.id),
                        ValueField::new_measure(&m_win_rate.id),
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
    match fx
        .session
        .query_visual(&report.id, &page_id, &matrix.id, &[], 0)
        .unwrap()
    {
        VisualData::Matrix {
            value_specs,
            rows,
            grand_totals,
            ..
        } => {
            assert_eq!(value_specs[0].label, "Won Amount");
            assert_eq!(value_specs[0].number_format, NumberFormat::Currency);
            assert_eq!(value_specs[1].label, "Win Rate");
            assert_eq!(value_specs[1].number_format, NumberFormat::Percent);
            assert_eq!(rows[0].row_keys, vec!["Tech"]);
            assert!((rows[0].cells[0][1].unwrap() - 0.75).abs() < 1e-6);
            // Grand total Win Rate is exact 3500 / 6000 = 0.583333..., NOT avg(0.75, 0.25) = 0.50!
            assert!((grand_totals[1].unwrap() - (3500.0 / 6000.0)).abs() < 1e-6);
        }
        other => panic!("expected Matrix, got {other:?}"),
    }

    // 6. Scatter: row-level without Detail prompts for Detail; grouped with Detail evaluates multi-grain Measures!
    let scatter_row = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Ungrouped Measure Scatter".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Scatter {
                    detail: None,
                    legend: None,
                    x_field: Some(ValueField::new_measure(&m_won.id)),
                    y_field: Some(ValueField::new_measure(&m_open_cases.id)),
                    size_field: None,
                    limit: 50,
                },
            },
        )
        .unwrap();
    assert!(matches!(
        fx.session
            .query_visual(&report.id, &page_id, &scatter_row.id, &[], 0)
            .unwrap(),
        VisualData::Incomplete { .. }
    ));

    let scatter_grouped = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Grouped Measure Scatter".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Scatter {
                    detail: Some(FieldRef::new(&fx.acc_id, "Name")),
                    legend: None,
                    x_field: Some(ValueField::new_measure(&m_won.id)),
                    y_field: Some(ValueField::new_measure(&m_open_cases.id)),
                    size_field: None,
                    limit: 50,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &scatter_grouped.id, &[], 0)
        .unwrap()
    {
        VisualData::Scatter {
            x_label,
            y_label,
            series,
            ..
        } => {
            assert_eq!(x_label, "Won Amount");
            assert_eq!(y_label, "Open Cases");
            let pts = &series[0].points;
            let acme = pts
                .iter()
                .find(|p| p.label.as_deref() == Some("Acme Corp"))
                .unwrap();
            assert!((acme.x - 1000.0).abs() < 1e-6);
            assert!((acme.y - 2.0).abs() < 1e-6);
        }
        other => panic!("expected Scatter, got {other:?}"),
    }

    // 6b. Legend-split ClusteredColumn + Legacy BarChart + NaN-safe sorting
    let legend_col = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Amount by Industry and Stage".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&fx.acc_id, "Industry")),
                    legend: Some(FieldRef::new(&fx.opp_id, "StageName")),
                    values: vec![ValueField::new_measure(&m_total.id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &legend_col.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Tech", "Finance"]);
            assert_eq!(series.len(), 2);
            assert_eq!(series[0].number_format, Some(NumberFormat::Currency));
        }
        other => panic!("expected legend SeriesChart, got {other:?}"),
    }

    let legacy_bar = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Legacy Bar Won".into(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&fx.acc_id, "Industry")),
                    value_field: None,
                    measure_id: Some(m_won.id.clone()),
                    aggregation: Default::default(),
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &legacy_bar.id, &[], 0)
        .unwrap()
    {
        VisualData::BarChart {
            value_label,
            values,
            number_format,
            ..
        } => {
            assert_eq!(value_label, "Won Amount");
            assert_eq!(number_format, Some(NumberFormat::Currency));
            assert!((values[0].unwrap() - 3000.0).abs() < 1e-6);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // Measure that yields NaN on some buckets (0.0 / 0.0) sanitizes cleanly to None without panicking sort
    let m_nan = fx
        .session
        .create_measure(SaveMeasureInput {
            name: "Safe NaN Ratio".into(),
            dataset_id: fx.opp_id.clone(),
            expression: r#"CASE WHEN SUM("Amount") = 2000 THEN 0.0 / 0.0 ELSE SUM("Amount") END"#
                .into(),
            number_format: NumberFormat::Number,
            decimals: Some(2),
        })
        .unwrap();
    let nan_chart = fx
        .session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "NaN Safe".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&fx.acc_id, "Industry")),
                    legend: None,
                    values: vec![ValueField::new_measure(&m_nan.id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .unwrap();
    match fx
        .session
        .query_visual(&report.id, &page_id, &nan_chart.id, &[], 0)
        .unwrap()
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Tech", "Finance"]);
            assert!((series[0].values[0].unwrap() - 4000.0).abs() < 1e-6);
            assert_eq!(series[0].values[1], None);
        }
        other => panic!("expected NaN-safe SeriesChart, got {other:?}"),
    }
    fx.session.delete_measure(&m_nan.id).unwrap();
    fx.session
        .delete_visual(&report.id, &page_id, &nan_chart.id)
        .unwrap();

    // 7. Save .soqlbi Workbook & .soqlbit Template -> reopen -> Measures & Visuals work identically
    let wb_path = temp_file("measures.soqlbi");
    fx.session.save_workbook(Some(&wb_path)).unwrap();
    let (reopened_wb, _) = WorkbookSession::open_workbook(&wb_path, &OfflineCli).unwrap();
    assert_eq!(reopened_wb.list_measures().len(), 5);
    match reopened_wb
        .query_visual(&report.id, &page_id, &kpi_inherit.id, &[], 0)
        .unwrap()
    {
        VisualData::KpiCard { value, .. } => {
            assert!((value.unwrap() - (3500.0 / 6000.0)).abs() < 1e-6);
        }
        other => panic!("expected offline KpiCard, got {other:?}"),
    }

    let tpl_path = temp_file("measures.soqlbit");
    fx.session.export_template(&tpl_path).unwrap();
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
        assert_eq!(manifest.measures.len(), 5);
    }
    let (mut opened_tpl, open_res) =
        WorkbookSession::open_workbook(&tpl_path, &OfflineCli).unwrap();
    assert!(open_res.is_template);
    assert_eq!(opened_tpl.list_measures().len(), 5);
    opened_tpl
        .remap_org_connection(&fx.conn_id, fx.org.clone())
        .unwrap();
    opened_tpl
        .refresh_all_datasets(&fx.cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();
    match opened_tpl
        .query_visual(&report.id, &page_id, &kpi_inherit.id, &[], 0)
        .unwrap()
    {
        VisualData::KpiCard { value, .. } => {
            assert!((value.unwrap() - (3500.0 / 6000.0)).abs() < 1e-6);
        }
        other => panic!("expected remapped template KpiCard, got {other:?}"),
    }

    // 8. Schema drift: drop `StageName` from Opportunities -> Won Amount & composed Win Rate break non-destructively!
    let dropped_soql = "SELECT Id, Name, AccountId, Amount, CloseDate FROM Opportunity";
    fx.server.set_route(
        query_route(dropped_soql),
        200,
        json!({
            "totalSize": 1,
            "done": true,
            "records": [
                { "attributes": { "type": "Opportunity" }, "Id": "0061", "Name": "D1", "AccountId": "001A", "Amount": 1000.00, "CloseDate": "2026-03-01" }
            ]
        })
        .to_string(),
    );
    fx.session
        .update_query(
            &fx.opp_id,
            SaveQueryInput {
                org_connection_id: fx.conn_id.clone(),
                name: "Opportunities".into(),
                soql: dropped_soql.into(),
                max_rows: None,
            },
        )
        .unwrap();
    let drift_outcome = fx
        .session
        .refresh_all_datasets(&fx.cli, 2, Arc::new(AtomicBool::new(false)), |_| {})
        .unwrap();
    assert!(drift_outcome
        .warnings
        .iter()
        .any(|w| { w.target_kind == BrokenReferenceKind::Measure && w.target_id == m_won.id }));
    assert!(drift_outcome.warnings.iter().any(|w| {
        w.target_kind == BrokenReferenceKind::Measure && w.target_id == m_win_rate.id
    }));
    assert!(drift_outcome.warnings.iter().any(|w| {
        w.target_kind == BrokenReferenceKind::Visual && w.target_id == kpi_inherit.id
    }));
    // Measures remain preserved (non-destructive)
    assert_eq!(fx.session.list_measures().len(), 5);

    // Deleting a Measure removes it and flags Visuals that still reference it
    fx.session.delete_measure(&m_won.id).unwrap();
    assert_eq!(fx.session.list_measures().len(), 4);
    let after_delete_warnings = fx.session.schema_drift_warnings();
    assert!(
        after_delete_warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == pie.id
                && w.message.contains("missing Measure")
        }),
        "expected missing Measure warning for Pie Visual, got {after_delete_warnings:?}"
    );

    // 9. Raw v1 .soqlbi archive without `measures` or `measureId` opens cleanly
    let v1_path = temp_file("raw_v1_no_measures.soqlbi");
    {
        let file = File::create(&v1_path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        zip.start_file("workbook.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        let raw_v1 = json!({
            "formatVersion": 1,
            "orgConnections": [],
            "queries": [],
            "datasets": [],
            "relationships": [],
            "reports": [
                {
                    "id": "r1",
                    "name": "Legacy",
                    "pages": [{
                        "id": "p1",
                        "name": "Page 1",
                        "visuals": [{
                            "id": "v1",
                            "title": "Legacy KPI",
                            "layout": { "colSpan": 4, "rowSpan": 1 },
                            "config": {
                                "kind": "kpiCard",
                                "valueField": { "datasetId": "d1", "column": "Amount" },
                                "aggregation": "sum",
                                "format": "currency",
                                "decimals": 0,
                                "prefix": null,
                                "suffix": null
                            }
                        }]
                    }]
                }
            ]
        });
        zip.write_all(serde_json::to_string_pretty(&raw_v1).unwrap().as_bytes())
            .unwrap();
        zip.finish().unwrap();
    }
    let (v1_session, _) = WorkbookSession::open_workbook(&v1_path, &OfflineCli).unwrap();
    assert!(v1_session.list_measures().is_empty());

    let _ = std::fs::remove_file(&wb_path);
    let _ = std::fs::remove_file(&tpl_path);
    let _ = std::fs::remove_file(&v1_path);
}
