use std::collections::HashMap;
use std::fs;

use serde_json::json;
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    Aggregation, CliRunner, CoreError, DiscoveredSfOrg, FetchedQueryData, FieldRef, GridLayout,
    NumberFormat, SaveQueryInput, SlicerInput, SlicerMode, SlicerSelection, VisualConfig,
    VisualFilter, VisualFilterCondition, VisualInput, WorkbookSession, MAX_REPORT_UNDO_HISTORY,
};

struct EmptyCliRunner;

impl CliRunner for EmptyCliRunner {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"nonScratchOrgs":[],"scratchOrgs":[]}}"#.into())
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

fn seed_session() -> (WorkbookSession, String) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("UX Org".into()),
        DiscoveredSfOrg {
            alias: Some("ux-org".into()),
            username: "ux@example.com".into(),
            org_id: "00DUX0000000001".into(),
            instance_url: "https://ux.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );
    let q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, StageName, Amount, CloseDate FROM Opportunity".into(),
            max_rows: None,
        })
        .expect("query")
        .query;
    let ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: q.name.clone(),
            soql: q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "StageName".into(),
                    "Amount".into(),
                    "CloseDate".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("O1")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(100.0)),
                        ("CloseDate".into(), json!("2025-01-15")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O2")),
                        ("StageName".into(), json!("Proposal")),
                        ("Amount".into(), json!(250.0)),
                        ("CloseDate".into(), json!("2025-03-20")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("CloseDate", "date"),
            ]),
        })
        .expect("store dataset");

    (session, ds.id)
}

#[test]
fn supports_report_page_visual_slicer_ergonomics_and_row_span_1_to_3() {
    let (mut session, opp_id) = seed_session();

    // Report create + rename (empty rejected)
    let report = session
        .create_report("Pipeline".into())
        .expect("create report");
    assert!(matches!(
        session.rename_report(&report.id, "   ".into()),
        Err(CoreError::InvalidReport(_))
    ));
    let renamed_report = session
        .rename_report(&report.id, "Executive Pipeline".into())
        .expect("rename report");
    assert_eq!(renamed_report.name, "Executive Pipeline");

    // Page rename + add + reorder
    let page1_id = report.pages[0].id.clone();
    let p1 = session
        .rename_page(&report.id, &page1_id, "Overview".into())
        .expect("rename page 1");
    assert_eq!(p1.name, "Overview");
    assert!(matches!(
        session.rename_page(&report.id, &page1_id, "".into()),
        Err(CoreError::InvalidPage(_))
    ));
    let p2 = session
        .create_page(&report.id, "Details".into())
        .expect("page 2");
    let p3 = session
        .create_page(&report.id, "Forecast".into())
        .expect("page 3");

    let reordered = session
        .reorder_pages(
            &report.id,
            vec![p3.id.clone(), page1_id.clone(), p2.id.clone()],
        )
        .expect("reorder pages");
    let names: Vec<&str> = reordered.pages.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, vec!["Forecast", "Overview", "Details"]);

    // Visual with row_span = 3 (clamped 1..=3) + Visual Filters -> duplicate_visual
    let vis = session
        .save_visual(
            &report.id,
            &page1_id,
            VisualInput {
                id: None,
                title: "Pipeline KPI".into(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 5, // clamps to 3
                },
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&opp_id, "StageName"),
                    condition: VisualFilterCondition::Categorical {
                        values: vec!["Closed Won".into()],
                        include_null: false,
                        exclude: false,
                    },
                }]),
            },
        )
        .expect("save visual");
    assert_eq!(vis.layout.row_span, 3);

    let dup = session
        .duplicate_visual(&report.id, &page1_id, &vis.id)
        .expect("duplicate visual");
    assert_ne!(dup.id, vis.id);
    assert_eq!(dup.title, "Pipeline KPI (Copy)");
    assert_eq!(dup.layout, vis.layout);
    assert_eq!(dup.config, vis.config);
    assert_eq!(dup.filters.len(), 1);
    assert_ne!(dup.filters[0].id, vis.filters[0].id);
    assert_eq!(dup.filters[0].condition, vis.filters[0].condition);

    // Slicer rename + mode switch (NumericRange -> Categorical -> NumericRange)
    let slicer = session
        .save_slicer(
            &report.id,
            &page1_id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&opp_id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: Some(SlicerSelection::NumericRange {
                    min: Some(50.0),
                    max: Some(300.0),
                }),
            },
        )
        .expect("create numeric slicer");

    let switched = session
        .save_slicer(
            &report.id,
            &page1_id,
            SlicerInput {
                id: Some(slicer.id.clone()),
                title: "Deal Size".into(),
                field: FieldRef::new(&opp_id, "Amount"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("rename & switch mode to categorical");
    assert_eq!(switched.id, slicer.id);
    assert_eq!(switched.title, "Deal Size");
    assert_eq!(switched.mode, SlicerMode::Categorical);
    assert_eq!(switched.selection, None);
}

#[test]
fn report_undo_redo_supports_branch_truncation_50_step_cap_and_workbook_open_reset() {
    let (mut session, opp_id) = seed_session();
    assert!(!session.report_history_state().can_undo);
    assert!(!session.report_history_state().can_redo);

    // 1. Create Report -> rename -> add Page -> add Visual -> duplicate Visual -> undo/redo chain
    let report = session.create_report("R1".into()).expect("create R1");
    let page_id = report.pages[0].id.clone();
    session
        .rename_report(&report.id, "R1 Renamed".into())
        .expect("rename");
    let vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "KPI".into(),
                layout: GridLayout {
                    col_span: 4,
                    row_span: 2,
                },
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Number,
                    decimals: None,
                    prefix: None,
                    suffix: None,
                },
                filters: None,
            },
        )
        .expect("save visual");
    session
        .duplicate_visual(&report.id, &page_id, &vis.id)
        .expect("duplicate");
    assert_eq!(session.report_history_state().undo_depth, 4);

    // Failed edit and no-op edits must NOT pollute undo or redo stacks
    assert!(session.rename_report(&report.id, "".into()).is_err());
    session
        .rename_report(&report.id, "R1 Renamed".into())
        .expect("no-op rename");
    session
        .clear_page_slicers(&report.id, &page_id)
        .expect("no-op clear slicers");
    assert_eq!(session.report_history_state().undo_depth, 4);

    // Undo duplicate
    let step1 = session.undo_report_change().expect("undo dup");
    assert_eq!(step1.reports[0].pages[0].visuals.len(), 1);
    assert!(step1.history.can_undo);
    assert!(step1.history.can_redo);
    assert_eq!(step1.history.redo_depth, 1);

    // No-op reorder while redo stack is populated must NOT truncate redo stack
    session
        .reorder_visuals(&report.id, &page_id, vec![vis.id.clone()])
        .expect("no-op visual reorder");
    assert_eq!(session.report_history_state().redo_depth, 1);

    // Undo save_visual
    let step2 = session.undo_report_change().expect("undo save visual");
    assert_eq!(step2.reports[0].pages[0].visuals.len(), 0);
    assert_eq!(step2.history.redo_depth, 2);

    // Redo save_visual
    let redo1 = session.redo_report_change().expect("redo save visual");
    assert_eq!(redo1.reports[0].pages[0].visuals.len(), 1);
    assert_eq!(redo1.history.redo_depth, 1);

    // New edit truncates redo branch cleanly
    session
        .rename_report(&report.id, "R1 Branched".into())
        .expect("branch edit");
    assert!(!session.report_history_state().can_redo);
    assert_eq!(session.report_history_state().redo_depth, 0);

    // 2. 50-step bounded cap: perform 65 distinct renames -> depth stays capped at 50
    for i in 1..=65 {
        session
            .rename_report(&report.id, format!("Step {i}"))
            .expect("rename step");
    }
    let state = session.report_history_state();
    assert_eq!(state.undo_depth, MAX_REPORT_UNDO_HISTORY);
    assert!(state.can_undo);

    // Undoing 50 times reaches "Step 15" (65 - 50) and exhausts stack cleanly
    for _ in 0..MAX_REPORT_UNDO_HISTORY {
        session.undo_report_change().expect("undo");
    }
    assert!(!session.report_history_state().can_undo);
    assert_eq!(
        session.report_history_state().redo_depth,
        MAX_REPORT_UNDO_HISTORY
    );
    assert_eq!(session.list_reports()[0].name, "Step 15");

    // 3. Save & reopen Workbook resets Report Undo/Redo history cleanly
    let pid = std::process::id();
    let wb_path = std::env::temp_dir().join(format!("soql-bi-undo-reset-{pid}.soqlbi"));
    session
        .save_workbook(Some(&wb_path))
        .expect("save workbook");
    let (reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &EmptyCliRunner).expect("reopen workbook");
    let _ = fs::remove_file(&wb_path);

    let reopened_state = reopened.report_history_state();
    assert!(!reopened_state.can_undo);
    assert!(!reopened_state.can_redo);
    assert_eq!(reopened_state.undo_depth, 0);
    assert_eq!(reopened_state.redo_depth, 0);
    assert_eq!(reopened.list_reports()[0].name, "Step 15");
}
