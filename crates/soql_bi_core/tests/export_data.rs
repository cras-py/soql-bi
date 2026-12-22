use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;

use serde_json::{json, Value};
use soql_bi_core::export::visual_data_to_export_table;
use soql_bi_core::salesforce::DescribeField;
use soql_bi_core::soql::FlattenedDataset;
use soql_bi_core::{
    sanitize_xlsx_sheet_name, Aggregation, ChartSortBy, CoreError, CrossFilter, DateGranularity,
    DiscoveredSfOrg, FetchedQueryData, FieldRef, FilterDirection, GridLayout, NumberFormat,
    RelationshipInput, SaveQueryInput, SlicerInput, SlicerMode, SlicerSelection, SortDirection,
    ValueField, VisualConfig, VisualData, VisualFilter, VisualFilterCondition, VisualInput,
    VisualTableColumn, WorkbookSession,
};
use zip::ZipArchive;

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

fn read_zip_entry_text(path: &std::path::Path, entry_name: &str) -> String {
    let file = File::open(path).expect("open xlsx archive");
    let mut zip = ZipArchive::new(file).expect("read xlsx zip");
    let mut entry = zip
        .by_name(entry_name)
        .unwrap_or_else(|e| panic!("missing {entry_name} in xlsx: {e}"));
    let mut out = String::new();
    entry.read_to_string(&mut out).expect("read xml entry");
    out
}

fn seed_export_model() -> (WorkbookSession, String, String) {
    let mut session = WorkbookSession::open_in_memory().expect("open session");
    let org = session.import_org_connection(
        Some("Export Org".into()),
        DiscoveredSfOrg {
            alias: Some("export-org".into()),
            username: "export@example.com".into(),
            org_id: "00DEXP000000001".into(),
            instance_url: "https://export.example.salesforce.com".into(),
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
        .expect("Accounts query")
        .query;
    let opp_q = session
        .create_query(SaveQueryInput {
            org_connection_id: org.id.clone(),
            name: "Opportunities".into(),
            soql: "SELECT Id, AccountId, Name, StageName, Amount, Probability, CloseDate, IsWon FROM Opportunity".into(),
            max_rows: None,
        })
        .expect("Opps query")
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
                        ("Name".into(), json!("Acme, \"Inc.\"")),
                        ("Industry".into(), json!("Tech")),
                    ]),
                    HashMap::from([
                        ("Id".into(), json!("A2")),
                        ("Name".into(), json!("Globex")),
                        ("Industry".into(), json!("Finance")),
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
        HashMap::from([
            ("Id".into(), json!("O1")),
            ("AccountId".into(), json!("A1")),
            ("Name".into(), json!("Deal 1")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(100.0)),
            ("Probability".into(), json!(100.0)),
            ("CloseDate".into(), json!("2025-01-15")),
            ("IsWon".into(), json!(true)),
        ]),
        HashMap::from([
            ("Id".into(), json!("O2")),
            ("AccountId".into(), json!("A1")),
            ("Name".into(), json!("Deal 2")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(250.5)),
            ("Probability".into(), json!(100.0)),
            ("CloseDate".into(), json!("2025-02-20")),
            ("IsWon".into(), json!(true)),
        ]),
        HashMap::from([
            ("Id".into(), json!("O3")),
            ("AccountId".into(), json!("A1")),
            ("Name".into(), json!("Deal 3")),
            ("StageName".into(), json!("Proposal")),
            ("Amount".into(), json!(400.0)),
            ("Probability".into(), json!(60.0)),
            ("CloseDate".into(), json!("2025-04-10")),
            ("IsWon".into(), json!(false)),
        ]),
        HashMap::from([
            ("Id".into(), json!("O4")),
            ("AccountId".into(), json!("A1")),
            ("Name".into(), json!("Deal 4")),
            ("StageName".into(), json!("Closed Lost")),
            ("Amount".into(), json!(999.0)),
            ("Probability".into(), json!(0.0)),
            ("CloseDate".into(), json!("2025-05-01")),
            ("IsWon".into(), json!(false)),
        ]),
        HashMap::from([
            ("Id".into(), json!("O5")),
            ("AccountId".into(), json!("A2")),
            ("Name".into(), json!("Deal 5")),
            ("StageName".into(), json!("Closed Won")),
            ("Amount".into(), json!(500.0)),
            ("Probability".into(), json!(100.0)),
            ("CloseDate".into(), json!("2025-01-25")),
            ("IsWon".into(), json!(true)),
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
                    "Name".into(),
                    "StageName".into(),
                    "Amount".into(),
                    "Probability".into(),
                    "CloseDate".into(),
                    "IsWon".into(),
                ],
                rows: opp_rows,
            },
            describes: HashMap::from([
                describe("Id", "id"),
                describe("AccountId", "reference"),
                describe("Name", "string"),
                describe("StageName", "picklist"),
                describe("Amount", "currency"),
                describe("Probability", "percent"),
                describe("CloseDate", "date"),
                describe("IsWon", "boolean"),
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
        .expect("relationship");

    (session, acct_ds.id, opp_ds.id)
}

#[test]
fn sanitizes_and_deduplicates_excel_sheet_names() {
    let mut used = HashSet::new();
    let s1 = sanitize_xlsx_sheet_name("Revenue: Q1/Q2 [2025]*?", &mut used);
    assert!(!s1.contains([':', '\\', '/', '?', '*', '[', ']']));
    assert!(s1.chars().count() <= 31);

    let s2 = sanitize_xlsx_sheet_name("Revenue: Q1/Q2 [2025]*?", &mut used);
    assert_ne!(s1.to_ascii_lowercase(), s2.to_ascii_lowercase());
    assert!(s2.ends_with("(2)"));
    assert!(s2.chars().count() <= 31);

    let long = sanitize_xlsx_sheet_name(
        "A Very Long Visual Title That Definitely Exceeds Thirty One Characters",
        &mut used,
    );
    assert!(long.chars().count() <= 31);
    let long_dup = sanitize_xlsx_sheet_name(
        "A Very Long Visual Title That Definitely Exceeds Thirty One Characters",
        &mut used,
    );
    assert!(long_dup.chars().count() <= 31);
    assert_ne!(long, long_dup);

    let empty = sanitize_xlsx_sheet_name("   '''  ", &mut used);
    assert_eq!(empty, "Visual");

    // UTF-16 length cap (non-BMP emoji counts as 2 UTF-16 code units in Excel)
    let emoji_title = "📊".repeat(20);
    let emoji_sheet = sanitize_xlsx_sheet_name(&emoji_title, &mut used);
    assert!(emoji_sheet.encode_utf16().count() <= 31);

    // Unicode case-insensitive deduplication
    let uni_1 = sanitize_xlsx_sheet_name("Übersicht", &mut used);
    let uni_2 = sanitize_xlsx_sheet_name("übersicht", &mut used);
    assert_ne!(uni_1.to_lowercase(), uni_2.to_lowercase());
    assert!(uni_2.ends_with("(2)"));

    // NUL stripping and reserved "History" name avoidance
    let with_nul = sanitize_xlsx_sheet_name("Sales\0Summary", &mut used);
    assert!(!with_nul.contains('\0'));
    let history = sanitize_xlsx_sheet_name("History", &mut used);
    assert!(!history.eq_ignore_ascii_case("history"));
}

#[test]
fn export_table_flags_truncation_and_skips_orphan_matrix_totals() {
    let table = visual_data_to_export_table(
        "Capped Table",
        VisualData::Table {
            columns: vec![VisualTableColumn {
                dataset_id: "ds-1".into(),
                dataset_name: "Opps".into(),
                column: "Name".into(),
                label: "Name".into(),
                duckdb_type: "VARCHAR".into(),
                salesforce_type: Some("string".into()),
            }],
            rows: vec![vec![json!("Deal 1")]],
            total_rows: 150_005,
            offset: 0,
            limit: 150_000,
            totals: None,
            applied_filter_count: 0,
        },
    )
    .expect("table export");
    assert!(table.truncated);
    assert_eq!(table.rows.len(), 1);

    // Matrix with 0 matching rows should not emit a lone "Total" row
    let empty_matrix = visual_data_to_export_table(
        "Empty Matrix",
        VisualData::Matrix {
            row_labels: vec!["Stage".into()],
            column_labels: vec![],
            value_specs: vec![],
            column_keys: vec![],
            rows: vec![],
            column_totals: vec![],
            grand_totals: vec![],
            show_row_totals: true,
            show_column_totals: true,
            total_row_groups: 0,
            total_column_groups: 0,
            applied_filter_count: 1,
        },
    )
    .expect("matrix export");
    assert!(empty_matrix.rows.is_empty());
}

#[test]
fn exports_table_charts_kpi_scatter_matrix_and_multi_sheet_page_honoring_all_filters() {
    let (mut session, acct_id, opp_id) = seed_export_model();
    let report = session
        .create_report("Export Report".into())
        .expect("create report");
    let page_id = report.pages[0].id.clone();

    // Active Page Slicer: Industry = Tech (A1 -> O1, O2, O3, O4)
    session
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

    // 1. Table Visual with page_size = 1 (export must ignore UI pagination!) and Visual Filter excluding Closed Lost
    let table_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Pipeline: Detail/Table".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![
                        FieldRef::new(&opp_id, "Id"),
                        FieldRef::new(&acct_id, "Name"),
                        FieldRef::new(&opp_id, "Amount"),
                        FieldRef::new(&opp_id, "IsWon"),
                    ],
                    sort_by: Some(FieldRef::new(&opp_id, "Id")),
                    sort_direction: SortDirection::Asc,
                    page_size: 1,
                    show_totals: true,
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
        .expect("table visual");

    // 2. Date-bucketed SeriesChart Visual
    let chart_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Pipeline by Quarter".into(),
                layout: GridLayout::default(),
                config: VisualConfig::ClusteredColumn {
                    dimension: Some(
                        FieldRef::new(&opp_id, "CloseDate")
                            .with_granularity(DateGranularity::Quarter),
                    ),
                    legend: Some(FieldRef::new(&opp_id, "StageName")),
                    values: vec![ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )],
                    sort_by: ChartSortBy::Category,
                    sort_direction: SortDirection::Asc,
                    limit: 25,
                },
                filters: None,
            },
        )
        .expect("chart visual");

    // 3. KPI Card
    let kpi_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Pipeline KPI".into(),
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
        .expect("kpi visual");

    // 4. Scatter Visual
    let scatter_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Amount vs Prob".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Scatter {
                    detail: Some(FieldRef::new(&opp_id, "Name")),
                    legend: Some(FieldRef::new(&opp_id, "StageName")),
                    x_field: Some(ValueField::new(
                        FieldRef::new(&opp_id, "Probability"),
                        Aggregation::Avg,
                    )),
                    y_field: Some(ValueField::new(
                        FieldRef::new(&opp_id, "Amount"),
                        Aggregation::Sum,
                    )),
                    size_field: None,
                    limit: 50,
                },
                filters: None,
            },
        )
        .expect("scatter visual");

    // 5. Matrix Visual with row & column totals
    let matrix_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Stage x Quarter Matrix".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Matrix {
                    rows: vec![FieldRef::new(&opp_id, "StageName")],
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
                filters: None,
            },
        )
        .expect("matrix visual");

    // 6. BarChart Visual (legacy BarChart variant)
    let bar_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Stage Bar Chart".into(),
                layout: GridLayout::default(),
                config: VisualConfig::BarChart {
                    dimension: Some(FieldRef::new(&opp_id, "StageName")),
                    value_field: Some(FieldRef::new(&opp_id, "Amount")),
                    measure_id: None,
                    aggregation: Aggregation::Sum,
                    sort_direction: SortDirection::Desc,
                    limit: 25,
                },
                filters: None,
            },
        )
        .expect("bar chart visual");

    // 7. Incomplete Visual (should fail single-Visual export, skipped in Page export!)
    let incomplete_vis = session
        .save_visual(
            &report.id,
            &page_id,
            VisualInput {
                id: None,
                title: "Empty Table".into(),
                layout: GridLayout::default(),
                config: VisualConfig::Table {
                    columns: vec![],
                    sort_by: None,
                    sort_direction: SortDirection::Desc,
                    page_size: 50,
                    show_totals: false,
                },
                filters: None,
            },
        )
        .expect("incomplete visual");

    let pid = std::process::id();

    // Test 1: Table CSV export (unpaginated 3 rows O1/O2/O3 + Total row = 4 rows; RFC 4180 quoting on `Acme, "Inc."`)
    let csv_path = std::env::temp_dir().join(format!("soql-bi-table-{pid}.csv"));
    let csv_res = session
        .export_visual_csv(&report.id, &page_id, &table_vis.id, &[], &csv_path)
        .expect("export table csv");
    assert_eq!(csv_res.rows_exported, 4); // O1, O2, O3 + Total
    assert_eq!(csv_res.sheet_count, 1);
    assert!(!csv_res.truncated);
    let csv_text = fs::read_to_string(&csv_path).expect("read csv");
    let lines: Vec<&str> = csv_text.lines().collect();
    assert_eq!(lines.len(), 5); // header + 3 rows + Total
    assert_eq!(
        lines[0],
        "Opportunities.Id,Accounts.Name,Opportunities.Amount,Opportunities.IsWon"
    );
    assert!(
        lines[1].contains("\"Acme, \"\"Inc.\"\"\""),
        "RFC 4180 escaping missing in CSV line: {}",
        lines[1]
    );
    assert!(lines[4].starts_with("Total,,750.5,"));
    let _ = fs::remove_file(&csv_path);

    // Test 2: Table CSV with active CrossFilter (CloseDate = 2025-Q1 -> only O1 & O2)
    let q1_cf = CrossFilter {
        source_visual_id: chart_vis.id.clone(),
        field: FieldRef::new(&opp_id, "CloseDate").with_granularity(DateGranularity::Quarter),
        value: Some("2025-Q1".into()),
    };
    let csv_cf_path = std::env::temp_dir().join(format!("soql-bi-table-cf-{pid}.csv"));
    let csv_cf_res = session
        .export_visual_csv(
            &report.id,
            &page_id,
            &table_vis.id,
            std::slice::from_ref(&q1_cf),
            &csv_cf_path,
        )
        .expect("export cross-filtered csv");
    assert_eq!(csv_cf_res.rows_exported, 3); // O1, O2 + Total
    let csv_cf_text = fs::read_to_string(&csv_cf_path).expect("read cf csv");
    assert!(csv_cf_text.contains("350.5"));
    assert!(!csv_cf_text.contains("O3"));
    let _ = fs::remove_file(&csv_cf_path);

    // Test 3: Matrix CSV export includes row totals, column totals, and grand total
    let matrix_csv_path = std::env::temp_dir().join(format!("soql-bi-matrix-{pid}.csv"));
    let matrix_res = session
        .export_visual_csv(&report.id, &page_id, &matrix_vis.id, &[], &matrix_csv_path)
        .expect("export matrix csv");
    assert_eq!(matrix_res.rows_exported, 4); // Closed Lost, Proposal, Closed Won + Total
    let matrix_csv = fs::read_to_string(&matrix_csv_path).expect("read matrix csv");
    assert!(matrix_csv.contains("StageName,2025-Q1,2025-Q2,Total"));
    assert!(matrix_csv.contains("Total,350.5,1399,1749.5"));
    let _ = fs::remove_file(&matrix_csv_path);

    // Test 4: Single Visual .xlsx export (KPI Card) produces valid typed XLSX archive
    let kpi_xlsx_path = std::env::temp_dir().join(format!("soql-bi-kpi-{pid}.xlsx"));
    let kpi_res = session
        .export_visual_xlsx(&report.id, &page_id, &kpi_vis.id, &[], &kpi_xlsx_path)
        .expect("export kpi xlsx");
    assert_eq!(kpi_res.rows_exported, 1);
    assert_eq!(kpi_res.sheet_count, 1);
    let sheet1_xml = read_zip_entry_text(&kpi_xlsx_path, "xl/worksheets/sheet1.xml");
    assert!(
        sheet1_xml.contains("<v>1749.5</v>"),
        "expected numeric value 1749.5 in sheet1.xml: {sheet1_xml}"
    );
    let shared_strings = read_zip_entry_text(&kpi_xlsx_path, "xl/sharedStrings.xml");
    assert!(shared_strings.contains("Measure / Field"));
    let _ = fs::remove_file(&kpi_xlsx_path);

    // Test 4b: BarChart & SeriesChart (quarter-bucketed) CSV export
    let bar_csv_path = std::env::temp_dir().join(format!("soql-bi-bar-{pid}.csv"));
    let bar_res = session
        .export_visual_csv(&report.id, &page_id, &bar_vis.id, &[], &bar_csv_path)
        .expect("export bar csv");
    assert_eq!(bar_res.rows_exported, 3);
    let bar_csv = fs::read_to_string(&bar_csv_path).expect("read bar csv");
    assert!(bar_csv.contains("StageName,SUM(Amount)"));
    assert!(bar_csv.contains("Closed Lost,999"));
    let _ = fs::remove_file(&bar_csv_path);

    let series_csv_path = std::env::temp_dir().join(format!("soql-bi-series-{pid}.csv"));
    let series_res = session
        .export_visual_csv(&report.id, &page_id, &chart_vis.id, &[], &series_csv_path)
        .expect("export series csv");
    assert_eq!(series_res.rows_exported, 2); // 2025-Q1 and 2025-Q2
    let series_csv = fs::read_to_string(&series_csv_path).expect("read series csv");
    assert!(
        series_csv.contains("CloseDate (Quarter)")
            && series_csv.contains("Closed Won")
            && series_csv.contains("2025-Q1,")
            && series_csv.contains("350.5")
            && series_csv.contains("2025-Q2,")
            && series_csv.contains("999")
            && series_csv.contains("400"),
        "unexpected SeriesChart CSV:\n{series_csv}"
    );
    let _ = fs::remove_file(&series_csv_path);

    // Test 5: Incomplete Visual single export returns clear error
    let err = session.export_visual_csv(&report.id, &page_id, &incomplete_vis.id, &[], &csv_path);
    assert!(matches!(err, Err(CoreError::InvalidVisual(_))));

    // Test 6: Export Page Data (.xlsx) writes one sanitized worksheet per configured Visual (6 sheets, skipping incomplete)
    let page_xlsx_path = std::env::temp_dir().join(format!("soql-bi-page-{pid}.xlsx"));
    let page_res = session
        .export_page_xlsx(&report.id, &page_id, &[], &page_xlsx_path)
        .expect("export page xlsx");
    assert_eq!(page_res.sheet_count, 6);
    assert!(!page_res.truncated);
    let workbook_xml = read_zip_entry_text(&page_xlsx_path, "xl/workbook.xml");
    assert!(workbook_xml.contains("Pipeline  Detail Table"));
    assert!(workbook_xml.contains("Pipeline by Quarter"));
    assert!(workbook_xml.contains("Pipeline KPI"));
    assert!(workbook_xml.contains("Amount vs Prob"));
    assert!(workbook_xml.contains("Stage x Quarter Matrix"));
    assert!(workbook_xml.contains("Stage Bar Chart"));
    assert!(!workbook_xml.contains("Empty Table"));

    // Verify Table worksheet has typed numbers, typed booleans (t="b"), bold header styling, and auto-fitted <cols>
    let table_xml = read_zip_entry_text(&page_xlsx_path, "xl/worksheets/sheet1.xml");
    assert!(table_xml.contains("<cols>"), "expected auto-fitted <cols>");
    assert!(
        table_xml.contains("t=\"b\""),
        "expected typed boolean cell in Table worksheet: {table_xml}"
    );
    assert!(
        table_xml.contains("<v>250.5</v>"),
        "expected typed numeric DECIMAL cell in Table worksheet: {table_xml}"
    );
    let styles_xml = read_zip_entry_text(&page_xlsx_path, "xl/styles.xml");
    assert!(
        styles_xml.contains("<b/>"),
        "expected bold header font in styles.xml"
    );

    // Verify scatter sheet exists and has numeric points
    let scatter_xml = read_zip_entry_text(&page_xlsx_path, "xl/worksheets/sheet4.xml");
    assert!(scatter_xml.contains("<v>400</v>"));
    let _ = fs::remove_file(&page_xlsx_path);
    let _ = scatter_vis;

    // Test 7: Empty Page (no configured Visuals) returns CoreError::Export
    let empty_page = session
        .create_page(&report.id, "Empty Page".into())
        .expect("empty page");
    let empty_err = session.export_page_xlsx(&report.id, &empty_page.id, &[], &page_xlsx_path);
    assert!(matches!(empty_err, Err(CoreError::Export(_))));
}
