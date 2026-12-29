use std::collections::HashMap;
use std::fs::File;
use std::io::Write;

use serde_json::{json, Value};
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    date_bucket_to_iso_range, date_bucket_to_iso_range_with_calendar, Aggregation, ChartSortBy,
    CliRunner, CoreError, CrossFilter, DateGranularity, DiscoveredSfOrg, FetchedQueryData,
    FieldRef, FilterDirection, FiscalCalendar, FiscalYearNaming, GridLayout, NumberFormat,
    RelationshipInput, SaveMeasureInput, SaveQueryInput, SortDirection, ValueField, VisualConfig,
    VisualData, VisualInput, WorkbookSession,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

struct OfflineCli;

impl CliRunner for OfflineCli {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"other":[],"nonScratchOrgs":[]}}"#.to_string())
    }
}

struct BucketCase<'a> {
    column: &'a str,
    granularity: DateGranularity,
    expected_label: &'a str,
    expected_pairs: Vec<(&'a str, f64)>,
}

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

fn seed_date_model() -> (WorkbookSession, String, String, String) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Date Org".into()),
        DiscoveredSfOrg {
            alias: Some("date-org".into()),
            username: "date@example.com".into(),
            org_id: "00DDATE00000001".into(),
            instance_url: "https://date.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    let acct_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Industry, CreatedDate FROM Account".into(),
            max_rows: None,
        })
        .expect("create Accounts query")
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql:
                "SELECT Id, AccountId, StageName, Amount, CloseDate, CreatedDate FROM Opportunity"
                    .into(),
            max_rows: None,
        })
        .expect("create Opportunities query")
        .query;
    let case_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Cases".into(),
            soql: "SELECT Id, AccountId, Priority FROM Case".into(),
            max_rows: None,
        })
        .expect("create Cases query")
        .query;

    let acct_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(acct_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: acct_q.name.clone(),
            soql: acct_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "Name".into(),
                    "Industry".into(),
                    "CreatedDate".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("A1")),
                        ("Name".into(), json!("Acme")),
                        ("Industry".into(), json!("Tech")),
                        ("CreatedDate".into(), json!("2024-06-15T08:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A2")),
                        ("Name".into(), json!("Globex")),
                        ("Industry".into(), json!("Finance")),
                        ("CreatedDate".into(), json!("2025-01-10T12:00:00.000+0000")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("Industry", "picklist"),
                describe("CreatedDate", "datetime"),
            ]),
        })
        .expect("store Accounts");

    let opp_rows: Vec<HashMap<String, Value>> = vec![
        // 2024-12-30 is Monday of ISO week 2025-W01 (tests ISO week-year boundary!)
        HashMap::from([
            ("Id".into(), json!("O1")),
            ("AccountId".into(), json!("A1")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(100.0)),
            ("CloseDate".into(), json!("2024-12-30")),
            ("CreatedDate".into(), json!("2024-12-30T10:00:00.000+0000")),
        ]),
        // 2025-01-15 (Q1, Jan, 2025-W03)
        HashMap::from([
            ("Id".into(), json!("O2")),
            ("AccountId".into(), json!("A1")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(250.0)),
            ("CloseDate".into(), json!("2025-01-15")),
            ("CreatedDate".into(), json!("2025-01-15T14:30:00.000+0000")),
        ]),
        // 2025-02-20 (Q1, Feb, 2025-W08)
        HashMap::from([
            ("Id".into(), json!("O3")),
            ("AccountId".into(), json!("A2")),
            ("StageName".into(), json!("Proposal")),
            ("Amount".into(), json!(400.0)),
            ("CloseDate".into(), json!("2025-02-20")),
            ("CreatedDate".into(), json!("2025-02-20T23:30:00.000-0500")), // UTC: 2025-02-21T04:30:00Z
        ]),
        // 2025-04-10 (Q2, Apr, 2025-W15)
        HashMap::from([
            ("Id".into(), json!("O4")),
            ("AccountId".into(), json!("A2")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(600.0)),
            ("CloseDate".into(), json!("2025-04-10")),
            ("CreatedDate".into(), json!("2025-04-10T09:15:00.000+0000")),
        ]),
        // NULL dates -> "(Blank)"
        HashMap::from([
            ("Id".into(), json!("O5")),
            ("AccountId".into(), json!("A1")),
            ("StageName".into(), json!("Prospecting")),
            ("Amount".into(), json!(50.0)),
            ("CloseDate".into(), Value::Null),
            ("CreatedDate".into(), Value::Null),
        ]),
    ];

    let opp_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(opp_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: opp_q.name.clone(),
            soql: opp_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "AccountId".into(),
                    "StageName".into(),
                    "Amount".into(),
                    "CloseDate".into(),
                    "CreatedDate".into(),
                ],
                rows: opp_rows,
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("CloseDate", "date"),
                describe("CreatedDate", "datetime"),
            ]),
        })
        .expect("store Opportunities");

    let case_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(case_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: case_q.name.clone(),
            soql: case_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "AccountId".into(), "Priority".into()],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("C1")),
                        ("AccountId".into(), json!("A1")),
                        ("Priority".into(), json!("High")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("C2")),
                        ("AccountId".into(), json!("A1")),
                        ("Priority".into(), json!("Low")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("C3")),
                        ("AccountId".into(), json!("A2")),
                        ("Priority".into(), json!("High")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("Priority", "picklist"),
            ]),
        })
        .expect("store Cases");

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Bidirectional,
        })
        .expect("create Accounts <-> Opportunities relationship");

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: case_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create Accounts -> Cases relationship");

    (session, acct_ds.id, opp_ds.id, case_ds.id)
}

#[test]
fn date_bucket_to_iso_range_handles_all_granularities_and_iso_week_edges() {
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Year, "2025"),
        Some(("2025-01-01".into(), "2025-12-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Quarter, "2025-Q1"),
        Some(("2025-01-01".into(), "2025-03-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Quarter, "2025-Q4"),
        Some(("2025-10-01".into(), "2025-12-31".into()))
    );
    // Leap-year February vs non-leap February
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Month, "2024-02"),
        Some(("2024-02-01".into(), "2024-02-29".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Month, "2025-02"),
        Some(("2025-02-01".into(), "2025-02-28".into()))
    );
    // ISO 8601 week boundary: 2025-W01 starts Monday 2024-12-30
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Week, "2025-W01"),
        Some(("2024-12-30".into(), "2025-01-05".into()))
    );
    // 2020 has 53 ISO weeks; 2025 only has 52 ISO weeks
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Week, "2020-W53"),
        Some(("2020-12-28".into(), "2021-01-03".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Week, "2025-W53"),
        None
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Day, "2025-02-28"),
        Some(("2025-02-28".into(), "2025-02-28".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Day, "2025-02-29"),
        None
    );
    // Reject malformed signed tokens across all granularities
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Quarter, "+202-Q1"),
        None
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Month, "2025-+1"),
        None
    );
    assert_eq!(
        date_bucket_to_iso_range(DateGranularity::Week, "2025-W+1"),
        None
    );
}

#[test]
fn buckets_date_and_timestamptz_columns_icu_free_across_all_granularities() {
    let (mut session, acct_id, opp_id, case_id) = seed_date_model();
    let report = session
        .create_report("Date Hierarchy".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let total_amount = session
        .create_measure(SaveMeasureInput {
            name: "Total Amount".into(),
            dataset_id: opp_id.clone(),
            expression: r#"SUM("Amount")"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create Total Amount measure");
    let case_count = session
        .create_measure(SaveMeasureInput {
            name: "Case Count".into(),
            dataset_id: case_id.clone(),
            expression: r#"COUNT("Id")"#.into(),
            number_format: NumberFormat::Number,
            decimals: Some(0),
        })
        .expect("create Case Count measure");

    let cases = vec![
        BucketCase {
            column: "CloseDate",
            granularity: DateGranularity::Year,
            expected_label: "CloseDate (Year)",
            expected_pairs: vec![("2024", 100.0), ("2025", 1250.0), ("(Blank)", 50.0)],
        },
        BucketCase {
            column: "CloseDate",
            granularity: DateGranularity::Quarter,
            expected_label: "CloseDate (Quarter)",
            expected_pairs: vec![
                ("2024-Q4", 100.0),
                ("2025-Q1", 650.0),
                ("2025-Q2", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CloseDate",
            granularity: DateGranularity::Month,
            expected_label: "CloseDate (Month)",
            expected_pairs: vec![
                ("2024-12", 100.0),
                ("2025-01", 250.0),
                ("2025-02", 400.0),
                ("2025-04", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CloseDate",
            granularity: DateGranularity::Week,
            expected_label: "CloseDate (Week)",
            expected_pairs: vec![
                ("2025-W01", 100.0),
                ("2025-W03", 250.0),
                ("2025-W08", 400.0),
                ("2025-W15", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CloseDate",
            granularity: DateGranularity::Day,
            expected_label: "CloseDate (Day)",
            expected_pairs: vec![
                ("2024-12-30", 100.0),
                ("2025-01-15", 250.0),
                ("2025-02-20", 400.0),
                ("2025-04-10", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        // TIMESTAMPTZ ICU-free bucketing across all 5 granularities (O3 shifts to 2025-02-21 in UTC)
        BucketCase {
            column: "CreatedDate",
            granularity: DateGranularity::Year,
            expected_label: "CreatedDate (Year)",
            expected_pairs: vec![("2024", 100.0), ("2025", 1250.0), ("(Blank)", 50.0)],
        },
        BucketCase {
            column: "CreatedDate",
            granularity: DateGranularity::Quarter,
            expected_label: "CreatedDate (Quarter)",
            expected_pairs: vec![
                ("2024-Q4", 100.0),
                ("2025-Q1", 650.0),
                ("2025-Q2", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CreatedDate",
            granularity: DateGranularity::Month,
            expected_label: "CreatedDate (Month)",
            expected_pairs: vec![
                ("2024-12", 100.0),
                ("2025-01", 250.0),
                ("2025-02", 400.0),
                ("2025-04", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CreatedDate",
            granularity: DateGranularity::Week,
            expected_label: "CreatedDate (Week)",
            expected_pairs: vec![
                ("2025-W01", 100.0),
                ("2025-W03", 250.0),
                ("2025-W08", 400.0),
                ("2025-W15", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        BucketCase {
            column: "CreatedDate",
            granularity: DateGranularity::Day,
            expected_label: "CreatedDate (Day)",
            expected_pairs: vec![
                ("2024-12-30", 100.0),
                ("2025-01-15", 250.0),
                ("2025-02-21", 400.0),
                ("2025-04-10", 600.0),
                ("(Blank)", 50.0),
            ],
        },
    ];

    for case in cases {
        let vis = session
            .save_visual(
                &report.id,
                &page_id,
                VisualInput {
                    filters: None,
                    id: None,
                    title: format!("{} {:?}", case.column, case.granularity),
                    layout: GridLayout::default(),
                    config: VisualConfig::ClusteredColumn {
                        dimension: Some(
                            FieldRef::new(&opp_id, case.column).with_granularity(case.granularity),
                        ),
                        legend: None,
                        values: vec![ValueField::new_measure(&total_amount.id)],
                        sort_by: ChartSortBy::Category,
                        sort_direction: SortDirection::Asc,
                        limit: 25,
                    },
                },
            )
            .expect("save visual");

        let data = session
            .query_visual(&report.id, &page_id, &vis.id, &[], 0)
            .expect("query bucketed visual");
        match data {
            VisualData::SeriesChart {
                dimension_label,
                categories,
                series,
                ..
            } => {
                assert_eq!(dimension_label, case.expected_label);
                let expected_cats: Vec<String> = case
                    .expected_pairs
                    .iter()
                    .map(|(c, _)| (*c).to_string())
                    .collect();
                let expected_vals: Vec<Option<f64>> =
                    case.expected_pairs.iter().map(|(_, v)| Some(*v)).collect();
                assert_eq!(
                    categories, expected_cats,
                    "column={} gran={:?}",
                    case.column, case.granularity
                );
                assert_eq!(
                    series[0].values, expected_vals,
                    "column={} gran={:?}",
                    case.column, case.granularity
                );
            }
            other => panic!("expected SeriesChart, got {other:?}"),
        }
    }

    // Multi-grain Combo Visual: Accounts.CreatedDate (Year) x Opportunities.Total Amount + Cases.Case Count
    let multi_grain_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Multi-grain by Account Cohort Year".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(
                        FieldRef::new(&acct_id, "CreatedDate")
                            .with_granularity(DateGranularity::Year),
                    ),
                    legend: None,
                    column_values: vec![ValueField::new_measure(&total_amount.id)],
                    line_values: vec![ValueField::new_measure(&case_count.id)],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
            },
        )
        .expect("save multi-grain visual");
    match session
        .query_visual(&report.id, &page_id, &multi_grain_vis.id, &[], 0)
        .expect("query multi-grain bucketed visual")
    {
        VisualData::SeriesChart {
            dimension_label,
            categories,
            series,
            ..
        } => {
            assert_eq!(dimension_label, "Accounts.CreatedDate (Year)");
            assert_eq!(categories, vec!["2024", "2025"]);
            // A1 (2024): Opps = 100+250+50 = 400, Cases = 2; A2 (2025): Opps = 400+600 = 1000, Cases = 1
            assert_eq!(series[0].values, vec![Some(400.0), Some(1000.0)]);
            assert_eq!(series[1].values, vec![Some(2.0), Some(1.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // Date-bucketed Legend well: StageName x CloseDate (Year)
    let legend_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Stage by Close Year Legend".into(),
                layout: GridLayout::default(),
                config: VisualConfig::StackedColumn {
                    dimension: Some(FieldRef::new(&opp_id, "StageName")),
                    legend: Some(
                        FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::Year),
                    ),
                    values: vec![ValueField::new_measure(&total_amount.id)],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
            },
        )
        .expect("save legend bucketed visual");
    match session
        .query_visual(&report.id, &page_id, &legend_vis.id, &[], 0)
        .expect("query legend bucketed visual")
    {
        VisualData::SeriesChart {
            legend_label,
            series,
            ..
        } => {
            assert_eq!(legend_label.as_deref(), Some("CloseDate (Year)"));
            let names: Vec<&str> = series.iter().map(|s| s.name.as_str()).collect();
            assert!(
                names.contains(&"2024"),
                "expected 2024 legend series: {names:?}"
            );
            assert!(
                names.contains(&"2025"),
                "expected 2025 legend series: {names:?}"
            );
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // Non-date VARCHAR column ignores dateGranularity gracefully
    let text_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Stage with drifted granularity".into(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(
                        FieldRef::new(&opp_id, "StageName")
                            .with_granularity(DateGranularity::Month),
                    ),
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
            },
        )
        .expect("save text visual");
    match session
        .query_visual(&report.id, &page_id, &text_vis.id, &[], 0)
        .expect("query non-date with granularity")
    {
        VisualData::BarChart {
            dimension_label,
            categories,
            ..
        } => {
            assert_eq!(dimension_label, "StageName");
            assert!(categories.contains(&"Closed Won".to_string()));
        }
        other => panic!("expected BarChart, got {other:?}"),
    }
}

#[test]
fn cross_filters_siblings_from_bucketed_dates_and_persists_with_v1_compat() {
    let (mut session, acct_id, opp_id, _case_id) = seed_date_model();
    let report = session
        .create_report("Cross Filter & Matrix".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let quarter_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Pipeline by Quarter".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(
                        FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::Quarter),
                    ),
                    legend: None,
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
            },
        )
        .expect("quarter visual");

    let month_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Pipeline by Month".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Line {
                    dimension: Some(
                        FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::Month),
                    ),
                    legend: None,
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
            },
        )
        .expect("month visual");

    let opp_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Opportunities".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_id, "Id"),
                        FieldRef::new(&opp_id, "Amount"),
                        FieldRef::new(&opp_id, "CloseDate"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_id, "Id")),
                    sort_direction: SortDirection::Asc,
                    page_size: 20,
                    show_totals: false,
                },
            },
        )
        .expect("opp table");

    let acct_table = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Accounts".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acct_id, "Id"),
                        FieldRef::new(&acct_id, "Name"),
                    ],
                    sort_by: Some(FieldRef::new(&acct_id, "Id")),
                    sort_direction: SortDirection::Asc,
                    page_size: 20,
                    show_totals: false,
                },
            },
        )
        .expect("accounts table");

    let matrix_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                filters: None,
                id: None,
                title: "Industry x Quarter".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&acct_id, "Industry")],
                    columns: vec![FieldRef::new(&opp_id, "CloseDate")
                        .with_granularity(DateGranularity::Quarter)],
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_direction: SortDirection::Desc,
                    row_limit: 25,
                    column_limit: 25,
                    show_row_totals: true,
                    show_column_totals: true,
                },
            },
        )
        .expect("matrix visual");

    // 1. Clicking 2025-Q1 on Quarter Visual cross-filters Month Visual to 2025-01 & 2025-02
    let q1_filter = CrossFilter {
        source_visual_id: quarter_visual.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::Quarter),
        value: Some("2025-Q1".into()),
    };
    match session
        .query_visual(
            &report.id,
            &page_id,
            &month_visual.id,
            std::slice::from_ref(&q1_filter),
            0,
        )
        .expect("query month visual with Q1 cross-filter")
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(categories, vec!["2025-01", "2025-02"]);
            assert_eq!(series[0].values, vec![Some(250.0), Some(400.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 2. Clicking 2025-Q1 cross-filters Opportunities Table Visual to O2 and O3 only
    match session
        .query_visual(
            &report.id,
            &page_id,
            &opp_table.id,
            std::slice::from_ref(&q1_filter),
            0,
        )
        .expect("query table with Q1 cross-filter")
    {
        VisualData::Table {
            rows,
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(total_rows, 2);
            let ids: Vec<&str> = rows.iter().filter_map(|r| r[0].as_str()).collect();
            assert_eq!(ids, vec!["O2", "O3"]);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 3. Bucket cross-filter propagates across bidirectional Relationship (Opportunities -> Accounts):
    // Only A2 (Globex) has an opportunity in 2025-Q2 (O4: 2025-04-10)
    let q2_filter = CrossFilter {
        source_visual_id: quarter_visual.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::Quarter),
        value: Some("2025-Q2".into()),
    };
    match session
        .query_visual(
            &report.id,
            &page_id,
            &acct_table.id,
            std::slice::from_ref(&q2_filter),
            0,
        )
        .expect("query Accounts Visual with Q2 cross-filter across Relationship")
    {
        VisualData::Table {
            rows,
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(applied_filter_count, 1);
            assert_eq!(total_rows, 1);
            assert_eq!(rows[0][0], json!("A2"));
            assert_eq!(rows[0][1], json!("Globex"));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 4. Clicking TIMESTAMPTZ bucket 2025-W08 filters O3 (2025-02-21T04:30:00Z in UTC)
    let ts_week_filter = CrossFilter {
        source_visual_id: "ts-src".into(),
        field: FieldRef::new(&opp_id, "CreatedDate").with_granularity(DateGranularity::Week),
        value: Some("2025-W08".into()),
    };
    match session
        .query_visual(&report.id, &page_id, &opp_table.id, &[ts_week_filter], 0)
        .expect("query table with TIMESTAMPTZ week cross-filter")
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 1);
            assert_eq!(rows[0][0], json!("O3"));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 5. Clicking (Blank) on a bucketed date Visual matches NULL CloseDate (O5)
    let blank_filter = CrossFilter {
        source_visual_id: quarter_visual.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::Quarter),
        value: None,
    };
    match session
        .query_visual(&report.id, &page_id, &opp_table.id, &[blank_filter], 0)
        .expect("query table with Blank date cross-filter")
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 1);
            assert_eq!(rows[0][0], json!("O5"));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 6. Matrix columns pivot by CloseDate (Quarter) with exact grand total
    match session
        .query_visual(&report.id, &page_id, &matrix_vis.id, &[], 0)
        .expect("query matrix with date-bucketed columns")
    {
        VisualData::Matrix {
            column_labels,
            column_keys,
            grand_totals,
            ..
        } => {
            assert_eq!(column_labels, vec!["Opportunities.CloseDate (Quarter)"]);
            assert_eq!(
                column_keys,
                vec![
                    vec!["2024-Q4"],
                    vec!["2025-Q1"],
                    vec!["2025-Q2"],
                    vec!["(Blank)"]
                ]
            );
            assert_eq!(grand_totals, vec![Some(1400.0)]);
        }
        other => panic!("expected Matrix, got {other:?}"),
    }

    // 7. .soqlbi round-trip preserves dateGranularity AND a legacy v0.1.0 .soqlbi archive without
    //    dateGranularity opens and round-trips cleanly.
    let legacy_ref: FieldRef = serde_json::from_str(r#"{"datasetId":"ds-1","column":"CloseDate"}"#)
        .expect("deserialize v0.1.0 FieldRef");
    assert_eq!(legacy_ref.date_granularity, None);
    let legacy_json = serde_json::to_string(&legacy_ref).expect("serialize raw FieldRef");
    assert!(
        !legacy_json.contains("dateGranularity"),
        "raw FieldRef should omit dateGranularity: {legacy_json}"
    );

    let tmp_path =
        std::env::temp_dir().join(format!("soql-bi-date-bucket-{}.soqlbi", std::process::id()));
    session
        .save_workbook(Some(&tmp_path))
        .expect("save workbook");
    let (reopened, _) =
        WorkbookSession::open_workbook(&tmp_path, &OfflineCli).expect("reopen workbook");
    let reopened_reports = reopened.list_reports();
    let reopened_quarter = reopened_reports[0].pages[0]
        .visuals
        .iter()
        .find(|v| v.id == quarter_visual.id)
        .expect("reopened quarter visual");
    match &reopened_quarter.config {
        VisualConfig::ClusteredColumn { dimension, .. } => {
            assert_eq!(
                dimension.as_ref().and_then(|d| d.date_granularity),
                Some(DateGranularity::Quarter)
            );
        }
        other => panic!("unexpected config: {other:?}"),
    }
    let _ = std::fs::remove_file(&tmp_path);

    // Build a legacy v0.1.0 .soqlbi ZIP archive whose Visual FieldRefs omit `dateGranularity`
    let legacy_path =
        std::env::temp_dir().join(format!("soql-bi-v010-legacy-{}.soqlbi", std::process::id()));
    let legacy_manifest = json!({
        "formatVersion": 1,
        "orgConnections": [],
        "queries": [],
        "datasets": [{
            "summary": {
                "id": "ds-legacy",
                "name": "Opportunities",
                "orgConnectionId": "org-1",
                "soql": "SELECT Id, Amount, CloseDate FROM Opportunity",
                "maxRows": 150000,
                "rowCount": 0,
                "columns": [
                    { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" },
                    { "name": "Amount", "duckdbType": "DOUBLE", "salesforceType": "currency" },
                    { "name": "CloseDate", "duckdbType": "DATE", "salesforceType": "date" }
                ]
            },
            "parquetPath": null
        }],
        "relationships": [],
        "reports": [{
            "id": "rep-legacy",
            "name": "Legacy Report",
            "pages": [{
                "id": "page-legacy",
                "name": "Page 1",
                "visuals": [{
                    "id": "vis-legacy",
                    "title": "Legacy CloseDate Visual",
                    "layout": { "colSpan": 6, "rowSpan": 1 },
                    "config": {
                        "kind": "clusteredColumn",
                        "dimension": { "datasetId": "ds-legacy", "column": "CloseDate" },
                        "legend": null,
                        "values": [{
                            "field": { "datasetId": "ds-legacy", "column": "Amount" },
                            "aggregation": "sum"
                        }],
                        "sortBy": "category",
                        "sortDirection": "asc",
                        "limit": 25
                    }
                }]
            }]
        }]
    });
    {
        let file = File::create(&legacy_path).expect("create legacy archive");
        let mut zip = ZipWriter::new(file);
        zip.start_file("workbook.json", SimpleFileOptions::default())
            .expect("start workbook.json");
        zip.write_all(legacy_manifest.to_string().as_bytes())
            .expect("write workbook.json");
        zip.finish().expect("finish legacy archive");
    }
    let (legacy_session, _) =
        WorkbookSession::open_workbook(&legacy_path, &OfflineCli).expect("open v0.1.0 workbook");
    let legacy_reports = legacy_session.list_reports();
    match &legacy_reports[0].pages[0].visuals[0].config {
        VisualConfig::ClusteredColumn { dimension, .. } => {
            let dim = dimension.as_ref().expect("legacy dimension");
            assert_eq!(dim.column, "CloseDate");
            assert_eq!(dim.date_granularity, None);
        }
        other => panic!("unexpected legacy visual config: {other:?}"),
    }
    let _ = std::fs::remove_file(&legacy_path);
}

#[test]
fn date_bucket_to_iso_range_with_calendar_handles_fiscal_calendars_and_leap_years() {
    // 1. Default January start (EndingYear and StartingYear must agree)
    for naming in [FiscalYearNaming::EndingYear, FiscalYearNaming::StartingYear] {
        let jan = FiscalCalendar::new(1, naming).unwrap();
        assert_eq!(
            date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "FY2026", &jan),
            Some(("2026-01-01".into(), "2026-12-31".into()))
        );
        assert_eq!(
            date_bucket_to_iso_range_with_calendar(
                DateGranularity::FiscalQuarter,
                "FY2026-Q1",
                &jan
            ),
            Some(("2026-01-01".into(), "2026-03-31".into()))
        );
    }

    // 2. Salesforce standard February start (EndingYear: Feb 2026 – Jan 2027 = FY2027)
    let feb_end = FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "FY2027", &feb_end),
        Some(("2026-02-01".into(), "2027-01-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2027-Q1",
            &feb_end
        ),
        Some(("2026-02-01".into(), "2026-04-30".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2027-Q4",
            &feb_end
        ),
        Some(("2026-11-01".into(), "2027-01-31".into()))
    );

    // 3. February start with StartingYear (Feb 2026 – Jan 2027 = FY2026)
    let feb_start = FiscalCalendar::new(2, FiscalYearNaming::StartingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "FY2026", &feb_start),
        Some(("2026-02-01".into(), "2027-01-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2026-Q4",
            &feb_start
        ),
        Some(("2026-11-01".into(), "2027-01-31".into()))
    );

    // 4. Leap-year Feb 29 end boundary (March start: Mar 2023 – Feb 2024 = FY2024)
    let mar_end = FiscalCalendar::new(3, FiscalYearNaming::EndingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "FY2024", &mar_end),
        Some(("2023-03-01".into(), "2024-02-29".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2024-Q4",
            &mar_end
        ),
        Some(("2023-12-01".into(), "2024-02-29".into()))
    );
    // Non-leap year (Mar 2024 – Feb 2025 = FY2025)
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "FY2025", &mar_end),
        Some(("2024-03-01".into(), "2025-02-28".into()))
    );

    // 5. April, July, October starts under both EndingYear and StartingYear
    let apr_end = FiscalCalendar::new(4, FiscalYearNaming::EndingYear).unwrap();
    let apr_start = FiscalCalendar::new(4, FiscalYearNaming::StartingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2025-Q4",
            &apr_end
        ),
        Some(("2025-01-01".into(), "2025-03-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2024-Q4",
            &apr_start
        ),
        Some(("2025-01-01".into(), "2025-03-31".into()))
    );
    let jul_end = FiscalCalendar::new(7, FiscalYearNaming::EndingYear).unwrap();
    let jul_start = FiscalCalendar::new(7, FiscalYearNaming::StartingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2025-Q1",
            &jul_end
        ),
        Some(("2024-07-01".into(), "2024-09-30".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2024-Q1",
            &jul_start
        ),
        Some(("2024-07-01".into(), "2024-09-30".into()))
    );
    let oct_end = FiscalCalendar::new(10, FiscalYearNaming::EndingYear).unwrap();
    let oct_start = FiscalCalendar::new(10, FiscalYearNaming::StartingYear).unwrap();
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2025-Q1",
            &oct_end
        ),
        Some(("2024-10-01".into(), "2024-12-31".into()))
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2024-Q1",
            &oct_start
        ),
        Some(("2024-10-01".into(), "2024-12-31".into()))
    );

    // 6. Malformed labels rejected
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "2026", &feb_end),
        None
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(
            DateGranularity::FiscalQuarter,
            "FY2026-Q5",
            &feb_end
        ),
        None
    );
    assert_eq!(
        date_bucket_to_iso_range_with_calendar(DateGranularity::FiscalYear, "(Blank)", &feb_end),
        None
    );
}

#[test]
fn fiscal_calendar_buckets_date_and_timestamptz_cross_filters_exports_and_persists() {
    let (mut session, _acct_id, opp_id, _case_id) = seed_date_model();
    assert_eq!(session.fiscal_calendar(), FiscalCalendar::default());

    // Invalid start months must fail cleanly.
    assert!(matches!(
        session.set_fiscal_calendar(FiscalCalendar {
            start_month: 0,
            year_naming: FiscalYearNaming::EndingYear,
        }),
        Err(CoreError::InvalidFiscalCalendar(_))
    ));
    assert!(matches!(
        session.set_fiscal_calendar(FiscalCalendar {
            start_month: 13,
            year_naming: FiscalYearNaming::EndingYear,
        }),
        Err(CoreError::InvalidFiscalCalendar(_))
    ));

    let report = session.create_report("Fiscal Report".into()).unwrap();
    let page_id = report.pages[0].id.clone();

    struct FiscalCase<'a> {
        cal: FiscalCalendar,
        col: &'a str,
        gran: DateGranularity,
        expected: Vec<(&'a str, f64)>,
    }

    let fiscal_cases = vec![
        // Start month 1 (Jan)
        FiscalCase {
            cal: FiscalCalendar::new(1, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2024-Q4", 100.0),
                ("FY2025-Q1", 650.0),
                ("FY2025-Q2", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 2 (Feb) EndingYear — DATE
        FiscalCase {
            cal: FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalYear,
            expected: vec![("FY2025", 350.0), ("FY2026", 1000.0), ("(Blank)", 50.0)],
        },
        FiscalCase {
            cal: FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2025-Q4", 350.0),
                ("FY2026-Q1", 1000.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 2 (Feb) EndingYear — TIMESTAMPTZ (ICU-free!)
        FiscalCase {
            cal: FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap(),
            col: "CreatedDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2025-Q4", 350.0),
                ("FY2026-Q1", 1000.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 2 (Feb) StartingYear
        FiscalCase {
            cal: FiscalCalendar::new(2, FiscalYearNaming::StartingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalYear,
            expected: vec![("FY2024", 350.0), ("FY2025", 1000.0), ("(Blank)", 50.0)],
        },
        // Start month 1 (Jan) under both EndingYear and StartingYear (normalized)
        FiscalCase {
            cal: FiscalCalendar::new(1, FiscalYearNaming::StartingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2024-Q4", 100.0),
                ("FY2025-Q1", 650.0),
                ("FY2025-Q2", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 4 (Apr) EndingYear & StartingYear
        FiscalCase {
            cal: FiscalCalendar::new(4, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2025-Q3", 100.0),
                ("FY2025-Q4", 650.0),
                ("FY2026-Q1", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        FiscalCase {
            cal: FiscalCalendar::new(4, FiscalYearNaming::StartingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2024-Q3", 100.0),
                ("FY2024-Q4", 650.0),
                ("FY2025-Q1", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 7 (Jul) EndingYear & StartingYear
        FiscalCase {
            cal: FiscalCalendar::new(7, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2025-Q2", 100.0),
                ("FY2025-Q3", 650.0),
                ("FY2025-Q4", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        FiscalCase {
            cal: FiscalCalendar::new(7, FiscalYearNaming::StartingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2024-Q2", 100.0),
                ("FY2024-Q3", 650.0),
                ("FY2024-Q4", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        // Start month 10 (Oct) EndingYear & StartingYear
        FiscalCase {
            cal: FiscalCalendar::new(10, FiscalYearNaming::EndingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2025-Q1", 100.0),
                ("FY2025-Q2", 650.0),
                ("FY2025-Q3", 600.0),
                ("(Blank)", 50.0),
            ],
        },
        FiscalCase {
            cal: FiscalCalendar::new(10, FiscalYearNaming::StartingYear).unwrap(),
            col: "CloseDate",
            gran: DateGranularity::FiscalQuarter,
            expected: vec![
                ("FY2024-Q1", 100.0),
                ("FY2024-Q2", 650.0),
                ("FY2024-Q3", 600.0),
                ("(Blank)", 50.0),
            ],
        },
    ];

    let mut vis_id: Option<String> = None;
    for FiscalCase {
        cal,
        col,
        gran,
        expected,
    } in fiscal_cases
    {
        session.set_fiscal_calendar(cal).expect("set fiscal cal");
        assert_eq!(session.data_model_snapshot().fiscal_calendar, cal);
        let saved = session
            .save_visual(
                &report.id,
                &page_id,
                VisualInput {
                    id: vis_id.clone(),
                    title: "Fiscal Buckets".into(),
                    layout: GridLayout::default(),
                    filters: None,
                    config: VisualConfig::ClusteredColumn {
                        dimension: Some(FieldRef::new(&opp_id, col).with_granularity(gran)),
                        legend: None,
                        values: vec![ValueField::new(
                            FieldRef::new(&opp_id, "Amount"),
                            Aggregation::Sum,
                        )],
                        sort_by: ChartSortBy::Category,
                        sort_direction: SortDirection::Asc,
                        limit: 25,
                    },
                },
            )
            .expect("save fiscal visual");
        vis_id = Some(saved.id.clone());

        match session
            .query_visual(&report.id, &page_id, &saved.id, &[], 0)
            .expect("query fiscal visual")
        {
            VisualData::SeriesChart {
                categories, series, ..
            } => {
                let got: Vec<(&str, f64)> = categories
                    .iter()
                    .zip(series[0].values.iter())
                    .map(|(c, v)| (c.as_str(), v.unwrap()))
                    .collect();
                assert_eq!(
                    got, expected,
                    "mismatch for cal={cal:?} col={col} gran={gran:?}"
                );
            }
            other => panic!("expected SeriesChart, got {other:?}"),
        }
    }

    // Configure February EndingYear for cross-filter, export, and persistence checks.
    let feb_cal = FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap();
    session.set_fiscal_calendar(feb_cal).unwrap();
    let fq_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: vis_id,
                title: "Pipeline by FQ".into(),
                layout: GridLayout::default(),
                filters: None,
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(
                        FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::FiscalQuarter),
                    ),
                    legend: None,
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
            },
        )
        .unwrap();

    let table_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Opportunity Detail".into(),
                layout: GridLayout::default(),
                filters: None,
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_id, "Id"),
                        FieldRef::new(&opp_id, "CloseDate"),
                        FieldRef::new(&opp_id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_id, "Id")),
                    sort_direction: SortDirection::Asc,
                    page_size: 50,
                    show_totals: false,
                },
            },
        )
        .unwrap();

    // Clicking FY2025-Q4 (Nov 2024 – Jan 2025) cross-filters sibling Table to O1 and O2!
    let fq_cf = CrossFilter {
        source_visual_id: fq_visual.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::FiscalQuarter),
        value: Some("FY2025-Q4".into()),
    };
    match session
        .query_visual(
            &report.id,
            &page_id,
            &table_vis.id,
            std::slice::from_ref(&fq_cf),
            0,
        )
        .expect("query table with fiscal quarter cross-filter")
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 2);
            let ids: Vec<&str> = rows.iter().map(|r| r[0].as_str().unwrap()).collect();
            assert_eq!(ids, vec!["O1", "O2"]);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // CSV and .xlsx exports both honor active FiscalCalendar buckets!
    let csv_path = std::env::temp_dir().join(format!(
        "soql-bi-fiscal-export-{}.csv",
        uuid::Uuid::new_v4()
    ));
    session
        .export_visual_csv(&report.id, &page_id, &fq_visual.id, &[], &csv_path)
        .expect("export fiscal visual CSV");
    let csv_text = std::fs::read_to_string(&csv_path).expect("read exported csv");
    assert!(
        csv_text.contains("FY2025-Q4"),
        "csv missing FY2025-Q4: {csv_text}"
    );
    assert!(
        csv_text.contains("FY2026-Q1"),
        "csv missing FY2026-Q1: {csv_text}"
    );
    let _ = std::fs::remove_file(&csv_path);

    let xlsx_path = std::env::temp_dir().join(format!(
        "soql-bi-fiscal-export-{}.xlsx",
        uuid::Uuid::new_v4()
    ));
    let xlsx_res = session
        .export_page_xlsx(&report.id, &page_id, &[], &xlsx_path)
        .expect("export fiscal page xlsx");
    assert_eq!(xlsx_res.sheet_count, 2);
    {
        let xlsx_file = File::open(&xlsx_path).expect("open fiscal xlsx");
        let mut xlsx_zip = zip::ZipArchive::new(xlsx_file).expect("xlsx is valid zip");
        let mut shared_or_sheet = String::new();
        for idx in 0..xlsx_zip.len() {
            let mut entry = xlsx_zip.by_index(idx).unwrap();
            if entry.name().ends_with(".xml") {
                let mut xml = String::new();
                let _ = std::io::Read::read_to_string(&mut entry, &mut xml);
                shared_or_sheet.push_str(&xml);
            }
        }
        assert!(shared_or_sheet.contains("FY2025-Q4"));
        assert!(shared_or_sheet.contains("FY2026-Q1"));
    }
    let _ = std::fs::remove_file(&xlsx_path);

    // .soqlbi round-trip preserves custom FiscalCalendar cleanly, and default January omits it.
    let wb_path = std::env::temp_dir().join(format!(
        "soql-bi-fiscal-cal-{}.soqlbi",
        uuid::Uuid::new_v4()
    ));
    session
        .save_workbook(Some(&wb_path))
        .expect("save fiscal workbook");
    let (mut reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &OfflineCli).expect("reopen fiscal workbook");
    assert_eq!(reopened.fiscal_calendar(), feb_cal);
    assert_eq!(reopened.data_model_snapshot().fiscal_calendar, feb_cal);
    match reopened
        .query_visual(&report.id, &page_id, &table_vis.id, &[fq_cf], 0)
        .expect("query reopened workbook with fiscal quarter cross-filter")
    {
        VisualData::Table { total_rows, .. } => assert_eq!(total_rows, 2),
        other => panic!("expected Table, got {other:?}"),
    }

    // Resetting back to January (even with StartingYear) normalizes to default and omits
    // `fiscalCalendar` from workbook.json so v0.2.0 diffs stay clean.
    let normalized = reopened
        .set_fiscal_calendar(FiscalCalendar {
            start_month: 1,
            year_naming: FiscalYearNaming::StartingYear,
        })
        .expect("reset to january");
    assert_eq!(normalized, FiscalCalendar::default());
    let default_wb_path = std::env::temp_dir().join(format!(
        "soql-bi-fiscal-default-{}.soqlbi",
        uuid::Uuid::new_v4()
    ));
    reopened
        .save_workbook(Some(&default_wb_path))
        .expect("save default calendar workbook");
    {
        let file = File::open(&default_wb_path).expect("open default workbook");
        let mut archive = zip::ZipArchive::new(file).expect("valid zip");
        let mut manifest_raw = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("workbook.json").unwrap(),
            &mut manifest_raw,
        )
        .unwrap();
        assert!(
            !manifest_raw.contains("fiscalCalendar"),
            "default January calendar should be omitted from workbook.json: {manifest_raw}"
        );
    }
    let _ = std::fs::remove_file(&wb_path);
    let _ = std::fs::remove_file(&default_wb_path);
}
