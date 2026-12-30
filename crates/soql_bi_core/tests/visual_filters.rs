use std::collections::HashMap;
use std::fs::File;
use std::io::Write;

use serde_json::{json, Value};
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, CrossFilter,
    DateGranularity, DiscoveredSfOrg, FetchedQueryData, FieldRef, FilterDirection, FiscalCalendar,
    FiscalYearNaming, GridLayout, NumberFormat, RelationshipInput, SaveMeasureInput,
    SaveQueryInput, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection, SortDirection,
    TopNDirection, ValueField, VisualConfig, VisualData, VisualFilter, VisualFilterCondition,
    VisualInput, WorkbookSession,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

struct OfflineCli;

impl CliRunner for OfflineCli {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"other":[],"nonScratchOrgs":[]}}"#.to_string())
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

fn seed_visual_filter_model() -> (WorkbookSession, String, String, String, String) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Filter Org".into()),
        DiscoveredSfOrg {
            alias: Some("filter-org".into()),
            username: "filter@example.com".into(),
            org_id: "00DFILT00000001".into(),
            instance_url: "https://filter.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    let acct_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Industry FROM Account".into(),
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

    let acct_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(acct_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: acct_q.name.clone(),
            soql: acct_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "Name".into(), "Industry".into()],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("A1")),
                        ("Name".into(), json!("Acme")),
                        ("Industry".into(), json!("Tech")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A2")),
                        ("Name".into(), json!("ShopCo")),
                        ("Industry".into(), json!("Retail")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A3")),
                        ("Name".into(), json!("Mystery")),
                        ("Industry".into(), Value::Null),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("Industry", "picklist"),
            ]),
        })
        .expect("store Accounts");

    let opp_rows: Vec<HashMap<String, Value>> = vec![
        // Tech, Closed Won, 100, 2025-01-10
        HashMap::from([
            ("Id".into(), json!("O1")),
            ("AccountId".into(), json!("A1")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(100.0)),
            ("CloseDate".into(), json!("2025-01-10")),
            ("CreatedDate".into(), json!("2025-01-10T10:00:00.000+0000")),
        ]),
        // Tech, Closed Lost, 200, 2025-02-15
        HashMap::from([
            ("Id".into(), json!("O2")),
            ("AccountId".into(), json!("A1")),
            ("StageName".into(), json!("Closed Lost")),
            ("Amount".into(), json!(200.0)),
            ("CloseDate".into(), json!("2025-02-15")),
            ("CreatedDate".into(), json!("2025-02-15T12:00:00.000+0000")),
        ]),
        // Retail, Proposal, 400, 2025-03-20
        HashMap::from([
            ("Id".into(), json!("O3")),
            ("AccountId".into(), json!("A2")),
            ("StageName".into(), json!("Proposal")),
            ("Amount".into(), json!(400.0)),
            ("CloseDate".into(), json!("2025-03-20")),
            ("CreatedDate".into(), json!("2025-03-20T15:00:00.000+0000")),
        ]),
        // NULL Industry parent, NULL StageName, 800, 2025-04-05
        HashMap::from([
            ("Id".into(), json!("O4")),
            ("AccountId".into(), json!("A3")),
            ("StageName".into(), Value::Null),
            ("Amount".into(), json!(800.0)),
            ("CloseDate".into(), json!("2025-04-05")),
            ("CreatedDate".into(), json!("2025-04-05T09:00:00.000+0000")),
        ]),
        // Orphan child (NULL AccountId), Proposal, 1600, 2025-05-01
        HashMap::from([
            ("Id".into(), json!("O5")),
            ("AccountId".into(), Value::Null),
            ("StageName".into(), json!("Proposal")),
            ("Amount".into(), json!(1600.0)),
            ("CloseDate".into(), json!("2025-05-01")),
            ("CreatedDate".into(), json!("2025-05-01T18:00:00.000+0000")),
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

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("Accounts -> Opportunities relationship");

    (session, org.id, opp_q.id, acct_ds.id, opp_ds.id)
}

#[test]
fn applies_categorical_include_exclude_numeric_and_date_visual_filters_with_relationship_propagation(
) {
    let (mut session, _org_id, _opp_q_id, acct_id, opp_id) = seed_visual_filter_model();
    let report = session
        .create_report("Visual Filter Suite".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let kpi_config = VisualConfig::KpiCard {
        value_field: Some(FieldRef::new(&opp_id, "Amount")),
        measure_id: None,
        aggregation: Aggregation::Sum,
        format: NumberFormat::Currency,
        decimals: Some(0),
        prefix: None,
        suffix: None,
    };

    // Helper: save KPI with a specific filter set and return SUM(Amount)
    let mut query_kpi_with = |filters: Vec<VisualFilter>| -> (Option<f64>, usize) {
        let vis = session
            .save_visual(
                &report.id,
                &page_id,
                VisualInput {
                    id: None,
                    title: "Filtered KPI".into(),
                    layout: GridLayout::default(),
                    config: kpi_config.clone(),
                    filters: Some(filters),
                },
            )
            .expect("save filtered KPI");
        match session
            .query_visual(&report.id, &page_id, &vis.id, &[], 0)
            .expect("query KPI")
        {
            VisualData::KpiCard {
                value,
                applied_filter_count,
                ..
            } => (value, applied_filter_count),
            other => panic!("expected KpiCard, got {other:?}"),
        }
    };

    // Baseline (all 5 opps): 100 + 200 + 400 + 800 + 1600 = 3100
    assert_eq!(query_kpi_with(vec![]), (Some(3100.0), 0));

    // 1a. Categorical Include (Closed Won only, include_null: false): O1 (100)
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Closed Won".into()],
                include_null: false,
                exclude: false,
            },
        }]),
        (Some(100.0), 1)
    );

    // 1b. Categorical Include (Closed Won + Blank): O1 (100) + O4 (800) = 900
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Closed Won".into()],
                include_null: true,
                exclude: false,
            },
        }]),
        (Some(900.0), 1)
    );

    // 2a. Categorical Exclude single value (exclude Closed Lost, KEEP NULL StageName O4!):
    // 3100 - 200 = 2900
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Closed Lost".into()],
                include_null: false,
                exclude: true,
            },
        }]),
        (Some(2900.0), 1)
    );

    // 2b. Categorical Exclude multi-value NOT IN (exclude Closed Lost & Proposal, KEEP NULL O4):
    // O1 (100) + O4 (800) = 900
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Closed Lost".into(), "Proposal".into()],
                include_null: false,
                exclude: true,
            },
        }]),
        (Some(900.0), 1)
    );

    // 3. Categorical Exclude multi-value NOT IN + exclude NULL StageName O4:
    // Only O1 (100)
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Closed Lost".into(), "Proposal".into()],
                include_null: true,
                exclude: true,
            },
        }]),
        (Some(100.0), 1)
    );

    // 4. Categorical Exclude ONLY Blank (IS NOT NULL on StageName):
    // 3100 - 800 = 2300
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "StageName"),
            condition: VisualFilterCondition::Categorical {
                values: vec![],
                include_null: true,
                exclude: true,
            },
        }]),
        (Some(2300.0), 1)
    );

    // 5. Relationship-propagated Exclude on Accounts.Industry = Retail, KEEP NULL/orphan (O4 + O5)!
    // Retail is O3 (400), so keeping Tech (O1+O2=300) + NULL parent Industry (O4=800) + orphan (O5=1600) = 2700!
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&acct_id, "Industry"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Retail".into()],
                include_null: false,
                exclude: true,
            },
        }]),
        (Some(2700.0), 1)
    );

    // 6. Relationship-propagated Exclude on Accounts.Industry = Retail AND exclude Blank/orphan:
    // Only Tech (O1 + O2) = 300!
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&acct_id, "Industry"),
            condition: VisualFilterCondition::Categorical {
                values: vec!["Retail".into()],
                include_null: true,
                exclude: true,
            },
        }]),
        (Some(300.0), 1)
    );

    // 7. NumericRange Visual Filter (150..=900): O2 (200) + O3 (400) + O4 (800) = 1400
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "Amount"),
            condition: VisualFilterCondition::NumericRange {
                min: Some(150.0),
                max: Some(900.0),
            },
        }]),
        (Some(1400.0), 1)
    );

    // 8. DateRange Visual Filter on DATE (2025-02-01..=2025-04-30): O2 (200) + O3 (400) + O4 (800) = 1400
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "CloseDate"),
            condition: VisualFilterCondition::DateRange {
                start: Some("2025-02-01".into()),
                end: Some("2025-04-30".into()),
            },
        }]),
        (Some(1400.0), 1)
    );

    // 9. DateRange Visual Filter on TIMESTAMPTZ (ICU-free, 2025-03-01..=2025-05-01):
    // O3 (400) + O4 (800) + O5 (1600) = 2800
    assert_eq!(
        query_kpi_with(vec![VisualFilter {
            id: String::new(),
            field: FieldRef::new(&opp_id, "CreatedDate"),
            condition: VisualFilterCondition::DateRange {
                start: Some("2025-03-01".into()),
                end: Some("2025-05-01".into()),
            },
        }]),
        (Some(2800.0), 1)
    );
}

#[test]
fn isolates_visual_filters_from_siblings_and_slicers_validates_drift_and_persists_with_v1_compat() {
    let (mut session, org_id, opp_q_id, acct_id, opp_id) = seed_visual_filter_model();
    let report = session
        .create_report("Isolation & Persistence".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    // Add a Page Slicer on Accounts.Industry (Tech)
    let industry_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Industry".into(),
                field: FieldRef::new(&acct_id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["Tech".into()],
                    include_null: false,
                }),
            },
        )
        .expect("save Industry slicer");

    // Visual A has a Visual Filter excluding Closed Lost
    let filtered_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Open / Won Pipeline".into(),
                layout: GridLayout::default(),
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
                        values: vec!["Closed Lost".into()],
                        include_null: false,
                        exclude: true,
                    },
                }]),
            },
        )
        .expect("save filtered visual");
    assert_eq!(filtered_visual.filters.len(), 1);
    assert!(!filtered_visual.filters[0].id.is_empty());

    // Visual B (sibling) has NO Visual Filters
    let sibling_visual = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "All Pipeline".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: None,
            },
        )
        .expect("save sibling visual");

    // Visual A stacks Slicer (Tech: O1=100, O2=200) AND Visual Filter (exclude Closed Lost -> O1=100)
    match session
        .query_visual(&report.id, &page_id, &filtered_visual.id, &[], 0)
        .expect("query Visual A")
    {
        VisualData::KpiCard {
            value,
            applied_filter_count,
            ..
        } => {
            assert_eq!(value, Some(100.0));
            assert_eq!(applied_filter_count, 2);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // Visual A also AND-stacks a click CrossFilter (CloseDate = 2025-02-15 -> O2, excluded -> empty)
    let cf = CrossFilter {
        source_visual_id: sibling_visual.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate"),
        value: Some("2025-02-15".into()),
    };
    match session
        .query_visual(&report.id, &page_id, &filtered_visual.id, &[cf], 0)
        .expect("query Visual A with cross-filter")
    {
        VisualData::KpiCard {
            value,
            record_count,
            applied_filter_count,
            ..
        } => {
            assert_eq!(value, None);
            assert_eq!(record_count, 0);
            assert_eq!(applied_filter_count, 3);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // Visual B sees ONLY the Page Slicer (Tech: O1=100 + O2=200 = 300), unaffected by Visual A's filter!
    match session
        .query_visual(&report.id, &page_id, &sibling_visual.id, &[], 0)
        .expect("query Visual B")
    {
        VisualData::KpiCard {
            value,
            applied_filter_count,
            ..
        } => {
            assert_eq!(value, Some(300.0));
            assert_eq!(applied_filter_count, 1);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // Page Slicer options are completely unaffected by Visual A's Visual Filter
    let stage_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Stage".into(),
                field: FieldRef::new(&opp_id, "StageName"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("save Stage slicer");
    match session
        .query_slicer_options(&report.id, &page_id, &stage_slicer.id, None, None)
        .expect("query Stage slicer options")
    {
        SlicerOptions::Categorical { options, .. } => {
            let vals: Vec<&str> = options.iter().map(|o| o.value.as_str()).collect();
            assert!(
                vals.contains(&"Closed Lost"),
                "Slicer should still list Closed Lost despite Visual A excluding it: {vals:?}"
            );
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }
    let _ = industry_slicer;

    // query_field_options returns full unfiltered domain for building Visual Filters
    match session
        .query_field_options(
            &FieldRef::new(&opp_id, "StageName"),
            SlicerMode::Categorical,
            None,
            None,
        )
        .expect("query StageName field options")
    {
        SlicerOptions::Categorical {
            options, has_null, ..
        } => {
            assert!(has_null);
            assert_eq!(options.len(), 3); // Closed Won, Closed Lost, Proposal
        }
        other => panic!("expected Categorical options, got {other:?}"),
    }

    // Validation rejects invalid bounds and dates
    let bad_num = session.save_visual(
        &report.id,
        &page_id,
        VisualInput {
            id: Some(filtered_visual.id.clone()),
            title: "Bad Range".into(),
            layout: GridLayout::default(),
            config: filtered_visual.config.clone(),
            filters: Some(vec![VisualFilter {
                id: "f1".into(),
                field: FieldRef::new(&opp_id, "Amount"),
                condition: VisualFilterCondition::NumericRange {
                    min: Some(500.0),
                    max: Some(100.0),
                },
            }]),
        },
    );
    assert!(matches!(bad_num, Err(CoreError::InvalidVisual(_))));

    let bad_date = session.save_visual(
        &report.id,
        &page_id,
        VisualInput {
            id: Some(filtered_visual.id.clone()),
            title: "Bad Date".into(),
            layout: GridLayout::default(),
            config: filtered_visual.config.clone(),
            filters: Some(vec![VisualFilter {
                id: "f2".into(),
                field: FieldRef::new(&opp_id, "CloseDate"),
                condition: VisualFilterCondition::DateRange {
                    start: Some("2025-05-01".into()),
                    end: Some("2025-01-01".into()),
                },
            }]),
        },
    );
    assert!(matches!(bad_date, Err(CoreError::InvalidVisual(_))));

    // Updating title with filters: None preserves existing Visual Filters
    let renamed = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: Some(filtered_visual.id.clone()),
                title: "Open / Won Pipeline v2".into(),
                layout: filtered_visual.layout.clone(),
                config: filtered_visual.config.clone(),
                filters: None,
            },
        )
        .expect("rename visual preserving filters");
    assert_eq!(renamed.filters.len(), 1);

    // .soqlbi & .soqlbit round-trip preserve Visual Filters
    let wb_path = std::env::temp_dir().join(format!(
        "soql-bi-visual-filters-{}.soqlbi",
        std::process::id()
    ));
    session.save_workbook(Some(&wb_path)).expect("save .soqlbi");
    let (reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &OfflineCli).expect("reopen .soqlbi");
    let reopened_reports = reopened.list_reports();
    let reopened_vis = reopened_reports[0].pages[0]
        .visuals
        .iter()
        .find(|v| v.id == filtered_visual.id)
        .expect("reopened visual");
    assert_eq!(reopened_vis.filters.len(), 1);
    assert_eq!(
        reopened_vis.filters[0].condition,
        VisualFilterCondition::Categorical {
            values: vec!["Closed Lost".into()],
            include_null: false,
            exclude: true,
        }
    );
    let _ = std::fs::remove_file(&wb_path);

    let tpl_path = std::env::temp_dir().join(format!(
        "soql-bi-visual-filters-{}.soqlbit",
        std::process::id()
    ));
    session.export_template(&tpl_path).expect("export .soqlbit");
    let (tpl_session, _) =
        WorkbookSession::open_workbook(&tpl_path, &OfflineCli).expect("open .soqlbit");
    let tpl_reports = tpl_session.list_reports();
    let tpl_vis = tpl_reports[0].pages[0]
        .visuals
        .iter()
        .find(|v| v.id == filtered_visual.id)
        .expect("template visual");
    assert_eq!(tpl_vis.filters.len(), 1);
    let _ = std::fs::remove_file(&tpl_path);

    // Schema drift flags missing column referenced by a Visual Filter
    session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(opp_q_id),
            org_connection_id: org_id,
            dataset_name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, Amount FROM Opportunity".into(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "AccountId".into(), "Amount".into()],
                rows: vec![HashMap::from([
                    ("Id".into(), json!("O1")),
                    ("AccountId".into(), json!("A1")),
                    ("Amount".into(), json!(100.0)),
                ])],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("Amount", "currency"),
            ]),
        })
        .expect("refresh Opportunities dropping StageName");

    let snap = session.data_model_snapshot();
    assert!(
        snap.warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == filtered_visual.id
                && w.missing_column.eq_ignore_ascii_case("StageName")
        }),
        "expected schema drift warning for StageName Visual Filter, got: {:?}",
        snap.warnings
    );

    // Legacy v0.1.0 .soqlbi archive without `filters` on Visual opens cleanly with empty filters
    let legacy_path = std::env::temp_dir().join(format!(
        "soql-bi-v010-no-vfilters-{}.soqlbi",
        std::process::id()
    ));
    let legacy_manifest = json!({
        "formatVersion": 1,
        "orgConnections": [],
        "queries": [],
        "datasets": [],
        "relationships": [],
        "reports": [{
            "id": "rep-legacy",
            "name": "Legacy",
            "pages": [{
                "id": "page-legacy",
                "name": "Page 1",
                "visuals": [{
                    "id": "vis-legacy",
                    "title": "Legacy Bar",
                    "layout": { "colSpan": 6, "rowSpan": 1 },
                    "config": {
                        "kind": "clusteredColumn",
                        "dimension": null,
                        "legend": null,
                        "values": [],
                        "sortBy": "value",
                        "sortDirection": "desc",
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
        WorkbookSession::open_workbook(&legacy_path, &OfflineCli).expect("open v0.1.0 archive");
    let legacy_vis = &legacy_session.list_reports()[0].pages[0].visuals[0];
    assert!(legacy_vis.filters.is_empty());
    let serialized = serde_json::to_string(legacy_vis).expect("serialize visual");
    assert!(
        !serialized.contains("\"filters\""),
        "empty filters should be omitted in JSON: {serialized}"
    );
    let _ = std::fs::remove_file(&legacy_path);
}

#[test]
fn validates_normalizes_and_persists_top_n_visual_filters() {
    let (mut session, _org_id, _opp_q_id, acct_id, opp_id) = seed_visual_filter_model();
    let report = session
        .create_report("Top-N Validation".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let base_config = VisualConfig::KpiCard {
        value_field: Some(FieldRef::new(&opp_id, "Amount")),
        measure_id: None,
        aggregation: Aggregation::Sum,
        format: NumberFormat::Currency,
        decimals: Some(0),
        prefix: None,
        suffix: None,
    };

    // Count 0 and 501 are rejected
    for bad_count in [0usize, 501usize] {
        let err = session.save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Bad TopN Count".into(),
                layout: GridLayout::default(),
                config: base_config.clone(),
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&acct_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: bad_count,
                        by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                    },
                }]),
            },
        );
        assert!(
            matches!(err, Err(CoreError::InvalidVisual(_))),
            "expected InvalidVisual for count={bad_count}, got {err:?}"
        );
    }

    // Duplicate active TopN on the exact same (dataset_id, column, date_granularity) is rejected
    let dup_err = session.save_visual(
        &report.id,
        &page_id,
        VisualInput {
            id: None,
            title: "Duplicate TopN".into(),
            layout: GridLayout::default(),
            config: base_config.clone(),
            filters: Some(vec![
                VisualFilter {
                    id: "t1".into(),
                    field: FieldRef::new(&acct_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 3,
                        by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                    },
                },
                VisualFilter {
                    id: "t2".into(),
                    field: FieldRef::new(&acct_id, "name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Bottom,
                        count: 2,
                        by: ValueField::new(FieldRef::new(&opp_id, "Id"), Aggregation::Count),
                    },
                },
            ]),
        },
    );
    assert!(
        matches!(dup_err, Err(CoreError::InvalidVisual(_))),
        "expected InvalidVisual for duplicate active TopN target, got {dup_err:?}"
    );

    // Distinct fields and distinct date granularities on the same Date column are allowed (boundaries 1 and 500)
    let saved = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Multi TopN".into(),
                layout: GridLayout::default(),
                config: base_config,
                filters: Some(vec![
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::FiscalQuarter),
                        condition: VisualFilterCondition::TopN {
                            direction: TopNDirection::Top,
                            count: 1,
                            by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                        },
                    },
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::FiscalYear),
                        condition: VisualFilterCondition::TopN {
                            direction: TopNDirection::Bottom,
                            count: 500,
                            by: ValueField::new_measure("  m-rev  "),
                        },
                    },
                ]),
            },
        )
        .expect("save valid multi TopN visual");

    assert_eq!(saved.filters.len(), 2);
    assert!(!saved.filters[0].id.is_empty());
    assert_eq!(
        saved.filters[0].field.date_granularity,
        Some(DateGranularity::FiscalQuarter)
    );
    assert_eq!(
        saved.filters[1].condition,
        VisualFilterCondition::TopN {
            direction: TopNDirection::Bottom,
            count: 500,
            by: ValueField::new_measure("m-rev"),
        }
    );

    // Round-trip via .soqlbi preserves TopN rules and date_granularity
    let wb_path = std::env::temp_dir().join(format!(
        "soql-bi-topn-persist-{}.soqlbi",
        std::process::id()
    ));
    session.save_workbook(Some(&wb_path)).expect("save .soqlbi");
    let (reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &OfflineCli).expect("reopen .soqlbi");
    let reopened_vis = &reopened.list_reports()[0].pages[0].visuals[0];
    assert_eq!(reopened_vis.filters, saved.filters);
    let _ = std::fs::remove_file(&wb_path);
}

fn seed_top_n_analytics_model() -> (
    WorkbookSession,
    String,
    String,
    String,
    String,
    String,
    String,
) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    // Feb-start EndingYear fiscal calendar (Salesforce standard):
    // 2025-02..04 = FY2026-Q1, 2025-05..07 = FY2026-Q2, 2025-08..10 = FY2026-Q3, 2025-11..2026-01 = FY2026-Q4
    session
        .set_fiscal_calendar(FiscalCalendar::new(2, FiscalYearNaming::EndingYear).unwrap())
        .expect("set fiscal calendar");

    let org = session.import_org_connection(
        Some("TopN Org".into()),
        DiscoveredSfOrg {
            alias: Some("topn-org".into()),
            username: "topn@example.com".into(),
            org_id: "00DTOPN00000001".into(),
            instance_url: "https://topn.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    let acct_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Region FROM Account".into(),
            max_rows: None,
        })
        .expect("create Accounts query")
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, StageName, Amount, WonAmount, CloseDate, CreatedDate FROM Opportunity"
                .into(),
            max_rows: None,
        })
        .expect("create Opportunities query")
        .query;

    let acct_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(acct_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: acct_q.name.clone(),
            soql: acct_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "Name".into(), "Region".into()],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("A1")),
                        ("Name".into(), json!("Gamma")),
                        ("Region".into(), json!("West")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A2")),
                        ("Name".into(), json!("Beta")),
                        ("Region".into(), json!("East")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A3")),
                        ("Name".into(), json!("Alpha")),
                        ("Region".into(), json!("East")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A4")),
                        ("Name".into(), json!("Delta")),
                        ("Region".into(), json!("West")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A5")),
                        ("Name".into(), json!("NullRatioCo")),
                        ("Region".into(), json!("East")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("Region", "picklist"),
            ]),
        })
        .expect("store Accounts");

    // Totals by Account (all rows):
    // Gamma (West):       600 (O1: 400 Won FY26-Q1, O2: 200 Prop FY26-Q2) -> WinRate = 400/600 = 66.67%
    // Beta (East):        300 (O3: 300 Won FY26-Q1)                        -> WinRate = 300/300 = 100%
    // Alpha (East):       300 (O4: 150 Won FY26-Q2, O5: 150 Lost FY26-Q3)  -> WinRate = 150/300 = 50%
    // Delta (West):       100 (O6: 100 Prop FY26-Q4)                       -> WinRate = 0/100   = 0%
    // NullRatioCo (East):   0 (O7: Amount=0, WonAmount=0, Prop FY26-Q3)    -> WinRate = NULL (NULLIF 0)
    //
    // Note tie between Alpha (300) and Beta (300): deterministic bucket_key ASC chooses Alpha before Beta!
    // Totals by FiscalQuarter (Feb-start EndingYear):
    // FY2026-Q1 (Feb-Apr 2025): 400 + 300 = 700
    // FY2026-Q2 (May-Jul 2025): 200 + 150 = 350
    // FY2026-Q3 (Aug-Oct 2025): 150 + 0   = 150
    // FY2026-Q4 (Nov 25-Jan 26): 100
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
                    "WonAmount".into(),
                    "CloseDate".into(),
                    "CreatedDate".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("O1")),
                        ("AccountId".into(), json!("A1")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(400.0)),
                        ("WonAmount".into(), json!(400.0)),
                        ("CloseDate".into(), json!("2025-02-15")),
                        ("CreatedDate".into(), json!("2025-02-15T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O2")),
                        ("AccountId".into(), json!("A1")),
                        ("StageName".into(), json!("Proposal")),
                        ("Amount".into(), json!(200.0)),
                        ("WonAmount".into(), json!(0.0)),
                        ("CloseDate".into(), json!("2025-05-20")),
                        ("CreatedDate".into(), json!("2025-05-20T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O3")),
                        ("AccountId".into(), json!("A2")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(300.0)),
                        ("WonAmount".into(), json!(300.0)),
                        ("CloseDate".into(), json!("2025-03-10")),
                        ("CreatedDate".into(), json!("2025-03-10T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O4")),
                        ("AccountId".into(), json!("A3")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(150.0)),
                        ("WonAmount".into(), json!(150.0)),
                        ("CloseDate".into(), json!("2025-06-15")),
                        ("CreatedDate".into(), json!("2025-06-15T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O5")),
                        ("AccountId".into(), json!("A3")),
                        ("StageName".into(), json!("Closed Lost")),
                        ("Amount".into(), json!(150.0)),
                        ("WonAmount".into(), json!(0.0)),
                        ("CloseDate".into(), json!("2025-09-01")),
                        ("CreatedDate".into(), json!("2025-09-01T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O6")),
                        ("AccountId".into(), json!("A4")),
                        ("StageName".into(), json!("Proposal")),
                        ("Amount".into(), json!(100.0)),
                        ("WonAmount".into(), json!(0.0)),
                        ("CloseDate".into(), json!("2026-01-10")),
                        ("CreatedDate".into(), json!("2026-01-10T10:00:00.000+0000")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O7")),
                        ("AccountId".into(), json!("A5")),
                        ("StageName".into(), json!("Proposal")),
                        ("Amount".into(), json!(0.0)),
                        ("WonAmount".into(), json!(0.0)),
                        ("CloseDate".into(), json!("2025-08-15")),
                        ("CreatedDate".into(), json!("2025-08-15T10:00:00.000+0000")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("WonAmount", "currency"),
                describe("CloseDate", "date"),
                describe("CreatedDate", "datetime"),
            ]),
        })
        .expect("store Opportunities");

    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("Accounts -> Opportunities relationship");

    let win_rate = session
        .create_measure(SaveMeasureInput {
            name: "Win Rate".into(),
            dataset_id: opp_ds.id.clone(),
            expression: "100.0 * SUM(\"WonAmount\") / NULLIF(SUM(\"Amount\"), 0)".into(),
            number_format: NumberFormat::Percent,
            decimals: Some(1),
        })
        .expect("create Win Rate measure");

    (
        session,
        org.id,
        opp_q.id,
        acct_ds.id,
        opp_ds.id,
        win_rate.id,
        acct_q.id,
    )
}

#[test]
fn executes_top_n_and_bottom_n_with_ties_measures_evaluation_order_dates_and_drift() {
    let (mut session, org_id, opp_q_id, acct_id, opp_id, win_rate_id, _acct_q_id) =
        seed_top_n_analytics_model();
    let report = session
        .create_report("Top-N Analytics".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let acct_bar_config = VisualConfig::ClusteredColumn {
        dimension: Some(FieldRef::new(&acct_id, "Name")),
        legend: None,
        values: vec![ValueField::new(
            FieldRef::new(&opp_id, "Amount"),
            Aggregation::Sum,
        )],
        sort_by: ChartSortBy::Value,
        sort_direction: SortDirection::Desc,
        limit: 25,
    };

    // 1. Cross-table Top 2 Accounts.Name by SUM(Opportunities.Amount) with tie-breaking:
    // Gamma (600), Alpha (300) beats Beta (300) via deterministic bucket_key ASC!
    let top2_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Top 2 Accounts".into(),
                layout: GridLayout::default(),
                config: acct_bar_config.clone(),
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&acct_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 2,
                        by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                    },
                }]),
            },
        )
        .expect("save top2");
    match session
        .query_visual(&report.id, &page_id, &top2_vis.id, &[], 0)
        .expect("query top2")
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            assert_eq!(categories, vec!["Gamma", "Alpha"]);
            assert_eq!(series[0].values, vec![Some(600.0), Some(300.0)]);
            assert_eq!(applied_filter_count, 1);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 2. Bottom 2 Accounts.Name by ratio Measure `Win Rate`:
    // Win Rates: Delta=0%, Alpha=50%, Gamma=66.7%, Beta=100%, NullRatioCo=NULL (NULLS LAST!)
    // So Bottom 2 must be Delta and Alpha (excluding NullRatioCo despite NULL).
    let bottom2_measure_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Bottom 2 by Win Rate".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&acct_id, "Name")),
                    legend: None,
                    values: vec![ValueField::new_measure(&win_rate_id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&acct_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Bottom,
                        count: 2,
                        by: ValueField::new_measure(&win_rate_id),
                    },
                }]),
            },
        )
        .expect("save bottom2 measure");
    match session
        .query_visual(&report.id, &page_id, &bottom2_measure_vis.id, &[], 0)
        .expect("query bottom2 measure")
    {
        VisualData::SeriesChart { categories, .. } => {
            assert_eq!(categories, vec!["Delta", "Alpha"]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 3. Post-Slicer, post-CrossFilter, and post-row-VisualFilter evaluation order:
    // Row-level Visual Filter excludes "Closed Lost" -> Alpha drops from 300 to 150!
    // Now Beta (300) beats Alpha (150), so Top 2 Accounts become Gamma (600) and Beta (300)!
    let ordered_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Post Row Filter Top 2".into(),
                layout: GridLayout::default(),
                config: acct_bar_config.clone(),
                filters: Some(vec![
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&opp_id, "StageName"),
                        condition: VisualFilterCondition::Categorical {
                            values: vec!["Closed Lost".into()],
                            include_null: false,
                            exclude: true,
                        },
                    },
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&acct_id, "Name"),
                        condition: VisualFilterCondition::TopN {
                            direction: TopNDirection::Top,
                            count: 2,
                            by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                        },
                    },
                ]),
            },
        )
        .expect("save post-row-filter top2");
    match session
        .query_visual(&report.id, &page_id, &ordered_vis.id, &[], 0)
        .expect("query post-row-filter top2")
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            assert_eq!(categories, vec!["Gamma", "Beta"]);
            assert_eq!(series[0].values, vec![Some(600.0), Some(300.0)]);
            assert_eq!(applied_filter_count, 2);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // Adding a sibling CrossFilter on Region = East narrows base rows to East (Beta=300, Alpha=150, NullRatioCo=0)
    // before Top 2 runs -> Top 2 must be Beta (300) and Alpha (150)!
    let east_cf = CrossFilter {
        source_visual_id: "sibling-vis".into(),
        field: FieldRef::new(&acct_id, "Region"),
        value: Some("East".into()),
    };
    match session
        .query_visual(&report.id, &page_id, &ordered_vis.id, &[east_cf], 0)
        .expect("query post-crossfilter top2")
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Beta", "Alpha"]);
            assert_eq!(series[0].values, vec![Some(300.0), Some(150.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // When a CrossFilter leaves 0 base rows, Top-N MUST return 0 rows (NOT unfiltered)!
    let empty_cf = CrossFilter {
        source_visual_id: "sibling-vis".into(),
        field: FieldRef::new(&acct_id, "Region"),
        value: Some("Antarctica".into()),
    };
    match session
        .query_visual(&report.id, &page_id, &ordered_vis.id, &[empty_cf], 0)
        .expect("query empty base top2")
    {
        VisualData::SeriesChart { categories, .. } => {
            assert!(
                categories.is_empty(),
                "expected empty result when base filters match 0 rows, got {categories:?}"
            );
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 4. Multiple distinct-field TopN rules combined via AND:
    // Top 2 Accounts by SUM(Amount) = {Gamma (600), Alpha (300)}
    // Top 1 StageName by SUM(Amount) = {Closed Won (400+300+150=850)}
    // Intersection = Closed Won opps for Gamma (400) + Alpha (150) = 550!
    let multi_topn_kpi = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Multi TopN KPI".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: Some(vec![
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&acct_id, "Name"),
                        condition: VisualFilterCondition::TopN {
                            direction: TopNDirection::Top,
                            count: 2,
                            by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                        },
                    },
                    VisualFilter {
                        id: String::new(),
                        field: FieldRef::new(&opp_id, "StageName"),
                        condition: VisualFilterCondition::TopN {
                            direction: TopNDirection::Top,
                            count: 1,
                            by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                        },
                    },
                ]),
            },
        )
        .expect("save multi topN KPI");
    match session
        .query_visual(&report.id, &page_id, &multi_topn_kpi.id, &[], 0)
        .expect("query multi topN KPI")
    {
        VisualData::KpiCard {
            value,
            record_count,
            applied_filter_count,
            ..
        } => {
            assert_eq!(value, Some(550.0));
            assert_eq!(record_count, 2);
            assert_eq!(applied_filter_count, 2);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // 5. Fiscal & Calendar date-bucket TopN on DATE and TIMESTAMPTZ (ICU-free):
    // Fiscal Quarters (Feb-start EndingYear): FY2026-Q1=700, FY2026-Q2=350, FY2026-Q3=150, FY2026-Q4=100
    // Top 2 Fiscal Quarters on CloseDate (DATE) -> FY2026-Q1 (700) & FY2026-Q2 (350)
    let fiscal_topn_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Top 2 Fiscal Quarters".into(),
                layout: GridLayout::default(),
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
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&opp_id, "CloseDate")
                        .with_granularity(DateGranularity::FiscalQuarter),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 2,
                        by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                    },
                }]),
            },
        )
        .expect("save fiscal top2");
    match session
        .query_visual(&report.id, &page_id, &fiscal_topn_vis.id, &[], 0)
        .expect("query fiscal top2")
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["FY2026-Q1", "FY2026-Q2"]);
            assert_eq!(series[0].values, vec![Some(700.0), Some(350.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // Bottom 2 Calendar Quarters on CreatedDate (TIMESTAMPTZ, ICU-free):
    // 2025-Q1 (700), 2025-Q2 (350), 2025-Q3 (150), 2026-Q1 (100) -> Bottom 2 = 2026-Q1 (100) & 2025-Q3 (150)
    let ts_bottom_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Bottom 2 Created Quarters".into(),
                layout: GridLayout::default(),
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
                    field: FieldRef::new(&opp_id, "CreatedDate")
                        .with_granularity(DateGranularity::Quarter),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Bottom,
                        count: 2,
                        by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
                    },
                }]),
            },
        )
        .expect("save ts bottom2");
    match session
        .query_visual(&report.id, &page_id, &ts_bottom_vis.id, &[], 0)
        .expect("query ts bottom2")
    {
        VisualData::KpiCard { value, .. } => {
            assert_eq!(value, Some(250.0));
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // 6. Page Slicer also runs before Top-N:
    let _west_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Region".into(),
                field: FieldRef::new(&acct_id, "Region"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["West".into()],
                    include_null: false,
                }),
            },
        )
        .expect("save West slicer");
    match session
        .query_visual(&report.id, &page_id, &top2_vis.id, &[], 0)
        .expect("query top2 under West slicer")
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            // Only West accounts (Gamma=600, Delta=100) are eligible before Top 2 runs
            assert_eq!(categories, vec!["Gamma", "Delta"]);
            assert_eq!(series[0].values, vec![Some(600.0), Some(100.0)]);
            assert_eq!(applied_filter_count, 2);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 7. Schema-drift warnings flag broken `by` column, broken Measure, and missing Measure inside TopN:
    let missing_measure_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Missing Measure TopN".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Id")),
                    measure_id: None,
                    aggregation: Aggregation::Count,
                    format: NumberFormat::Number,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&acct_id, "Name"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 3,
                        by: ValueField::new_measure("m-does-not-exist"),
                    },
                }]),
            },
        )
        .expect("save missing measure topN");

    // Refresh Opportunities dropping WonAmount (breaks `Win Rate` measure) and Amount (breaks `by` column on top2_vis)
    session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(opp_q_id),
            org_connection_id: org_id,
            dataset_name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, StageName, CloseDate, CreatedDate FROM Opportunity".into(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "AccountId".into(),
                    "StageName".into(),
                    "CloseDate".into(),
                    "CreatedDate".into(),
                ],
                rows: vec![HashMap::from([
                    ("Id".into(), json!("O1")),
                    ("AccountId".into(), json!("A1")),
                    ("StageName".into(), json!("Closed Won")),
                    ("CloseDate".into(), json!("2025-02-15")),
                    ("CreatedDate".into(), json!("2025-02-15T10:00:00.000+0000")),
                ])],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("StageName", "picklist"),
                describe("CloseDate", "date"),
                describe("CreatedDate", "datetime"),
            ]),
        })
        .expect("refresh Opportunities dropping Amount and WonAmount");

    let snap = session.data_model_snapshot();
    // Broken `by` column on top2_vis (Amount dropped)
    assert!(
        snap.warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == top2_vis.id
                && w.missing_column.eq_ignore_ascii_case("Amount")
                && w.message.contains("Visual Filter")
        }),
        "expected Visual Filter schema drift warning for dropped `by` column `Amount`, got {:?}",
        snap.warnings
    );
    // Missing Measure on missing_measure_vis
    assert!(
        snap.warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == missing_measure_vis.id
                && w.message.contains("missing Measure")
                && w.message.contains("m-does-not-exist")
        }),
        "expected missing Measure schema drift warning on TopN Visual Filter, got {:?}",
        snap.warnings
    );
    // Broken Measure on bottom2_measure_vis (Win Rate references dropped WonAmount/Amount)
    assert!(
        snap.warnings.iter().any(|w| {
            w.target_kind == BrokenReferenceKind::Visual
                && w.target_id == bottom2_measure_vis.id
                && w.message.contains("broken Measure")
                && w.message.contains("Win Rate")
        }),
        "expected broken Measure schema drift warning on TopN Visual Filter, got {:?}",
        snap.warnings
    );
}

#[test]
fn applies_top_n_parity_across_all_visual_types_exports_and_null_buckets() {
    let (mut session, _org_id, _opp_q_id, acct_id, opp_id, _win_rate_id, _acct_q_id) =
        seed_top_n_analytics_model();
    let report = session
        .create_report("Top-N Parity".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    // Top 2 Accounts.Name by SUM(Opportunities.Amount) = Gamma (600: O1=400, O2=200) and Alpha (300: O4=150, O5=150)
    // Combined total = 900 across 4 Opportunity rows.
    let top2_acct = vec![VisualFilter {
        id: String::new(),
        field: FieldRef::new(&acct_id, "Name"),
        condition: VisualFilterCondition::TopN {
            direction: TopNDirection::Top,
            count: 2,
            by: ValueField::new(FieldRef::new(&opp_id, "Amount"), Aggregation::Sum),
        },
    }];

    // 1. Table (with totals) + CSV & XLSX export parity
    let table_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Top 2 Accounts Table".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&acct_id, "Name"),
                        FieldRef::new(&opp_id, "Id"),
                        FieldRef::new(&opp_id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 50,
                    show_totals: true,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save Table");
    match session
        .query_visual(&report.id, &page_id, &table_vis.id, &[], 0)
        .expect("query Table")
    {
        VisualData::Table {
            rows,
            total_rows,
            totals,
            ..
        } => {
            assert_eq!(total_rows, 4);
            assert_eq!(rows.len(), 4);
            let names: Vec<&str> = rows
                .iter()
                .map(|r| r[0].as_str().expect("account name"))
                .collect();
            assert!(names.iter().all(|&n| n == "Gamma" || n == "Alpha"));
            let total_amount = totals.as_ref().and_then(|t| {
                t[2].as_f64()
                    .or_else(|| t[2].as_str().and_then(|s| s.parse::<f64>().ok()))
            });
            assert_eq!(total_amount, Some(900.0));
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // Export Table to CSV and verify exact Top-2 rows + Total row
    let csv_path =
        std::env::temp_dir().join(format!("soql-bi-topn-table-{}.csv", std::process::id()));
    let csv_res = session
        .export_visual_csv(&report.id, &page_id, &table_vis.id, &[], &csv_path)
        .expect("export CSV");
    assert_eq!(csv_res.rows_exported, 5); // 4 data rows + 1 Total row
    let csv_text = std::fs::read_to_string(&csv_path).expect("read CSV");
    assert!(csv_text.contains("Gamma"));
    assert!(csv_text.contains("Alpha"));
    assert!(!csv_text.contains("Beta"));
    assert!(!csv_text.contains("Delta"));
    assert!(csv_text.contains("900"));
    let _ = std::fs::remove_file(&csv_path);

    // 2. BarChart (legacy)
    let bar_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Legacy Bar".into(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&acct_id, "Name")),
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save BarChart");
    match session
        .query_visual(&report.id, &page_id, &bar_vis.id, &[], 0)
        .expect("query BarChart")
    {
        VisualData::BarChart {
            categories, values, ..
        } => {
            assert_eq!(categories, vec!["Gamma", "Alpha"]);
            assert_eq!(values, vec![Some(600.0), Some(300.0)]);
        }
        other => panic!("expected BarChart, got {other:?}"),
    }

    // 3. All 6 Cartesian variants (ClusteredColumn, StackedColumn, ClusteredBar, StackedBar, Line, Area)
    let amount_val = vec![ValueField::new(
        FieldRef::new(&opp_id, "Amount"),
        Aggregation::Sum,
    )];
    let cartesian_configs = vec![
        VisualConfig::ClusteredColumn {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
        VisualConfig::StackedColumn {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
        VisualConfig::ClusteredBar {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
        VisualConfig::StackedBar {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
        VisualConfig::Line {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
        VisualConfig::Area {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            values: amount_val.clone(),
            sort_by: ChartSortBy::Value,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
    ];
    for (idx, cfg) in cartesian_configs.into_iter().enumerate() {
        let vis = session
            .save_visual(
                &report.id,
                &page_id,
                VisualInput {
                    id: None,
                    title: format!("Cartesian {idx}"),
                    layout: GridLayout::default(),
                    config: cfg,
                    filters: Some(top2_acct.clone()),
                },
            )
            .expect("save cartesian");
        match session
            .query_visual(&report.id, &page_id, &vis.id, &[], 0)
            .expect("query cartesian")
        {
            VisualData::SeriesChart {
                categories, series, ..
            } => {
                assert_eq!(categories, vec!["Gamma", "Alpha"]);
                assert_eq!(series[0].values, vec![Some(600.0), Some(300.0)]);
            }
            other => panic!("expected SeriesChart, got {other:?}"),
        }
    }

    // 4. Combo
    let combo_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Combo Top 2".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Combo {
                    dimension: Some(FieldRef::new(&acct_id, "Name")),
                    legend: None,
                    column_values: amount_val.clone(),
                    line_values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "WonAmount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save Combo");
    match session
        .query_visual(&report.id, &page_id, &combo_vis.id, &[], 0)
        .expect("query Combo")
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["Gamma", "Alpha"]);
            assert_eq!(series[0].values, vec![Some(600.0), Some(300.0)]);
            assert_eq!(series[1].values, vec![Some(400.0), Some(150.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    // 5. KpiCard
    let kpi_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "KPI Top 2".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save KPI");
    match session
        .query_visual(&report.id, &page_id, &kpi_vis.id, &[], 0)
        .expect("query KPI")
    {
        VisualData::KpiCard {
            value,
            record_count,
            ..
        } => {
            assert_eq!(value, Some(900.0));
            assert_eq!(record_count, 4);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }

    // 6. Distribution variants (Pie, Donut, Funnel, Treemap)
    let dist_configs = vec![
        VisualConfig::Pie {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            value_field: Some(FieldRef::new(&opp_id, "Amount")),
            measure_id: None,
            aggregation: Aggregation::Sum,
            sort_direction: SortDirection::Desc,
            limit: 15,
        },
        VisualConfig::Donut {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            value_field: Some(FieldRef::new(&opp_id, "Amount")),
            measure_id: None,
            aggregation: Aggregation::Sum,
            sort_direction: SortDirection::Desc,
            limit: 15,
        },
        VisualConfig::Funnel {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            value_field: Some(FieldRef::new(&opp_id, "Amount")),
            measure_id: None,
            aggregation: Aggregation::Sum,
            sort_direction: SortDirection::Desc,
            limit: 15,
        },
        VisualConfig::Treemap {
            dimension: Some(FieldRef::new(&acct_id, "Name")),
            legend: None,
            value_field: Some(FieldRef::new(&opp_id, "Amount")),
            measure_id: None,
            aggregation: Aggregation::Sum,
            sort_direction: SortDirection::Desc,
            limit: 25,
        },
    ];
    for (idx, cfg) in dist_configs.into_iter().enumerate() {
        let vis = session
            .save_visual(
                &report.id,
                &page_id,
                VisualInput {
                    id: None,
                    title: format!("Dist {idx}"),
                    layout: GridLayout::default(),
                    config: cfg,
                    filters: Some(top2_acct.clone()),
                },
            )
            .expect("save distribution");
        match session
            .query_visual(&report.id, &page_id, &vis.id, &[], 0)
            .expect("query distribution")
        {
            VisualData::SeriesChart {
                categories, series, ..
            } => {
                assert_eq!(categories, vec!["Gamma", "Alpha"]);
                assert_eq!(series[0].values, vec![Some(600.0), Some(300.0)]);
            }
            other => panic!("expected SeriesChart, got {other:?}"),
        }
    }

    // 7. Scatter
    let scatter_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Scatter Top 2".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Scatter {
                    detail: Some(FieldRef::new(&acct_id, "Name")),
                    legend: None,
                    x_field: Some(ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )),
                    y_field: Some(ValueField::new(
                        FieldRef::new(&opp_id, "WonAmount"),
                        Aggregation::Sum,
                    )),
                    size_field: None,
                    limit: 200,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save Scatter");
    match session
        .query_visual(&report.id, &page_id, &scatter_vis.id, &[], 0)
        .expect("query Scatter")
    {
        VisualData::Scatter { series, .. } => {
            assert_eq!(series.len(), 1);
            let mut labels: Vec<String> = series[0]
                .points
                .iter()
                .filter_map(|p| p.label.clone())
                .collect();
            labels.sort();
            assert_eq!(labels, vec!["Alpha", "Gamma"]);
        }
        other => panic!("expected Scatter, got {other:?}"),
    }

    // 8. Matrix (rows, row totals, grand totals) + XLSX export parity
    let matrix_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Matrix Top 2".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&acct_id, "Name")],
                    columns: vec![FieldRef::new(&opp_id, "StageName")],
                    values: amount_val,
                    sort_direction: SortDirection::Desc,
                    row_limit: 100,
                    column_limit: 25,
                    show_row_totals: true,
                    show_column_totals: true,
                },
                filters: Some(top2_acct.clone()),
            },
        )
        .expect("save Matrix");
    match session
        .query_visual(&report.id, &page_id, &matrix_vis.id, &[], 0)
        .expect("query Matrix")
    {
        VisualData::Matrix {
            rows, grand_totals, ..
        } => {
            let row_names: Vec<&str> = rows.iter().map(|r| r.row_keys[0].as_str()).collect();
            assert_eq!(row_names, vec!["Gamma", "Alpha"]);
            assert_eq!(grand_totals, vec![Some(900.0)]);
        }
        other => panic!("expected Matrix, got {other:?}"),
    }

    // Single-visual XLSX & full-Page XLSX export parity
    let xlsx_vis_path =
        std::env::temp_dir().join(format!("soql-bi-topn-matrix-{}.xlsx", std::process::id()));
    let xlsx_vis_res = session
        .export_visual_xlsx(&report.id, &page_id, &matrix_vis.id, &[], &xlsx_vis_path)
        .expect("export matrix xlsx");
    assert_eq!(xlsx_vis_res.sheet_count, 1);
    assert_eq!(xlsx_vis_res.rows_exported, 3); // 2 data rows (Gamma, Alpha) + 1 Total row
    let _ = std::fs::remove_file(&xlsx_vis_path);

    let xlsx_page_path =
        std::env::temp_dir().join(format!("soql-bi-topn-page-{}.xlsx", std::process::id()));
    let xlsx_page_res = session
        .export_page_xlsx(&report.id, &page_id, &[], &xlsx_page_path)
        .expect("export page xlsx");
    assert_eq!(xlsx_page_res.sheet_count, 16); // All 16 visuals on the page exported cleanly
    let _ = std::fs::remove_file(&xlsx_page_path);

    // 9. NULL / orphan bucket winning Top 1 propagates cleanly across 1 -> many Relationship:
    // Using seed_visual_filter_model where NULL/orphan Accounts.Industry has 800 + 1600 = 2400 (largest!).
    let (mut null_session, _o, _q, null_acct_id, null_opp_id) = seed_visual_filter_model();
    let null_rep = null_session
        .create_report("Null Bucket TopN".into())
        .expect("create report");
    let null_page = null_rep.pages[0].id.clone();
    let null_kpi = null_session
        .save_visual(
            &null_rep.id,
            &null_page,
            VisualInput {
                id: None,
                title: "Top 1 Industry (Blank wins)".into(),
                layout: GridLayout::default(),
                config: VisualConfig::KpiCard {
                    value_field: Some(FieldRef::new(&null_opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&null_acct_id, "Industry"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 1,
                        by: ValueField::new(
                            FieldRef::new(&null_opp_id, "Amount"),
                            Aggregation::Sum,
                        ),
                    },
                }]),
            },
        )
        .expect("save null top1 KPI");
    match null_session
        .query_visual(&null_rep.id, &null_page, &null_kpi.id, &[], 0)
        .expect("query null top1 KPI")
    {
        VisualData::KpiCard {
            value,
            record_count,
            ..
        } => {
            // O4 (800, parent Industry=NULL) + O5 (1600, orphan AccountId=NULL) = 2400!
            assert_eq!(value, Some(2400.0));
            assert_eq!(record_count, 2);
        }
        other => panic!("expected KpiCard, got {other:?}"),
    }
}
