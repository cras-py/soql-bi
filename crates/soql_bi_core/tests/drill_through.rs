use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::json;
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, CrossFilter,
    DateGranularity, DiscoveredSfOrg, DrillThroughFilter, DrillThroughFilterCondition,
    FetchedQueryData, FieldRef, FilterDirection, FiscalCalendar, FiscalYearNaming, GridLayout,
    RelationshipInput, SaveQueryInput, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection,
    SortDirection, TopNDirection, ValueField, VisualConfig, VisualData, VisualFilter,
    VisualFilterCondition, VisualInput, WorkbookSession,
};
use zip::ZipArchive;

struct EmptyCliRunner;

impl CliRunner for EmptyCliRunner {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"nonScratchOrgs":[],"scratchOrgs":[]}}"#.into())
    }
}

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let path = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).expect("create temp test dir");
        Self { path }
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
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

struct SeededModel {
    session: WorkbookSession,
    org_id: String,
    accounts_id: String,
    opps_id: String,
    report_id: String,
    detail_page_id: String,
}

fn read_zip_entry_text(path: &Path, entry_name: &str) -> String {
    let file = File::open(path).expect("open xlsx archive");
    let mut zip = ZipArchive::new(file).expect("read xlsx zip");
    let mut entry = zip
        .by_name(entry_name)
        .unwrap_or_else(|e| panic!("missing {entry_name} in xlsx: {e}"));
    let mut out = String::new();
    entry.read_to_string(&mut out).expect("read xml entry");
    out
}

fn seed_model() -> SeededModel {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Drill Org".into()),
        DiscoveredSfOrg {
            alias: Some("drill-org".into()),
            username: "drill@example.com".into(),
            org_id: "00DDRILL0000001".into(),
            instance_url: "https://drill.example.salesforce.com".into(),
            api_version: "64.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    let q_acc = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Industry, Region FROM Account".into(),
            max_rows: None,
        })
        .expect("accounts query")
        .query;
    let ds_acc = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(q_acc.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: q_acc.name.clone(),
            soql: q_acc.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "Name".into(),
                    "Industry".into(),
                    "Region".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("A1")),
                        ("Name".into(), json!("Acme Corp")),
                        ("Industry".into(), json!("Technology")),
                        ("Region".into(), json!("West")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A2")),
                        ("Name".into(), json!("Beacon Tech")),
                        ("Industry".into(), json!("Technology")),
                        ("Region".into(), json!("East")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A3")),
                        ("Name".into(), json!("CareHealth")),
                        ("Industry".into(), json!("Healthcare")),
                        ("Region".into(), json!("West")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A4")),
                        ("Name".into(), json!("Delta Bank")),
                        ("Industry".into(), json!("Finance")),
                        ("Region".into(), json!("East")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("Industry", "picklist"),
                describe("Region", "picklist"),
            ]),
        })
        .expect("store accounts");

    let q_opp = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, Name, StageName, CloseDate, Amount FROM Opportunity"
                .into(),
            max_rows: None,
        })
        .expect("opps query")
        .query;
    let ds_opp = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(q_opp.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: q_opp.name.clone(),
            soql: q_opp.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "AccountId".into(),
                    "Name".into(),
                    "StageName".into(),
                    "CloseDate".into(),
                    "Amount".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("O1")),
                        ("AccountId".into(), json!("A1")),
                        ("Name".into(), json!("Acme Platform")),
                        ("StageName".into(), json!("Closed Won")),
                        ("CloseDate".into(), json!("2026-02-15")),
                        ("Amount".into(), json!(500.0)),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O2")),
                        ("AccountId".into(), json!("A1")),
                        ("Name".into(), json!("Acme Add-on")),
                        ("StageName".into(), json!("Proposal")),
                        ("CloseDate".into(), json!("2026-05-10")),
                        ("Amount".into(), json!(200.0)),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O3")),
                        ("AccountId".into(), json!("A2")),
                        ("Name".into(), json!("Beacon Core")),
                        ("StageName".into(), json!("Closed Won")),
                        ("CloseDate".into(), json!("2026-03-01")),
                        ("Amount".into(), json!(350.0)),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O4")),
                        ("AccountId".into(), json!("A3")),
                        ("Name".into(), json!("Care Clinic")),
                        ("StageName".into(), json!("Closed Won")),
                        ("CloseDate".into(), json!("2026-02-20")),
                        ("Amount".into(), json!(900.0)),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O5")),
                        ("AccountId".into(), json!("A4")),
                        ("Name".into(), json!("Delta Core")),
                        ("StageName".into(), json!("Negotiation")),
                        ("CloseDate".into(), json!("2026-08-12")),
                        ("Amount".into(), json!(150.0)),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("Name", "string"),
                describe("StageName", "picklist"),
                describe("CloseDate", "date"),
                describe("Amount", "currency"),
            ]),
        })
        .expect("store opps");

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: ds_acc.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: ds_opp.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create relationship");

    let report = session
        .create_report("Pipeline".into())
        .expect("create report");
    let overview_page_id = report.pages[0].id.clone();
    session
        .rename_page(&report.id, &overview_page_id, "Overview".into())
        .expect("rename overview");
    let detail_page = session
        .create_page(&report.id, "Account Detail".into())
        .expect("create detail page");

    SeededModel {
        session,
        org_id: org.id,
        accounts_id: ds_acc.id,
        opps_id: ds_opp.id,
        report_id: report.id,
        detail_page_id: detail_page.id,
    }
}

#[test]
fn page_drill_through_config_persists_supports_undo_redo_and_warns_on_schema_drift() {
    let mut fx = seed_model();

    // New Pages default to empty drill_through_fields and drill_through_keep_filters = true.
    let initial_reports = fx.session.list_reports();
    let initial_detail = initial_reports[0]
        .pages
        .iter()
        .find(|p| p.id == fx.detail_page_id)
        .expect("detail page");
    assert!(initial_detail.drill_through_fields.is_empty());
    assert!(initial_detail.drill_through_keep_filters);

    // Reject empty field references cleanly.
    let err = fx.session.update_page_drill_through(
        &fx.report_id,
        &fx.detail_page_id,
        vec![FieldRef::new("", "Industry")],
        true,
    );
    assert!(matches!(err, Err(CoreError::InvalidPage(_))));

    let undo_before = fx.session.report_history_state().undo_depth;

    // Configure drill-through fields (with duplicate casing & granularity stripped) and keep_filters = false.
    let step = fx
        .session
        .update_page_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            vec![
                FieldRef::new(&fx.accounts_id, "industry"),
                FieldRef::new(&fx.accounts_id, "Industry"),
                FieldRef::new(&fx.opps_id, "CloseDate")
                    .with_granularity(soql_bi_core::DateGranularity::FiscalQuarter),
            ],
            false,
        )
        .expect("update drill-through");

    assert_eq!(step.history.undo_depth, undo_before + 1);
    let updated_detail = step.reports[0]
        .pages
        .iter()
        .find(|p| p.id == fx.detail_page_id)
        .expect("updated detail page");
    assert_eq!(updated_detail.drill_through_fields.len(), 2);
    assert_eq!(updated_detail.drill_through_fields[0].column, "Industry");
    assert_eq!(updated_detail.drill_through_fields[1].column, "CloseDate");
    assert_eq!(
        updated_detail.drill_through_fields[1].date_granularity,
        None
    );
    assert!(!updated_detail.drill_through_keep_filters);

    // No-op update should not push an extra undo step.
    let noop_step = fx
        .session
        .update_page_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            vec![
                FieldRef::new(&fx.accounts_id, "Industry"),
                FieldRef::new(&fx.opps_id, "CloseDate"),
            ],
            false,
        )
        .expect("no-op update");
    assert_eq!(noop_step.history.undo_depth, undo_before + 1);

    // Undo restores defaults; Redo restores configured drill-through fields & keep_filters=false.
    let undone = fx.session.undo_report_change().expect("undo");
    let undone_detail = undone.reports[0]
        .pages
        .iter()
        .find(|p| p.id == fx.detail_page_id)
        .unwrap();
    assert!(undone_detail.drill_through_fields.is_empty());
    assert!(undone_detail.drill_through_keep_filters);

    let redone = fx.session.redo_report_change().expect("redo");
    let redone_detail = redone.reports[0]
        .pages
        .iter()
        .find(|p| p.id == fx.detail_page_id)
        .unwrap();
    assert_eq!(redone_detail.drill_through_fields.len(), 2);
    assert!(!redone_detail.drill_through_keep_filters);

    // Persist to .soqlbi and reopen -> drill-through config survives intact with zero warnings.
    let tmp = TempDirGuard::new("soql-bi-drill-persist");
    let wb_path = tmp.join("drill.soqlbi");
    fx.session
        .save_workbook(Some(&wb_path))
        .expect("save workbook");
    let (mut reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &EmptyCliRunner).expect("reopen workbook");
    assert!(reopened.data_model_snapshot().warnings.is_empty());
    let reopened_detail = reopened.list_reports()[0]
        .pages
        .iter()
        .find(|p| p.id == fx.detail_page_id)
        .unwrap()
        .clone();
    assert_eq!(reopened_detail.drill_through_fields.len(), 2);
    assert!(!reopened_detail.drill_through_keep_filters);

    // Schema drift: refresh Accounts dropping Industry -> non-destructive BrokenReferenceKind::Page warning.
    reopened
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(fx.accounts_id.clone()),
            org_connection_id: fx.org_id.clone(),
            dataset_name: "Accounts".into(),
            soql: "SELECT Id, Name, Region FROM Account".into(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "Name".into(), "Region".into()],
                rows: vec![HashMap::from([
                    ("Id".into(), json!("A1")),
                    ("Name".into(), json!("Acme Corp")),
                    ("Region".into(), json!("West")),
                ])],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("Region", "picklist"),
            ]),
        })
        .expect("refresh accounts dropping Industry");

    let warnings = reopened.schema_drift_warnings();
    assert!(
        warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Page
                && w.target_id == fx.detail_page_id
                && w.dataset_id == fx.accounts_id
                && w.missing_column == "Industry"
        }),
        "expected BrokenReferenceKind::Page drift warning for Industry, got {warnings:?}"
    );
}

#[test]
fn drill_through_filters_cascade_visuals_slicers_fiscal_buckets_top_n_and_exports() {
    let mut fx = seed_model();

    // Configure February-start Fiscal Calendar (EndingYear):
    // FY2027-Q1 = 2026-02-01..=2026-04-30 -> O1 (Acme, 500, Feb 15), O3 (Beacon, 350, Mar 1), O4 (CareHealth, 900, Feb 20)
    // FY2027-Q2 = 2026-05-01..=2026-07-31 -> O2 (Acme, 200, May 10)
    fx.session
        .set_fiscal_calendar(
            FiscalCalendar::new(2, FiscalYearNaming::EndingYear).expect("valid fiscal calendar"),
        )
        .expect("set fiscal calendar");

    // Target Page Visual 1: Opportunities Table (sorted by Amount DESC)
    let detail_table = fx
        .session
        .save_visual(
            &fx.report_id,
            &fx.detail_page_id,
            VisualInput {
                id: None,
                title: "Scoped Opportunities".into(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&fx.opps_id, "Name"),
                        FieldRef::new(&fx.accounts_id, "Name"),
                        FieldRef::new(&fx.opps_id, "StageName"),
                        FieldRef::new(&fx.opps_id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&fx.opps_id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 50,
                    show_totals: false,
                },
                filters: None,
            },
        )
        .expect("save detail table");

    // Target Page Visual 2: Top-1 Account by SUM(Amount) (ranks AFTER drill-through filters)
    let top_account_chart = fx
        .session
        .save_visual(
            &fx.report_id,
            &fx.detail_page_id,
            VisualInput {
                id: None,
                title: "Top Account".into(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&fx.accounts_id, "Name")),
                    legend: None,
                    values: vec![ValueField::new(
                        FieldRef::new(&fx.opps_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 10,
                },
                filters: Some(vec![VisualFilter {
                    id: "vf-top1".into(),
                    field: FieldRef::new(&fx.accounts_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 1,
                        by: ValueField::new(FieldRef::new(&fx.opps_id, "Amount"), Aggregation::Sum),
                    },
                }]),
            },
        )
        .expect("save top-n visual");

    // Target Page Slicers: StageName (categorical), Amount (numericRange), CloseDate (dateRange)
    let stage_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.detail_page_id,
            SlicerInput {
                id: None,
                title: "Stage".into(),
                field: FieldRef::new(&fx.opps_id, "StageName"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("stage slicer");
    let amount_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.detail_page_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&fx.opps_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: None,
            },
        )
        .expect("amount slicer");
    let date_slicer = fx
        .session
        .save_slicer(
            &fx.report_id,
            &fx.detail_page_id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&fx.opps_id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: None,
            },
        )
        .expect("date slicer");

    // 1. Carry Industry = "Technology" (propagates Accounts -> Opportunities) +
    //    FiscalQuarter = "FY2027-Q1" (Feb-Apr 2026) -> matches O1 (Acme, 500) and O3 (Beacon, 350).
    let tech_fq1_filters = vec![
        DrillThroughFilter {
            field: FieldRef::new(&fx.accounts_id, "Industry"),
            condition: DrillThroughFilterCondition::Datum {
                value: Some("Technology".into()),
            },
        },
        DrillThroughFilter {
            field: FieldRef::new(&fx.opps_id, "CloseDate")
                .with_granularity(DateGranularity::FiscalQuarter),
            condition: DrillThroughFilterCondition::Datum {
                value: Some("FY2027-Q1".into()),
            },
        },
    ];

    match fx
        .session
        .query_visual_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &detail_table.id,
            &[],
            &tech_fq1_filters,
            0,
        )
        .expect("query detail table under drill-through")
    {
        VisualData::Table {
            rows,
            total_rows,
            applied_filter_count,
            ..
        } => {
            assert_eq!(total_rows, 2);
            assert_eq!(rows[0][0], json!("Acme Platform"));
            assert_eq!(rows[1][0], json!("Beacon Core"));
            assert_eq!(applied_filter_count, 2);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 2. Top-1 Visual Filter ranks AFTER drill-through filters:
    //    Without drill-through, CareHealth (900) wins; under Technology + FY2027-Q1, Acme Corp (500) wins!
    match fx
        .session
        .query_visual_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &top_account_chart.id,
            &[],
            &tech_fq1_filters,
            0,
        )
        .expect("query top-n visual under drill-through")
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Acme Corp"]);
            assert_eq!(series[0].values, vec![Some(500.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 3. Target-Page Slicers cascade under carried drill-through filters!
    match fx
        .session
        .query_slicer_options_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &stage_slicer.id,
            None,
            None,
            &tech_fq1_filters,
        )
        .expect("cascade stage slicer")
    {
        SlicerOptions::Categorical { options, .. } => {
            assert_eq!(options.len(), 1);
            assert_eq!(options[0].value, "Closed Won");
            assert_eq!(options[0].count, 2);
        }
        other => panic!("expected Categorical slicer options, got {other:?}"),
    }

    match fx
        .session
        .query_slicer_options_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &amount_slicer.id,
            None,
            None,
            &tech_fq1_filters,
        )
        .expect("cascade amount slicer")
    {
        SlicerOptions::NumericRange { min, max } => {
            assert_eq!(min, Some(350.0));
            assert_eq!(max, Some(500.0));
        }
        other => panic!("expected NumericRange slicer options, got {other:?}"),
    }

    match fx
        .session
        .query_slicer_options_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &date_slicer.id,
            None,
            None,
            &tech_fq1_filters,
        )
        .expect("cascade date slicer")
    {
        SlicerOptions::DateRange { min, max } => {
            assert_eq!(min.as_deref(), Some("2026-02-15"));
            assert_eq!(max.as_deref(), Some("2026-03-01"));
        }
        other => panic!("expected DateRange slicer options, got {other:?}"),
    }

    // 4. Calendar bucket (Quarter = 2026-Q1) + carried Slicer selection (Region = ["West"]) +
    //    target-Page CrossFilter (StageName = "Closed Won") combine via AND.
    let calendar_and_slicer = vec![
        DrillThroughFilter {
            field: FieldRef::new(&fx.opps_id, "CloseDate")
                .with_granularity(DateGranularity::Quarter),
            condition: DrillThroughFilterCondition::Datum {
                value: Some("2026-Q1".into()),
            },
        },
        DrillThroughFilter {
            field: FieldRef::new(&fx.accounts_id, "Region"),
            condition: DrillThroughFilterCondition::Slicer {
                selection: SlicerSelection::Categorical {
                    values: vec!["West".into()],
                    include_null: false,
                },
            },
        },
        DrillThroughFilter {
            field: FieldRef::new(&fx.opps_id, "Amount"),
            condition: DrillThroughFilterCondition::Slicer {
                selection: SlicerSelection::NumericRange {
                    min: Some(400.0),
                    max: Some(600.0),
                },
            },
        },
    ];
    let target_cf = vec![CrossFilter {
        source_visual_id: top_account_chart.id.clone(),
        field: FieldRef::new(&fx.opps_id, "StageName"),
        value: Some("Closed Won".into()),
    }];
    match fx
        .session
        .query_visual_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &detail_table.id,
            &target_cf,
            &calendar_and_slicer,
            0,
        )
        .expect("query combined calendar + slicer + cross-filter")
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 1);
            assert_eq!(rows[0][0], json!("Acme Platform"));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 5. CSV, Visual .xlsx, and Page .xlsx exports honor active drill-through filters identically.
    let tmp = TempDirGuard::new("soql-bi-drill-export");
    let csv_path = tmp.join("scoped.csv");
    let vis_xlsx_path = tmp.join("scoped_visual.xlsx");
    let page_xlsx_path = tmp.join("scoped_page.xlsx");

    let csv_res = fx
        .session
        .export_visual_csv_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &detail_table.id,
            &[],
            &tech_fq1_filters,
            &csv_path,
        )
        .expect("export visual csv with drill-through");
    assert_eq!(csv_res.rows_exported, 2);
    let csv_text = fs::read_to_string(&csv_path).expect("read csv");
    assert!(csv_text.contains("Acme Platform"));
    assert!(csv_text.contains("Beacon Core"));
    assert!(!csv_text.contains("Care Clinic"));
    assert!(!csv_text.contains("Acme Add-on"));

    let vis_xlsx_res = fx
        .session
        .export_visual_xlsx_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &top_account_chart.id,
            &[],
            &tech_fq1_filters,
            &vis_xlsx_path,
        )
        .expect("export visual xlsx with drill-through");
    assert_eq!(vis_xlsx_res.rows_exported, 1);
    let vis_strings = read_zip_entry_text(&vis_xlsx_path, "xl/sharedStrings.xml");
    assert!(vis_strings.contains("Acme Corp"));
    assert!(!vis_strings.contains("CareHealth"));

    let page_xlsx_res = fx
        .session
        .export_page_xlsx_with_drill_through(
            &fx.report_id,
            &fx.detail_page_id,
            &[],
            &tech_fq1_filters,
            &page_xlsx_path,
        )
        .expect("export page xlsx with drill-through");
    assert_eq!(page_xlsx_res.sheet_count, 2);
    assert_eq!(page_xlsx_res.rows_exported, 3); // 2 rows in table + 1 row in top-1 chart
    let page_strings = read_zip_entry_text(&page_xlsx_path, "xl/sharedStrings.xml");
    assert!(page_strings.contains("Acme Platform"));
    assert!(page_strings.contains("Beacon Core"));
    assert!(!page_strings.contains("Care Clinic"));
}
