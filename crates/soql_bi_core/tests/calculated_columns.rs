use std::collections::HashMap;
use std::fs::File;
use std::io::Read;

use duckdb::Connection;
use serde_json::json;
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    BrokenReferenceKind, ChartSortBy, CliRunner, CoreError, DiscoveredSfOrg, FetchedQueryData,
    FieldRef, FilterDirection, GridLayout, NumberFormat, RelationshipInput,
    SaveCalculatedColumnInput, SaveDerivedTableInput, SaveMeasureInput, SaveQueryInput,
    SlicerInput, SlicerMode, SlicerSelection, SortDirection, TopNDirection, ValueField,
    VisualConfig, VisualData, VisualFilter, VisualFilterCondition, VisualInput, WorkbookSession,
};
use zip::ZipArchive;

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

fn seed_sales_session() -> (WorkbookSession, String, String, String, String) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Calc Org".into()),
        DiscoveredSfOrg {
            alias: Some("calc-org".into()),
            username: "calc@example.com".into(),
            org_id: "00DCALC00000001".into(),
            instance_url: "https://calc.example.salesforce.com".into(),
            api_version: "62.0".into(),
            is_sandbox: true,
            connected_status: Some("Connected".into()),
        },
    );

    let tier_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "TierTargets".into(),
            soql: "SELECT TierKey, TargetMultiplier FROM TierTarget__c".into(),
            max_rows: None,
        })
        .expect("create TierTargets query")
        .query;

    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, Name, StageName, Amount, DiscountPct, Account.Name FROM Opportunity"
                .into(),
            max_rows: None,
        })
        .expect("create Opportunities query")
        .query;

    let tier_ds = session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(tier_q.id.clone()),
            org_connection_id: org.id.clone(),
            dataset_name: tier_q.name.clone(),
            soql: tier_q.soql.clone(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["TierKey".into(), "TargetMultiplier".into()],
                rows: vec![
                    HashMap::from([
                        ("TierKey".into(), json!("Enterprise")),
                        ("TargetMultiplier".into(), json!(2.0)),
                    ]),
                    HashMap::from([
                        ("TierKey".into(), json!("SMB")),
                        ("TargetMultiplier".into(), json!(1.0)),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("TierKey", "string"),
                describe("TargetMultiplier", "double"),
            ]),
        })
        .expect("store TierTargets");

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
                    "Name".into(),
                    "StageName".into(),
                    "Amount".into(),
                    "DiscountPct".into(),
                    "Account.Name".into(),
                ],
                rows: vec![
                    HashMap::from([
                        ("Id".into(), json!("O1")),
                        ("Name".into(), json!("Deal A")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(1000.0)),
                        ("DiscountPct".into(), json!(10.0)),
                        ("Account.Name".into(), json!("Acme")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O2")),
                        ("Name".into(), json!("Deal B")),
                        ("StageName".into(), json!("Proposal")),
                        ("Amount".into(), json!(400.0)),
                        ("DiscountPct".into(), json!(0.0)),
                        ("Account.Name".into(), json!("Globex")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("O3")),
                        ("Name".into(), json!("Deal C")),
                        ("StageName".into(), json!("Closed Won")),
                        ("Amount".into(), json!(600.0)),
                        ("DiscountPct".into(), json!(25.0)),
                        ("Account.Name".into(), json!("Initech")),
                    ]),
                ],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("DiscountPct", "percent"),
                describe("Account.Name", "string"),
            ]),
        })
        .expect("store Opportunities");

    (session, org.id, opp_q.id, tier_ds.id, opp_ds.id)
}

#[test]
fn validates_scalar_sql_rejects_unsafe_constructs_and_derived_tables() {
    let (mut session, _org_id, _opp_q_id, _tier_id, opp_id) = seed_sales_session();

    // Create a Derived Table to verify Calculated Columns cannot be added to Derived Tables
    let dt = session
        .create_derived_table(SaveDerivedTableInput {
            name: "WonOpps".into(),
            sql: "SELECT Id, Amount FROM Opportunities WHERE StageName = 'Closed Won'".into(),
        })
        .expect("create derived table");

    let on_dt = session.save_calculated_column(SaveCalculatedColumnInput {
        id: None,
        dataset_id: dt.definition.id.clone(),
        name: "BadOnDt".into(),
        expression: "Amount * 2".into(),
    });
    assert!(matches!(on_dt, Err(CoreError::InvalidCalculatedColumn(_))));

    // Disallowed expressions: DDL/DML, SELECT/subquery, aggregate, window, file func, semicolon, table-qualified
    let bad_exprs = [
        "",
        "SUM(Amount)",
        "COUNT(*)",
        "AVG(Amount) OVER (PARTITION BY StageName)",
        "ROW_NUMBER() OVER (ORDER BY Amount)",
        "regr_slope(Amount, DiscountPct)",
        "(SELECT MAX(Amount) FROM Opportunities)",
        "Amount; DROP TABLE Opportunities",
        "read_parquet('/etc/passwd')",
        "Opportunities.Amount * 2",
        "UnknownColumn + 1",
    ];
    for expr in bad_exprs {
        let res = session.validate_calculated_column(&SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "TestCol".into(),
            expression: expr.into(),
        });
        assert!(
            !res.valid,
            "expected expression `{expr}` to be rejected, got {res:?}"
        );
        assert!(res.error.is_some());
    }

    // Colliding with an existing raw column (case-insensitively) is rejected
    let raw_collision = session.save_calculated_column(SaveCalculatedColumnInput {
        id: None,
        dataset_id: opp_id.clone(),
        name: "amount".into(),
        expression: "Amount * 2".into(),
    });
    assert!(matches!(
        raw_collision,
        Err(CoreError::InvalidCalculatedColumn(_))
    ));

    // Valid scalar expression referencing flattened Salesforce column `"Account.Name"` + trailing comment
    let valid = session.validate_calculated_column(&SaveCalculatedColumnInput {
        id: None,
        dataset_id: opp_id.clone(),
        name: "AccountLabel".into(),
        expression: "\"Account.Name\" || ' (' || StageName || ')' -- trailing comment".into(),
    });
    assert!(valid.valid, "expected valid expression, got {valid:?}");
    assert_eq!(valid.duckdb_type.as_deref(), Some("VARCHAR"));

    // Valid scalar `IS DISTINCT FROM` expression is allowed
    let distinct_from = session.validate_calculated_column(&SaveCalculatedColumnInput {
        id: None,
        dataset_id: opp_id.clone(),
        name: "IsNotLost".into(),
        expression: "StageName IS DISTINCT FROM 'Closed Lost'".into(),
    });
    assert!(
        distinct_from.valid,
        "expected IS DISTINCT FROM to be valid, got {distinct_from:?}"
    );
    assert_eq!(distinct_from.duckdb_type.as_deref(), Some("BOOLEAN"));
}

#[test]
fn chains_calculated_columns_topologically_rejects_cycles_and_edits_or_deletes_without_soql_refetch(
) {
    let (mut session, _org_id, _opp_q_id, _tier_id, opp_id) = seed_sales_session();

    // 1. Create NetAmount = Amount * (1.0 - COALESCE(DiscountPct, 0) / 100.0)
    // Values: O1 = 900, O2 = 400, O3 = 450
    let net_res = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "NetAmount".into(),
            expression: "CAST(Amount AS DOUBLE) * (1.0 - COALESCE(DiscountPct, 0.0) / 100.0)"
                .into(),
        })
        .expect("create NetAmount");
    assert!(net_res.column.last_error.is_none());
    let net_col_meta = net_res
        .dataset
        .columns
        .iter()
        .find(|c| c.name == "NetAmount")
        .expect("NetAmount column in summary");
    assert!(net_col_meta.is_calculated);
    assert_eq!(net_col_meta.duckdb_type, "DOUBLE");
    assert!(net_res
        .dataset
        .columns
        .iter()
        .find(|c| c.name == "Amount")
        .is_some_and(|c| !c.is_calculated));

    // Duplicate sibling name (case-insensitive) is rejected
    let dup = session.save_calculated_column(SaveCalculatedColumnInput {
        id: None,
        dataset_id: opp_id.clone(),
        name: "netamount".into(),
        expression: "Amount".into(),
    });
    assert!(matches!(dup, Err(CoreError::InvalidCalculatedColumn(_))));

    // 2. Chain DealTier on NetAmount: >= 500 -> 'Enterprise', else 'SMB'
    // Values: O1 = Enterprise (900), O2 = SMB (400), O3 = SMB (450)
    let tier_res = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "DealTier".into(),
            expression: "CASE WHEN NetAmount >= 500 THEN 'Enterprise' ELSE 'SMB' END".into(),
        })
        .expect("create DealTier");
    assert!(tier_res
        .dataset
        .columns
        .iter()
        .any(|c| c.name == "DealTier" && c.is_calculated));

    // 3. Self-cycle and 2-node cycle are rejected cleanly
    let self_cycle = session.save_calculated_column(SaveCalculatedColumnInput {
        id: None,
        dataset_id: opp_id.clone(),
        name: "LoopCol".into(),
        expression: "LoopCol + 1".into(),
    });
    assert!(matches!(
        self_cycle,
        Err(CoreError::CalculatedColumnCycle(_))
    ));

    let two_cycle = session.save_calculated_column(SaveCalculatedColumnInput {
        id: Some(net_res.column.id.clone()),
        dataset_id: opp_id.clone(),
        name: "NetAmount".into(),
        expression: "CASE WHEN DealTier = 'Enterprise' THEN 100.0 ELSE 50.0 END".into(),
    });
    assert!(matches!(
        two_cycle,
        Err(CoreError::CalculatedColumnCycle(_))
    ));

    // 4. Edit NetAmount without re-fetching SOQL (now flat 1000.0 for Closed Won, else 100.0):
    // O1 = 1000 (Enterprise), O2 = 100 (SMB), O3 = 1000 (Enterprise) -> chained DealTier recomputes!
    let edited = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: Some(net_res.column.id.clone()),
            dataset_id: opp_id.clone(),
            name: "NetAmount".into(),
            expression: "CASE WHEN StageName = 'Closed Won' THEN 1000.0 ELSE 100.0 END".into(),
        })
        .expect("edit NetAmount");
    assert_eq!(edited.dataset.row_count, 3);

    let preview = session
        .preview_dataset(&opp_id, 0, 10)
        .expect("preview Opportunities");
    let net_idx = preview
        .dataset
        .columns
        .iter()
        .position(|c| c.name == "NetAmount")
        .unwrap();
    let tier_idx = preview
        .dataset
        .columns
        .iter()
        .position(|c| c.name == "DealTier")
        .unwrap();
    let net_vals: Vec<f64> = preview
        .rows
        .iter()
        .map(|r| {
            r[net_idx]
                .as_f64()
                .or_else(|| r[net_idx].as_str().and_then(|s| s.parse::<f64>().ok()))
                .expect("numeric NetAmount")
        })
        .collect();
    let tier_vals: Vec<&str> = preview
        .rows
        .iter()
        .map(|r| r[tier_idx].as_str().unwrap())
        .collect();
    assert_eq!(net_vals, vec![1000.0, 100.0, 1000.0]);
    assert_eq!(tier_vals, vec!["Enterprise", "SMB", "Enterprise"]);

    // 5. Delete DealTier without re-fetching SOQL -> raw cols + NetAmount remain intact
    session
        .delete_calculated_column(&tier_res.column.id)
        .expect("delete DealTier");
    let ds_after = session
        .list_datasets()
        .into_iter()
        .find(|d| d.id == opp_id)
        .unwrap();
    assert!(!ds_after.columns.iter().any(|c| c.name == "DealTier"));
    assert!(ds_after
        .columns
        .iter()
        .any(|c| c.name == "NetAmount" && c.is_calculated));
    assert!(ds_after
        .columns
        .iter()
        .any(|c| c.name == "Amount" && !c.is_calculated));
    assert_eq!(ds_after.row_count, 3);
}

#[test]
fn integrates_calculated_columns_across_relationships_derived_tables_measures_slicers_visuals_exports_persistence_and_drift(
) {
    let (mut session, org_id, opp_q_id, tier_id, opp_id) = seed_sales_session();

    // Create chained Calculated Columns on Opportunities
    let net = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "NetAmount".into(),
            expression: "CAST(Amount AS DOUBLE) * (1.0 - COALESCE(DiscountPct, 0.0) / 100.0)"
                .into(),
        })
        .expect("NetAmount")
        .column;
    let _tier = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "DealTier".into(),
            expression: "CASE WHEN NetAmount >= 500 THEN 'Enterprise' ELSE 'SMB' END".into(),
        })
        .expect("DealTier")
        .column;
    let _stage_upper = session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "StageUpper".into(),
            expression: "UPPER(StageName)".into(),
        })
        .expect("StageUpper")
        .column;

    // 1. Relationship joining TierTargets.TierKey (1) -> Opportunities.DealTier (many, calculated!)
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: tier_id.clone(),
            from_column: "TierKey".into(),
            to_dataset_id: opp_id.clone(),
            to_column: "DealTier".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create relationship to calculated column");

    // 2. Derived Table referencing Calculated Columns (auto-rematerializes on edit!)
    let dt = session
        .create_derived_table(SaveDerivedTableInput {
            name: "NetByTier".into(),
            sql: "SELECT DealTier, SUM(NetAmount) AS TotalNet FROM Opportunities GROUP BY DealTier"
                .into(),
        })
        .expect("create Derived Table using Calculated Columns");
    assert_eq!(dt.summary.row_count, 2);

    // 3. Measure referencing Calculated Column
    let net_measure = session
        .create_measure(SaveMeasureInput {
            name: "Total Net".into(),
            dataset_id: opp_id.clone(),
            expression: "SUM(NetAmount)".into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create Measure on Calculated Column");

    // 4. Report with Slicer, ClusteredColumn + TopN Visual Filter, and CSV export using Calculated Columns
    let report = session
        .create_report("Calc Report".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    let _slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Tier".into(),
                field: FieldRef::new(&tier_id, "TierKey"),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec!["SMB".into()],
                    include_null: false,
                }),
            },
        )
        .expect("save Tier slicer");

    // Also attach a Slicer directly on Calculated Column `Opportunities.DealTier` and verify options query
    let calc_slicer = session
        .save_slicer(
            &report.id,
            &page_id,
            SlicerInput {
                id: None,
                title: "Calculated Deal Tier".into(),
                field: FieldRef::new(&opp_id, "DealTier"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("save Calculated Column slicer");
    let calc_slicer_opts = session
        .query_slicer_options(&report.id, &page_id, &calc_slicer.id, None, None)
        .expect("query slicer options on Calculated Column");
    assert!(format!("{calc_slicer_opts:?}").contains("SMB"));

    let chart = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Net by Stage".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&opp_id, "StageUpper")),
                    legend: None,
                    values: vec![ValueField::new_measure(&net_measure.id)],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
                filters: Some(vec![VisualFilter {
                    id: String::new(),
                    field: FieldRef::new(&opp_id, "StageUpper"),
                    condition: VisualFilterCondition::TopN {
                        direction: TopNDirection::Top,
                        count: 1,
                        by: ValueField::new_measure(&net_measure.id),
                    },
                }]),
            },
        )
        .expect("save chart");

    // Under Slicer TierKey=SMB -> O2 (PROPOSAL, 400) & O3 (CLOSED WON, 450); Top 1 = CLOSED WON (450)!
    match session
        .query_visual(&report.id, &page_id, &chart.id, &[], 0)
        .expect("query chart")
    {
        VisualData::SeriesChart {
            categories, series, ..
        } => {
            assert_eq!(categories, vec!["CLOSED WON"]);
            assert_eq!(series[0].values, vec![Some(450.0)]);
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }

    let csv_path =
        std::env::temp_dir().join(format!("soql-bi-calc-col-{}.csv", std::process::id()));
    let csv_res = session
        .export_visual_csv(&report.id, &page_id, &chart.id, &[], &csv_path)
        .expect("export CSV");
    assert_eq!(csv_res.rows_exported, 1);
    let csv_text = std::fs::read_to_string(&csv_path).expect("read CSV");
    assert!(csv_text.contains("CLOSED WON"));
    assert!(csv_text.contains("450"));
    let _ = std::fs::remove_file(&csv_path);

    // 5. Editing NetAmount automatically re-materializes dependent Derived Table `NetByTier`
    session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: Some(net.id.clone()),
            dataset_id: opp_id.clone(),
            name: "NetAmount".into(),
            expression: "CAST(Amount AS DOUBLE)".into(), // O1=1000 (Ent), O2=400 (SMB), O3=600 (Ent)
        })
        .expect("edit NetAmount");
    let dt_preview = session
        .preview_dataset(&dt.definition.id, 0, 10)
        .expect("preview NetByTier after edit");
    let dt_totals: HashMap<String, f64> = dt_preview
        .rows
        .iter()
        .map(|r| (r[0].as_str().unwrap().to_string(), r[1].as_f64().unwrap()))
        .collect();
    assert_eq!(dt_totals.get("Enterprise"), Some(&1600.0));
    assert_eq!(dt_totals.get("SMB"), Some(&400.0));

    // 6. Save .soqlbi -> verify Parquet inside ZIP stores ONLY raw SOQL columns, NOT calculated columns!
    let wb_path =
        std::env::temp_dir().join(format!("soql-bi-calc-wb-{}.soqlbi", std::process::id()));
    session.save_workbook(Some(&wb_path)).expect("save .soqlbi");

    {
        let file = File::open(&wb_path).expect("open zip");
        let mut zip = ZipArchive::new(file).expect("parse zip");
        let parquet_name = format!("data/{}.parquet", opp_id);
        let mut entry = zip.by_name(&parquet_name).expect("opp parquet entry");
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).expect("read parquet bytes");
        let tmp_pq = std::env::temp_dir().join(format!(
            "soql-bi-calc-inspect-{}.parquet",
            std::process::id()
        ));
        std::fs::write(&tmp_pq, bytes).expect("write temp parquet");
        let inspect_conn = Connection::open_in_memory().expect("open inspect duckdb");
        let escaped = tmp_pq
            .to_string_lossy()
            .replace('\\', "/")
            .replace('\'', "''");
        let mut stmt = inspect_conn
            .prepare(&format!("DESCRIBE SELECT * FROM read_parquet('{escaped}')"))
            .expect("describe parquet");
        let mut rows = stmt.query([]).expect("query describe");
        let mut pq_cols = Vec::new();
        while let Some(r) = rows.next().expect("next") {
            pq_cols.push(r.get::<_, String>(0).expect("col name"));
        }
        let _ = std::fs::remove_file(&tmp_pq);
        assert!(pq_cols.contains(&"Amount".to_string()));
        assert!(!pq_cols.contains(&"NetAmount".to_string()));
        assert!(!pq_cols.contains(&"DealTier".to_string()));
        assert!(!pq_cols.contains(&"StageUpper".to_string()));
    }

    // Reopen .soqlbi -> Calculated Columns deterministically re-materialize with zero warnings!
    let (reopened, _) =
        WorkbookSession::open_workbook(&wb_path, &OfflineCli).expect("reopen .soqlbi");
    let reopened_snap = reopened.data_model_snapshot();
    assert!(
        reopened_snap.warnings.is_empty(),
        "expected zero drift warnings on reopen, got {:?}",
        reopened_snap.warnings
    );
    assert_eq!(reopened_snap.calculated_columns.len(), 3);
    let reopened_opp = reopened_snap
        .datasets
        .iter()
        .find(|d| d.id == opp_id)
        .unwrap();
    assert!(reopened_opp
        .columns
        .iter()
        .any(|c| c.name == "NetAmount" && c.is_calculated));
    let _ = std::fs::remove_file(&wb_path);

    // 7. Export .soqlbit Template -> opens cleanly with 0 rows and zero drift warnings,
    //    then healthy refresh populates Calculated Columns + dependent Derived Table!
    let tpl_path =
        std::env::temp_dir().join(format!("soql-bi-calc-tpl-{}.soqlbit", std::process::id()));
    session.export_template(&tpl_path).expect("export .soqlbit");
    let (mut tpl_session, open_res) =
        WorkbookSession::open_workbook(&tpl_path, &OfflineCli).expect("open .soqlbit");
    assert!(open_res.is_template);
    assert!(
        tpl_session.data_model_snapshot().warnings.is_empty(),
        "expected zero drift warnings opening template with calculated columns, got {:?}",
        tpl_session.data_model_snapshot().warnings
    );
    let _ = std::fs::remove_file(&tpl_path);

    let healthy_refresh = tpl_session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(opp_q_id.clone()),
            org_connection_id: org_id.clone(),
            dataset_name: "Opportunities".into(),
            soql: "SELECT Id, Name, StageName, Amount, DiscountPct, Account.Name FROM Opportunity"
                .into(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec![
                    "Id".into(),
                    "Name".into(),
                    "StageName".into(),
                    "Amount".into(),
                    "DiscountPct".into(),
                    "Account.Name".into(),
                ],
                rows: vec![HashMap::from([
                    ("Id".into(), json!("O50")),
                    ("Name".into(), json!("Fresh Deal")),
                    ("StageName".into(), json!("Closed Won")),
                    ("Amount".into(), json!(800.0)),
                    ("DiscountPct".into(), json!(0.0)),
                    ("Account.Name".into(), json!("Acme")),
                ])],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("Name", "string"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("DiscountPct", "percent"),
                describe("Account.Name", "string"),
            ]),
        })
        .expect("healthy template refresh");
    assert!(healthy_refresh
        .columns
        .iter()
        .any(|c| c.name == "DealTier" && c.is_calculated));
    let tpl_dt_preview = tpl_session
        .preview_dataset(&dt.definition.id, 0, 10)
        .expect("preview derived table after healthy template refresh");
    assert_eq!(tpl_dt_preview.rows.len(), 1);
    assert_eq!(tpl_dt_preview.rows[0][0].as_str(), Some("Enterprise"));

    // 8. SOQL refresh drops `Amount` (breaks NetAmount & downstream DealTier) AND introduces raw column `StageUpper`
    //    (collides with StageUpper!) -> refresh succeeds, raw data is preserved, drift warnings emitted,
    //    and a new Calculated Column referencing preserved raw `StageUpper` still validates & saves cleanly!
    let refreshed = tpl_session
        .store_fetched_dataset(FetchedQueryData {
            query_id: Some(opp_q_id),
            org_connection_id: org_id,
            dataset_name: "Opportunities".into(),
            soql: "SELECT Id, StageName, StageUpper FROM Opportunity".into(),
            max_rows: 1000,
            dataset: FlattenedDataset {
                columns: vec!["Id".into(), "StageName".into(), "StageUpper".into()],
                rows: vec![HashMap::from([
                    ("Id".into(), json!("O99")),
                    ("StageName".into(), json!("Prospecting")),
                    ("StageUpper".into(), json!("RAW_VALUE")),
                ])],
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("StageName", "picklist"),
                describe("StageUpper", "string"),
            ]),
        })
        .expect("refresh succeeds despite calculated column drift");
    assert_eq!(refreshed.row_count, 1);
    // Raw `StageUpper` column was preserved as non-calculated raw data
    let raw_su = refreshed
        .columns
        .iter()
        .find(|c| c.name == "StageUpper")
        .expect("raw StageUpper preserved");
    assert!(!raw_su.is_calculated);

    let drift_snap = tpl_session.data_model_snapshot();
    let cc_warnings: Vec<_> = drift_snap
        .warnings
        .iter()
        .filter(|w| w.target_kind == BrokenReferenceKind::CalculatedColumn)
        .collect();
    assert_eq!(
        cc_warnings.len(),
        3,
        "expected 3 CalculatedColumn drift warnings (NetAmount, DealTier, colliding StageUpper), got {cc_warnings:?}"
    );

    // Raw-column collision must NOT poison new Calculated Columns referencing the preserved raw `StageUpper` column
    let raw_ref_col = tpl_session
        .save_calculated_column(SaveCalculatedColumnInput {
            id: None,
            dataset_id: opp_id.clone(),
            name: "StageUpperLen".into(),
            expression: "LENGTH(StageUpper)".into(),
        })
        .expect("new calculated column referencing preserved raw StageUpper succeeds");
    assert!(raw_ref_col.column.last_error.is_none());
}
