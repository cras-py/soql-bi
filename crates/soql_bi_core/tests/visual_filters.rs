use std::collections::HashMap;
use std::fs::File;
use std::io::Write;

use serde_json::{json, Value};
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    Aggregation, BrokenReferenceKind, CliRunner, CoreError, CrossFilter, DiscoveredSfOrg,
    FetchedQueryData, FieldRef, FilterDirection, GridLayout, NumberFormat, RelationshipInput,
    SaveQueryInput, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection, VisualConfig,
    VisualData, VisualFilter, VisualFilterCondition, VisualInput, WorkbookSession,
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
