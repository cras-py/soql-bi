use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    Aggregation, ChartSortBy, CliRunner, CoreError, CrossFilter, DatasetSummary, DiscoveredSfOrg,
    FetchedQueryData, FieldRef, FilterDirection, GridLayout, NumberFormat, QueryDefinition,
    RelationshipInput, SaveDerivedTableInput, SaveMeasureInput, SaveQueryInput, SlicerInput,
    SlicerMode, SlicerOptions, SlicerSelection, SortDirection, ValueField, VisualConfig,
    VisualData, VisualInput, WorkbookSession,
};

struct OfflineCli;

impl CliRunner for OfflineCli {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"other":[],"nonScratchOrgs":[]}}"#.to_string())
    }
}

const ACCOUNT_ROWS: usize = 10_000;
const OPPORTUNITY_ROWS: usize = 150_000;
const CASE_ROWS: usize = 30_000;

const INDUSTRIES: [&str; 6] = [
    "Technology",
    "Healthcare",
    "Finance",
    "Manufacturing",
    "Retail",
    "Energy",
];
const REGIONS: [&str; 4] = ["NA", "EMEA", "APAC", "LATAM"];
const STAGES: [&str; 5] = [
    "Prospecting",
    "Qualification",
    "Proposal",
    "Closed Won",
    "Closed Lost",
];
const PRIORITIES: [&str; 3] = ["Low", "Medium", "High"];
const CASE_STATUSES: [&str; 3] = ["New", "Working", "Closed"];

fn describe(name: &str, field_type: &str) -> (String, DescribeField) {
    (
        name.to_string(),
        DescribeField {
            name: name.to_string(),
            label: Some(name.to_string()),
            field_type: field_type.to_string(),
            precision: None,
            scale: None,
            relationship_name: None,
            reference_to: Vec::new(),
        },
    )
}

fn synthetic_date(idx: usize) -> String {
    let year = 2024 + (idx % 3);
    let month = 1 + ((idx / 3) % 12);
    let day = 1 + ((idx / 36) % 28);
    format!("{year:04}-{month:02}-{day:02}")
}

fn synthetic_timestamp(idx: usize) -> String {
    let date = synthetic_date(idx);
    let hour = idx % 24;
    let minute = (idx * 7) % 60;
    format!("{date}T{hour:02}:{minute:02}:00.000+0000")
}

fn build_accounts_dataset() -> (FlattenedDataset, HashMap<String, DescribeField>) {
    let columns = vec![
        "Id".to_string(),
        "Name".to_string(),
        "Industry".to_string(),
        "Region".to_string(),
        "AnnualRevenue".to_string(),
    ];
    let mut rows = Vec::with_capacity(ACCOUNT_ROWS);
    for i in 0..ACCOUNT_ROWS {
        let mut row = HashMap::with_capacity(5);
        row.insert("Id".to_string(), json!(format!("001ACC{i:06}")));
        row.insert("Name".to_string(), json!(format!("Account {i}")));
        row.insert(
            "Industry".to_string(),
            json!(INDUSTRIES[i % INDUSTRIES.len()]),
        );
        row.insert(
            "Region".to_string(),
            json!(REGIONS[(i / 6) % REGIONS.len()]),
        );
        row.insert(
            "AnnualRevenue".to_string(),
            json!(((i % 500) + 1) as f64 * 10_000.0),
        );
        rows.push(row);
    }

    let describes = HashMap::from([
        describe("Id", "id"),
        describe("Name", "string"),
        describe("Industry", "picklist"),
        describe("Region", "picklist"),
        describe("AnnualRevenue", "currency"),
    ]);

    (FlattenedDataset { columns, rows }, describes)
}

fn build_opportunities_dataset() -> (FlattenedDataset, HashMap<String, DescribeField>) {
    let columns = vec![
        "Id".to_string(),
        "AccountId".to_string(),
        "StageName".to_string(),
        "Amount".to_string(),
        "CloseDate".to_string(),
        "CreatedDate".to_string(),
        "IsWon".to_string(),
    ];
    let mut rows = Vec::with_capacity(OPPORTUNITY_ROWS);
    for i in 0..OPPORTUNITY_ROWS {
        let acct_idx = (i * 17) % ACCOUNT_ROWS;
        let stage = STAGES[i % STAGES.len()];
        let is_won = stage == "Closed Won";
        let amount = ((i % 200) + 1) as f64 * 1_250.0;

        let mut row: HashMap<String, Value> = HashMap::with_capacity(7);
        row.insert("Id".to_string(), json!(format!("006OPP{i:07}")));
        row.insert(
            "AccountId".to_string(),
            json!(format!("001ACC{acct_idx:06}")),
        );
        row.insert("StageName".to_string(), json!(stage));
        row.insert("Amount".to_string(), json!(amount));
        row.insert("CloseDate".to_string(), json!(synthetic_date(i)));
        row.insert("CreatedDate".to_string(), json!(synthetic_timestamp(i)));
        row.insert("IsWon".to_string(), json!(is_won));
        rows.push(row);
    }

    let describes = HashMap::from([
        describe("Id", "id"),
        describe("AccountId", "reference"),
        describe("StageName", "picklist"),
        describe("Amount", "currency"),
        describe("CloseDate", "date"),
        describe("CreatedDate", "datetime"),
        describe("IsWon", "boolean"),
    ]);

    (FlattenedDataset { columns, rows }, describes)
}

fn build_cases_dataset() -> (FlattenedDataset, HashMap<String, DescribeField>) {
    let columns = vec![
        "Id".to_string(),
        "AccountId".to_string(),
        "Priority".to_string(),
        "Status".to_string(),
        "CreatedDate".to_string(),
    ];
    let mut rows = Vec::with_capacity(CASE_ROWS);
    for i in 0..CASE_ROWS {
        let acct_idx = (i * 13) % ACCOUNT_ROWS;
        let mut row = HashMap::with_capacity(5);
        row.insert("Id".to_string(), json!(format!("500CAS{i:06}")));
        row.insert(
            "AccountId".to_string(),
            json!(format!("001ACC{acct_idx:06}")),
        );
        row.insert(
            "Priority".to_string(),
            json!(PRIORITIES[i % PRIORITIES.len()]),
        );
        row.insert(
            "Status".to_string(),
            json!(CASE_STATUSES[(i / 3) % CASE_STATUSES.len()]),
        );
        row.insert("CreatedDate".to_string(), json!(synthetic_timestamp(i)));
        rows.push(row);
    }

    let describes = HashMap::from([
        describe("Id", "id"),
        describe("AccountId", "reference"),
        describe("Priority", "picklist"),
        describe("Status", "picklist"),
        describe("CreatedDate", "datetime"),
    ]);

    (FlattenedDataset { columns, rows }, describes)
}

fn assert_within(stage: &str, elapsed: Duration, budget: Duration) {
    println!(
        "  [{stage}] {:.1} ms (budget: {:.0} ms)",
        elapsed.as_secs_f64() * 1_000.0,
        budget.as_secs_f64() * 1_000.0
    );
    assert!(
        elapsed <= budget,
        "{stage} exceeded latency budget: {:?} > {:?}",
        elapsed,
        budget
    );
}

fn store_synthetic_dataset(
    session: &mut WorkbookSession,
    org_id: &str,
    query: &QueryDefinition,
    max_rows: usize,
    dataset: FlattenedDataset,
    describes: HashMap<String, DescribeField>,
) -> DatasetSummary {
    session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(query.id.clone()),
            org_connection_id: org_id.to_string(),
            dataset_name: query.name.clone(),
            soql: query.soql.clone(),
            max_rows,
            dataset,
            describes,
        })
        .unwrap_or_else(|err| panic!("store {} failed: {err}", query.name))
}

#[test]
#[ignore = "150k-row synthetic analytical benchmark; run with: cargo test -p soql_bi_core --test perf_benchmark -- --ignored --nocapture"]
fn benchmark_150k_row_analytical_pipeline() {
    println!(
        "\n=== soql-bi 150k-Row Benchmark (Accounts={ACCOUNT_ROWS}, Opportunities={OPPORTUNITY_ROWS}, Cases={CASE_ROWS}) ==="
    );

    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Synthetic Org".into()),
        DiscoveredSfOrg {
            alias: Some("bench".into()),
            username: "bench@example.com".into(),
            org_id: "00DBENCH0000001".into(),
            instance_url: "https://bench.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    // 1. Materialize synthetic Datasets into DuckDB
    let t0 = Instant::now();
    let acct_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Industry, Region, AnnualRevenue FROM Account".into(),
            max_rows: Some(ACCOUNT_ROWS),
        })
        .expect("create Accounts query")
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, StageName, Amount, CloseDate, CreatedDate, IsWon FROM Opportunity".into(),
            max_rows: Some(OPPORTUNITY_ROWS),
        })
        .expect("create Opportunities query")
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Cases".into(),
            soql: "SELECT Id, AccountId, Priority, Status, CreatedDate FROM Case".into(),
            max_rows: Some(CASE_ROWS),
        })
        .expect("create Cases query")
        .query;

    let (acct_data, acct_desc) = build_accounts_dataset();
    let (opp_data, opp_desc) = build_opportunities_dataset();
    let (case_data, case_desc) = build_cases_dataset();
    println!(
        "  [Generate synthetic JSON rows] {:.1} ms",
        t0.elapsed().as_secs_f64() * 1_000.0
    );

    let t_load = Instant::now();
    let acct_ds = store_synthetic_dataset(
        &mut session,
        &org.id,
        &acct_q,
        ACCOUNT_ROWS,
        acct_data,
        acct_desc,
    );
    let opp_ds = store_synthetic_dataset(
        &mut session,
        &org.id,
        &opp_q,
        OPPORTUNITY_ROWS,
        opp_data,
        opp_desc,
    );
    let case_ds = store_synthetic_dataset(
        &mut session,
        &org.id,
        &case_q,
        CASE_ROWS,
        case_data,
        case_desc,
    );
    assert_eq!(acct_ds.row_count, ACCOUNT_ROWS);
    assert_eq!(opp_ds.row_count, OPPORTUNITY_ROWS);
    assert_eq!(case_ds.row_count, CASE_ROWS);
    assert_within(
        "DuckDB load 190k rows (3 Datasets)",
        t_load.elapsed(),
        Duration::from_secs(30),
    );

    // 2. Define Relationships
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("Accounts -> Opportunities relationship");
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: case_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("Accounts -> Cases relationship");

    // 3. Materialize a Derived Table joining Accounts + Opportunities
    let t_derived = Instant::now();
    let derived = session
        .create_derived_table(SaveDerivedTableInput {
            name: "Account Pipeline".into(),
            sql: r#"
                SELECT
                    a."Id" AS AccountId,
                    a."Industry" AS Industry,
                    a."Region" AS Region,
                    COUNT(o."Id") AS OppCount,
                    SUM(o."Amount") AS PipelineAmount
                FROM Accounts a
                LEFT JOIN Opportunities o ON a."Id" = o."AccountId"
                GROUP BY a."Id", a."Industry", a."Region"
            "#
            .into(),
        })
        .expect("create Derived Table");
    assert_eq!(derived.summary.row_count, ACCOUNT_ROWS);
    assert_within(
        "Derived Table materialization (150k join + GROUP BY)",
        t_derived.elapsed(),
        Duration::from_secs(5),
    );

    // 4. Define composed Measures across Opportunities and Cases
    let total_amount = session
        .create_measure(SaveMeasureInput {
            name: "Total Amount".into(),
            dataset_id: opp_ds.id.clone(),
            expression: r#"SUM("Amount")"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("Total Amount measure");
    let won_amount = session
        .create_measure(SaveMeasureInput {
            name: "Won Amount".into(),
            dataset_id: opp_ds.id.clone(),
            expression: r#"SUM(CASE WHEN "IsWon" THEN "Amount" ELSE 0 END)"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("Won Amount measure");
    let win_rate = session
        .create_measure(SaveMeasureInput {
            name: "Win Rate".into(),
            dataset_id: opp_ds.id.clone(),
            expression: "{{Won Amount}} / NULLIF({{Total Amount}}, 0)".into(),
            number_format: NumberFormat::Percent,
            decimals: Some(1),
        })
        .expect("Win Rate measure");
    let case_count = session
        .create_measure(SaveMeasureInput {
            name: "Case Count".into(),
            dataset_id: case_ds.id.clone(),
            expression: r#"COUNT("Id")"#.into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        })
        .expect("Case Count measure");

    // 5. Build a Report Page with Slicers and multi-grain Visuals
    let report = session
        .create_report("Executive Benchmark".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let industry_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Industry".into(),
                field: FieldRef::new(&acct_ds.id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Technology".into(), "Finance".into(), "Healthcare".into()],
                    include_null: false,
                }),
            },
        )
        .expect("industry slicer");
    let amount_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&opp_ds.id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(25_000.0),
                    max: Some(200_000.0),
                }),
            },
        )
        .expect("amount slicer");
    let close_date_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "CloseDate".into(),
                field: FieldRef::new(&opp_ds.id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: Some(SlicerSelection::DateRange {
                    start: Some("2025-01-01".into()),
                    end: Some("2026-12-31".into()),
                }),
            },
        )
        .expect("close date slicer");

    let combo_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Won Amount & Cases by Industry".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(FieldRef::new(&acct_ds.id, "Industry")),
                    legend: None,
                    column_values: vec![ValueField::new_measure(&won_amount.id)],
                    line_values: vec![ValueField::new_measure(&case_count.id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .expect("combo visual");

    let matrix_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Region x Stage Matrix".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&acct_ds.id, "Region")],
                    columns: vec![FieldRef::new(&opp_ds.id, "StageName")],
                    values: vec![
                        ValueField::new_measure(&total_amount.id),
                        ValueField::new_measure(&win_rate.id),
                    ],
                    sort_direction: SortDirection::Desc,
                    row_limit: 50,
                    column_limit: 25,
                    show_row_totals: true,
                    show_column_totals: true,
                },
            },
        )
        .expect("matrix visual");

    let kpi_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Win Rate KPI".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(win_rate.id.clone()),
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Auto,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .expect("kpi visual");

    let table_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Opportunities Detail".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_ds.id, "Id"),
                        FieldRef::new(&acct_ds.id, "Name"),
                        FieldRef::new(&acct_ds.id, "Industry"),
                        FieldRef::new(&opp_ds.id, "StageName"),
                        FieldRef::new(&opp_ds.id, "Amount"),
                        FieldRef::new(&opp_ds.id, "CloseDate"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_ds.id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 50,
                    show_totals: true,
                },
            },
        )
        .expect("table visual");

    // 6. Benchmark Visual queries + cascading Slicer option lookups
    let t_combo = Instant::now();
    let combo_data = session
        .query_visual(&report.id, &page_id, &combo_visual.id, &[], 0)
        .expect("query multi-grain combo");
    assert_within(
        "Multi-grain Combo Visual (Opportunities + Cases + 3 Slicers)",
        t_combo.elapsed(),
        Duration::from_secs(5),
    );
    match combo_data {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories.len(), 3);
            assert_eq!(series.len(), 2);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    let t_matrix = Instant::now();
    let matrix_data = session
        .query_visual(&report.id, &page_id, &matrix_visual.id, &[], 0)
        .expect("query matrix");
    assert_within(
        "Matrix Visual (Region x StageName + composed Measures + totals)",
        t_matrix.elapsed(),
        Duration::from_secs(5),
    );
    match matrix_data {
        VisualData::Matrix {
            rows, column_keys, ..
        } => {
            assert_eq!(rows.len(), REGIONS.len());
            assert_eq!(column_keys.len(), STAGES.len());
        }
        other => panic!("expected Matrix, got {other:?}"),
    }

    let t_kpi = Instant::now();
    let kpi_data = session
        .query_visual(
            &report.id,
            &page_id,
            &kpi_visual.id,
            &[CrossFilter {
                source_visual_id: combo_visual.id.clone(),
                field: FieldRef::new(&acct_ds.id, "Region"),
                value: Some("NA".into()),
            }],
            0,
        )
        .expect("query kpi");
    assert_within(
        "KPI Card (composed Win Rate + 3 Slicers + cross-filter)",
        t_kpi.elapsed(),
        Duration::from_secs(5),
    );
    match kpi_data {
        VisualData::KpiCard { value, .. } => {
            let v = value.expect("non-null win rate");
            assert!((0.15..=0.25).contains(&v), "unexpected win rate: {v}");
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    let t_table = Instant::now();
    let table_data = session
        .query_visual(&report.id, &page_id, &table_visual.id, &[], 0)
        .expect("query table");
    assert_within(
        "Table Visual (150k join + sort + totals + 3 Slicers)",
        t_table.elapsed(),
        Duration::from_secs(5),
    );
    match table_data {
        VisualData::Table {
            rows,
            total_rows,
            totals,
            ..
        } => {
            assert_eq!(rows.len(), 50);
            assert!(
                total_rows > 10_000,
                "expected >10k filtered rows, got {total_rows}"
            );
            assert!(totals.is_some());
        }
        other => panic!("expected Table, got {other:?}"),
    }

    let t_slicers = Instant::now();
    let ind_opts = session
        .query_slicer_options(&report.id, &page_id, &industry_slicer.id, None, None)
        .expect("industry slicer options");
    let amt_opts = session
        .query_slicer_options(&report.id, &page_id, &amount_slicer.id, None, None)
        .expect("amount slicer options");
    let date_opts = session
        .query_slicer_options(&report.id, &page_id, &close_date_slicer.id, None, None)
        .expect("date slicer options");
    assert_within(
        "Cascading Slicer options (Categorical + NumericRange + DateRange)",
        t_slicers.elapsed(),
        Duration::from_secs(5),
    );
    assert!(matches!(ind_opts, SlicerOptions::Categorical { .. }));
    assert!(matches!(amt_opts, SlicerOptions::NumericRange { .. }));
    assert!(matches!(date_opts, SlicerOptions::DateRange { .. }));

    // 7. Benchmark .soqlbi Workbook save + reopen round-trip with Parquet caches
    let tmp_path =
        std::env::temp_dir().join(format!("soql-bi-perf-bench-{}.soqlbi", std::process::id()));
    let t_save = Instant::now();
    session
        .save_workbook(Some(&tmp_path))
        .expect("save workbook");
    assert_within(
        "Save .soqlbi Workbook (Parquet export 200k total rows)",
        t_save.elapsed(),
        Duration::from_secs(15),
    );

    let t_open = Instant::now();
    let (reopened, _open_res) =
        WorkbookSession::open_workbook(&tmp_path, &OfflineCli).expect("reopen workbook");
    assert_eq!(reopened.data_model_snapshot().datasets.len(), 4);
    assert_within(
        "Open .soqlbi Workbook (Parquet hydrate 200k total rows)",
        t_open.elapsed(),
        Duration::from_secs(15),
    );

    let _ = std::fs::remove_file(&tmp_path);
}
