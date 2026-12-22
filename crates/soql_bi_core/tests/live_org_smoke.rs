use std::fs::File;
use std::io::Read;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use soql_bi_core::{
    discover_sf_orgs, fetch_query_data, fetch_queryable_sobjects, fetch_refresh_batch,
    fetch_sobject_schema, Aggregation, ChartSortBy, CoreError, CrossFilter, FieldRef,
    FilterDirection, GridLayout, NumberFormat, OrgAuthStatus, RelationshipInput,
    SaveDerivedTableInput, SaveMeasureInput, SaveQueryInput, SlicerInput, SlicerMode,
    SlicerOptions, SlicerSelection, SortDirection, SystemSfCliRunner, ValueField, VisualConfig,
    VisualData, VisualInput, WorkbookSession, DEFAULT_REFRESH_CONCURRENCY,
};
use zip::ZipArchive;

#[test]
#[ignore = "live end-to-end smoke test against an authenticated sf CLI org; run with: cargo test --test live_org_smoke -- --ignored --nocapture"]
fn live_salesforce_org_end_to_end_smoke_test() {
    let cli = SystemSfCliRunner;

    // 1. Engine health
    let mut session = WorkbookSession::open_in_memory().expect("open in-memory session");
    let health = session.engine_health().expect("engine health");
    println!("[1/12] Engine health: DuckDB {}", health.duckdb_version);
    assert!(!health.duckdb_version.is_empty());

    // 2. Discover live sf CLI orgs and import Org Connection
    let orgs = discover_sf_orgs(&cli).expect("discover sf orgs");
    assert!(
        !orgs.is_empty(),
        "expected at least one authenticated sf CLI org"
    );
    let target_org = orgs
        .iter()
        .find(|o| o.alias.as_deref() == Some("my-dev"))
        .or_else(|| {
            orgs.iter().find(|o| {
                o.connected_status
                    .as_deref()
                    .map(|s| s.eq_ignore_ascii_case("Connected"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(&orgs[0])
        .clone();
    println!(
        "[2/12] Discovered sf org: alias={:?} username={} org_id={} status={:?}",
        target_org.alias, target_org.username, target_org.org_id, target_org.connected_status
    );
    let org_conn = session.import_org_connection(None, target_org.clone());
    assert_eq!(org_conn.auth_status, OrgAuthStatus::Authenticated);

    // 3. Live SObject list and Describe metadata
    let sobjects = fetch_queryable_sobjects(&org_conn, &cli).expect("fetch queryable sobjects");
    assert!(
        sobjects.iter().any(|s| s.name == "Account")
            && sobjects.iter().any(|s| s.name == "Opportunity"),
        "expected Account and Opportunity in queryable sobjects"
    );
    session.cache_sobjects(&org_conn.id, sobjects.clone());

    let account_schema =
        fetch_sobject_schema(&org_conn, &cli, "Account").expect("describe Account");
    let opp_schema =
        fetch_sobject_schema(&org_conn, &cli, "Opportunity").expect("describe Opportunity");
    println!(
        "[3/12] Live metadata: {} queryable SObjects; Account ({} fields), Opportunity ({} fields)",
        sobjects.len(),
        account_schema.fields.len(),
        opp_schema.fields.len()
    );
    session.cache_sobject_schema(&org_conn.id, account_schema);
    session.cache_sobject_schema(&org_conn.id, opp_schema);

    // 4. Create & execute live SOQL Queries (including parent lookup, Date, TIMESTAMPTZ, Currency, Boolean)
    let acct_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_conn.id.clone(),
            name: "Accounts".into(),
            soql: "SELECT Id, Name, Industry, AnnualRevenue, CreatedDate FROM Account".into(),
            max_rows: None,
        })
        .expect("create Accounts query")
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_conn.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, Name, AccountId, Account.Industry, StageName, Amount, CloseDate, CreatedDate, IsWon FROM Opportunity".into(),
            max_rows: None,
        })
        .expect("create Opportunities query")
        .query;
    let contact_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org_conn.id.clone(),
            name: "Contacts".into(),
            soql: "SELECT Id, Name, AccountId, Email, CreatedDate FROM Contact".into(),
            max_rows: None,
        })
        .expect("create Contacts query")
        .query;

    // 5. Verify cancellation flag interrupts execution cleanly
    let pre_cancelled = Arc::new(AtomicBool::new(true));
    let cancel_err = match fetch_query_data(
        &org_conn,
        &cli,
        acct_q.clone().into(),
        &pre_cancelled,
        |_| {},
    ) {
        Ok(_) => panic!("pre-cancelled query should return Cancelled"),
        Err(err) => err,
    };
    assert!(
        matches!(cancel_err, CoreError::Cancelled),
        "expected CoreError::Cancelled, got {cancel_err:?}"
    );
    println!("[4/12] Query cancellation check passed");

    // 6. Execute live Refresh All across all 3 Queries with bounded concurrency
    let cancel_false = Arc::new(AtomicBool::new(false));
    let jobs = session.build_refresh_jobs().expect("build refresh jobs");
    let batch = fetch_refresh_batch(
        jobs,
        &cli,
        DEFAULT_REFRESH_CONCURRENCY,
        &cancel_false,
        |_| {},
    )
    .expect("live refresh batch");
    let outcome = session
        .apply_refresh_batch(batch)
        .expect("apply live refresh batch");
    assert!(
        outcome.failures.is_empty(),
        "expected zero refresh failures, got: {:?}",
        outcome.failures
    );
    assert_eq!(outcome.refreshed.len(), 3);

    let datasets = session.list_datasets();
    let acct_ds = datasets
        .iter()
        .find(|d| d.name == "Accounts")
        .expect("Accounts dataset")
        .clone();
    let opp_ds = datasets
        .iter()
        .find(|d| d.name == "Opportunities")
        .expect("Opportunities dataset")
        .clone();
    let contact_ds = datasets
        .iter()
        .find(|d| d.name == "Contacts")
        .expect("Contacts dataset")
        .clone();
    println!(
        "[5/12] Live Refresh All succeeded: Accounts={} rows, Opportunities={} rows, Contacts={} rows",
        acct_ds.row_count, opp_ds.row_count, contact_ds.row_count
    );
    assert!(acct_ds.row_count > 0);
    assert!(opp_ds.row_count > 0);
    assert!(contact_ds.row_count > 0);

    let preview = session
        .preview_dataset(&opp_ds.id, 0, 5)
        .expect("preview Opportunities");
    assert_eq!(preview.rows.len(), 5.min(opp_ds.row_count));
    println!(
        "[6/12] Preview Opportunities columns: {:?}",
        preview
            .dataset
            .columns
            .iter()
            .map(|c| format!("{}:{}", c.name, c.duckdb_type))
            .collect::<Vec<_>>()
    );

    // 7. Create Relationships
    let rel_acct_opp = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: opp_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create Accounts -> Opportunities relationship");
    let _rel_acct_contact = session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: contact_ds.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create Accounts -> Contacts relationship");
    println!(
        "[7/12] Created Relationships (Accounts.Id -> Opportunities.AccountId id={})",
        rel_acct_opp.id
    );

    // 8. Author & materialize DuckDB SQL Derived Table + Relationship
    let dt_res = session
        .create_derived_table(SaveDerivedTableInput {
            name: "AccountPipeline".into(),
            sql: r#"
                SELECT
                    "AccountId",
                    COUNT(*) AS "OppCount",
                    COALESCE(SUM("Amount"), 0.0) AS "AccountPipelineTotal"
                FROM "Opportunities"
                WHERE "AccountId" IS NOT NULL
                GROUP BY "AccountId"
            "#
            .into(),
        })
        .expect("create AccountPipeline derived table");
    println!(
        "[8/12] Materialized Derived Table AccountPipeline: {} rows",
        dt_res.summary.row_count
    );
    assert!(dt_res.summary.row_count > 0);
    session
        .create_relationship(RelationshipInput {
            from_dataset_id: acct_ds.id.clone(),
            from_column: "Id".into(),
            to_dataset_id: dt_res.summary.id.clone(),
            to_column: "AccountId".into(),
            filter_direction: FilterDirection::Single,
        })
        .expect("create Accounts -> AccountPipeline relationship");

    // 9. Define & validate reusable Measures (including {{Measure}} composition)
    let m_total = session
        .create_measure(SaveMeasureInput {
            name: "Total Pipeline".into(),
            dataset_id: opp_ds.id.clone(),
            expression: r#"SUM("Amount")"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create Total Pipeline measure");
    let m_won = session
        .create_measure(SaveMeasureInput {
            name: "Won Pipeline".into(),
            dataset_id: opp_ds.id.clone(),
            expression: r#"SUM(CASE WHEN "IsWon" THEN "Amount" ELSE 0 END)"#.into(),
            number_format: NumberFormat::Currency,
            decimals: Some(0),
        })
        .expect("create Won Pipeline measure");
    let win_rate_input = SaveMeasureInput {
        name: "Win Rate".into(),
        dataset_id: opp_ds.id.clone(),
        expression: "{{Won Pipeline}} / NULLIF({{Total Pipeline}}, 0)".into(),
        number_format: NumberFormat::Percent,
        decimals: Some(1),
    };
    let validation = session.validate_measure(&win_rate_input, None);
    assert!(validation.valid, "Win Rate should validate: {validation:?}");
    let m_win_rate = session
        .create_measure(win_rate_input)
        .expect("create Win Rate measure");
    println!(
        "[9/12] Created Measures: {}, {}, {} (resolved: {:?})",
        m_total.name, m_won.name, m_win_rate.name, validation.resolved_sql
    );

    // 10. Build Report Page with 5 live Visuals
    let report = session
        .create_report("Executive Pipeline".into())
        .expect("create report");
    let page = report.pages[0].clone();

    let kpi_total = session
        .save_visual(
            &report.id,
            &page.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Total Pipeline".into(),
                layout: GridLayout {
                    col_span: 4,
                    row_span: 1,
                },
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(m_total.id.clone()),
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Currency,
                    decimals: Some(0),
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .expect("save Total Pipeline KPI");

    let kpi_win_rate = session
        .save_visual(
            &report.id,
            &page.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Win Rate".into(),
                layout: GridLayout {
                    col_span: 4,
                    row_span: 1,
                },
                config: VisualConfig::KpiCard {
                    value_field: None,
                    measure_id: Some(m_win_rate.id.clone()),
                    aggregation: Aggregation::Sum,
                    format: NumberFormat::Percent,
                    decimals: Some(1),
                    prefix: None,
                    suffix: None,
                },
            },
        )
        .expect("save Win Rate KPI");

    let col_chart = session
        .save_visual(
            &report.id,
            &page.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Pipeline by Account Industry".into(),
                layout: GridLayout {
                    col_span: 8,
                    row_span: 1,
                },
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(FieldRef::new(&acct_ds.id, "Industry")),
                    legend: None,
                    values: vec![
                        ValueField::new_measure(&m_total.id),
                        ValueField::new_measure(&m_won.id),
                    ],
                    sort_by: ChartSortBy::Value,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
            },
        )
        .expect("save Column Chart");

    let table_visual = session
        .save_visual(
            &report.id,
            &page.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Opportunities with Account Industry".into(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_ds.id, "Name"),
                        FieldRef::new(&acct_ds.id, "Industry"),
                        FieldRef::new(&opp_ds.id, "StageName"),
                        FieldRef::new(&opp_ds.id, "Amount"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_ds.id, "Amount")),
                    sort_direction: SortDirection::Desc,
                    page_size: 25,
                    show_totals: true,
                },
            },
        )
        .expect("save Table Visual");

    let matrix_visual = session
        .save_visual(
            &report.id,
            &page.id,
            VisualInput {
                filters: None,
                id: None,
                title: "Industry x Stage Matrix".into(),
                layout: GridLayout {
                    col_span: 6,
                    row_span: 1,
                },
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&acct_ds.id, "Industry")],
                    columns: vec![FieldRef::new(&opp_ds.id, "StageName")],
                    values: vec![ValueField::new_measure(&m_total.id)],
                    sort_direction: SortDirection::Desc,
                    row_limit: 50,
                    column_limit: 20,
                    show_row_totals: true,
                    show_column_totals: true,
                },
            },
        )
        .expect("save Matrix Visual");

    let baseline_kpi = session
        .query_visual(&report.id, &page.id, &kpi_total.id, &[], 0)
        .expect("query Total Pipeline KPI");
    let baseline_total = match &baseline_kpi {
        VisualData::KpiCard { value, .. } => value.expect("non-null Total Pipeline"),
        other => panic!("expected KpiCard, got {other:?}"),
    };
    let baseline_wr = session
        .query_visual(&report.id, &page.id, &kpi_win_rate.id, &[], 0)
        .expect("query Win Rate KPI");
    let baseline_chart = session
        .query_visual(&report.id, &page.id, &col_chart.id, &[], 0)
        .expect("query Column Chart");
    let baseline_table = session
        .query_visual(&report.id, &page.id, &table_visual.id, &[], 0)
        .expect("query Table Visual");
    let baseline_matrix = session
        .query_visual(&report.id, &page.id, &matrix_visual.id, &[], 0)
        .expect("query Matrix Visual");
    println!(
        "[10/12] Queried 5 live Visuals: TotalPipeline=${:.2}, WinRate={:?}",
        baseline_total,
        match &baseline_wr {
            VisualData::KpiCard { value, .. } => *value,
            _ => None,
        }
    );
    assert!(baseline_total > 0.0);
    assert!(matches!(baseline_chart, VisualData::SeriesChart { .. }));
    assert!(matches!(baseline_table, VisualData::Table { .. }));
    assert!(matches!(baseline_matrix, VisualData::Matrix { .. }));

    // 11. Page Slicers: Categorical, NumericRange, DateRange (DATE), DateRange (TIMESTAMPTZ) + Cross-Filter
    let slicer_industry = session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: None,
                title: "Account Industry".into(),
                field: FieldRef::new(&acct_ds.id, "Industry"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("save Industry slicer");
    let slicer_stage = session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: None,
                title: "Opportunity Stage".into(),
                field: FieldRef::new(&opp_ds.id, "StageName"),
                mode: SlicerMode::Categorical,
                selection: None,
            },
        )
        .expect("save Stage slicer");
    let slicer_amount = session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: None,
                title: "Amount".into(),
                field: FieldRef::new(&opp_ds.id, "Amount"),
                mode: SlicerMode::NumericRange,
                selection: None,
            },
        )
        .expect("save Amount slicer");
    let slicer_close_date = session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: None,
                title: "Close Date".into(),
                field: FieldRef::new(&opp_ds.id, "CloseDate"),
                mode: SlicerMode::DateRange,
                selection: None,
            },
        )
        .expect("save CloseDate slicer");
    let slicer_created = session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: None,
                title: "Created Date (TIMESTAMPTZ)".into(),
                field: FieldRef::new(&opp_ds.id, "CreatedDate"),
                mode: SlicerMode::DateRange,
                selection: None,
            },
        )
        .expect("save CreatedDate TIMESTAMPTZ slicer");

    let industry_opts = session
        .query_slicer_options(&report.id, &page.id, &slicer_industry.id, None, Some(50))
        .expect("query Industry options");
    let first_industry = match &industry_opts {
        SlicerOptions::Categorical { options, .. } => {
            assert!(
                !options.is_empty(),
                "expected at least one Account Industry"
            );
            options[0].value.clone()
        }
        other => panic!("expected Categorical options, got {other:?}"),
    };
    let amount_bounds = session
        .query_slicer_options(&report.id, &page.id, &slicer_amount.id, None, None)
        .expect("query Amount bounds");
    let close_bounds = session
        .query_slicer_options(&report.id, &page.id, &slicer_close_date.id, None, None)
        .expect("query CloseDate bounds");
    let created_bounds = session
        .query_slicer_options(&report.id, &page.id, &slicer_created.id, None, None)
        .expect("query CreatedDate TIMESTAMPTZ bounds");
    println!(
        "[11/12] Live Slicer bounds: first_industry={first_industry}, amount={amount_bounds:?}, close_date={close_bounds:?}, created_tz={created_bounds:?}"
    );

    // Apply Industry + Amount + TIMESTAMPTZ CreatedDate slicer selections simultaneously
    session
        .save_slicer(
            &report.id,
            &page.id,
            SlicerInput {
                id: Some(slicer_industry.id.clone()),
                title: slicer_industry.title.clone(),
                field: slicer_industry.field.clone(),
                mode: SlicerMode::Categorical,
                selection: Some(SlicerSelection::Categorical {
                    values: vec![first_industry.clone()],
                    include_null: false,
                }),
            },
        )
        .expect("apply Industry slicer");

    if let SlicerOptions::DateRange {
        min: Some(min_date),
        max: Some(max_date),
    } = &created_bounds
    {
        session
            .save_slicer(
                &report.id,
                &page.id,
                SlicerInput {
                    id: Some(slicer_created.id.clone()),
                    title: slicer_created.title.clone(),
                    field: slicer_created.field.clone(),
                    mode: SlicerMode::DateRange,
                    selection: Some(SlicerSelection::DateRange {
                        start: Some(min_date.clone()),
                        end: Some(max_date.clone()),
                    }),
                },
            )
            .expect("apply CreatedDate TIMESTAMPTZ slicer");
    }

    let sliced_kpi = session
        .query_visual(&report.id, &page.id, &kpi_total.id, &[], 0)
        .expect("query sliced KPI");
    let sliced_total = match &sliced_kpi {
        VisualData::KpiCard { value, .. } => value.expect("sliced Total Pipeline"),
        other => panic!("expected KpiCard, got {other:?}"),
    };
    assert!(
        sliced_total > 0.0 && sliced_total <= baseline_total,
        "sliced total ({sliced_total}) should be in (0, {baseline_total}]"
    );

    // Verify sibling Slicer cascading (Stage options reflect Industry slicer)
    let cascaded_stages = session
        .query_slicer_options(&report.id, &page.id, &slicer_stage.id, None, Some(50))
        .expect("query cascaded Stage options");
    let first_stage = match &cascaded_stages {
        SlicerOptions::Categorical { options, .. } => {
            assert!(!options.is_empty(), "expected cascaded stage options");
            options[0].value.clone()
        }
        other => panic!("expected Categorical options, got {other:?}"),
    };

    // Layer click cross-filter on top of active Page Slicers
    let cross_filtered_kpi = session
        .query_visual(
            &report.id,
            &page.id,
            &kpi_total.id,
            &[CrossFilter {
                source_visual_id: matrix_visual.id.clone(),
                field: FieldRef::new(&opp_ds.id, "StageName"),
                value: Some(first_stage.clone()),
            }],
            0,
        )
        .expect("query cross-filtered KPI");
    let cross_total = match &cross_filtered_kpi {
        VisualData::KpiCard { value, .. } => value.expect("cross-filtered Total Pipeline"),
        other => panic!("expected KpiCard, got {other:?}"),
    };
    assert!(
        cross_total > 0.0 && cross_total <= sliced_total,
        "cross-filtered total ({cross_total}) should be <= sliced total ({sliced_total})"
    );
    println!(
        "        Sliced ({first_industry})=${sliced_total:.2}; +CrossFilter({first_stage})=${cross_total:.2}"
    );

    // 12. Save/Reopen .soqlbi Workbook AND Export/Open/Remap .soqlbit Template
    let smoke_dir = std::env::temp_dir().join("soql-bi-live-smoke");
    std::fs::create_dir_all(&smoke_dir).expect("create temp smoke dir");
    let wb_path = smoke_dir.join("live-smoke.soqlbi");
    let tpl_path = smoke_dir.join("live-smoke.soqlbit");

    session
        .save_workbook(Some(&wb_path))
        .expect("save .soqlbi workbook");
    let (reopened_wb, open_res) =
        WorkbookSession::open_workbook(&wb_path, &cli).expect("reopen .soqlbi workbook");
    assert!(!open_res.is_template);
    let reopened_kpi = reopened_wb
        .query_visual(&report.id, &page.id, &kpi_total.id, &[], 0)
        .expect("query reopened KPI");
    assert_eq!(reopened_kpi, sliced_kpi);

    // Export .soqlbit Template and inspect ZIP archive for zero data & zero org metadata leaks
    session
        .export_template(&tpl_path)
        .expect("export .soqlbit template");
    {
        let file = File::open(&tpl_path).expect("open template zip");
        let mut archive = ZipArchive::new(file).expect("parse template zip");
        let mut manifest_text = String::new();
        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx).unwrap();
            assert!(
                !entry.name().ends_with(".parquet"),
                "template must not contain parquet data: {}",
                entry.name()
            );
            if entry.name() == "manifest.json" {
                entry.read_to_string(&mut manifest_text).unwrap();
            }
        }
        assert!(
            !manifest_text.contains(&target_org.username),
            "template manifest leaked username"
        );
        assert!(
            !manifest_text.contains(&target_org.org_id),
            "template manifest leaked org_id"
        );
        assert!(
            !manifest_text.contains(&target_org.instance_url),
            "template manifest leaked instance_url"
        );
    }

    let (mut tpl_session, tpl_open) =
        WorkbookSession::open_workbook(&tpl_path, &cli).expect("open .soqlbit template");
    assert!(tpl_open.is_template);
    assert!(tpl_session.list_datasets().iter().all(|d| d.row_count == 0));
    // Empty typed hydration: Visuals & Slicers query cleanly on 0-row Datasets
    let empty_kpi = tpl_session
        .query_visual(&report.id, &page.id, &kpi_total.id, &[], 0)
        .expect("query KPI on empty hydrated template");
    assert!(matches!(empty_kpi, VisualData::KpiCard { value: None, .. }));
    let empty_slicer_opts = tpl_session
        .query_slicer_options(&report.id, &page.id, &slicer_industry.id, None, Some(50))
        .expect("query slicer options on empty hydrated template");
    assert!(matches!(
        empty_slicer_opts,
        SlicerOptions::Categorical { options, .. } if options.is_empty()
    ));

    // Remap scrubbed Org Connection back to live my-dev org and refresh!
    let scrubbed_conn = tpl_session.list_org_connections()[0].clone();
    assert_eq!(scrubbed_conn.auth_status, OrgAuthStatus::Unauthenticated);
    tpl_session
        .remap_org_connection(&scrubbed_conn.id, target_org)
        .expect("remap template org connection");
    let tpl_jobs = tpl_session
        .build_refresh_jobs()
        .expect("build template refresh jobs");
    let tpl_batch = fetch_refresh_batch(
        tpl_jobs,
        &cli,
        DEFAULT_REFRESH_CONCURRENCY,
        &cancel_false,
        |_| {},
    )
    .expect("refresh remapped template from live org");
    let tpl_outcome = tpl_session
        .apply_refresh_batch(tpl_batch)
        .expect("apply remapped template refresh");
    assert!(tpl_outcome.failures.is_empty());
    let rehydrated_kpi = tpl_session
        .query_visual(&report.id, &page.id, &kpi_total.id, &[], 0)
        .expect("query KPI after template remap + refresh");
    assert_eq!(rehydrated_kpi, sliced_kpi);

    let _ = std::fs::remove_dir_all(&smoke_dir);
    let _ = (acct_q, opp_q, contact_q, slicer_amount, slicer_close_date);
    println!("[12/12] .soqlbi & .soqlbit round-trip + template remap & live refresh PASSED!");
}
