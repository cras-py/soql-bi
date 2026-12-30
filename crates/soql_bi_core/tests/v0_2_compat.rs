use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use duckdb::Connection;
use soql_bi_core::{
    CliRunner, CoreError, FiscalCalendar, VisualData, WorkbookManifest, WorkbookSession,
    WORKBOOK_FORMAT_VERSION,
};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

/// Frozen v0.2.0 WorkbookManifest JSON fixture containing zero Milestone 4 additive fields
/// (no Fiscal Calendar, no Calculated Columns, no ER modelLayout, no TopN Visual Filters,
/// no Page Drill-Through fields).
const FROZEN_V0_2_WORKBOOK_MANIFEST: &str = r#"{
  "formatVersion": 1,
  "orgConnections": [
    {
      "id": "org-prod",
      "name": "Production",
      "orgId": "00D000000000123",
      "instanceUrl": "https://acme.my.salesforce.com",
      "username": "analyst@acme.example",
      "apiVersion": "64.0",
      "isSandbox": false
    }
  ],
  "queries": [
    {
      "id": "ds-accounts",
      "name": "Accounts",
      "orgConnectionId": "org-prod",
      "soql": "SELECT Id, Name, Industry FROM Account",
      "maxRows": 150000
    },
    {
      "id": "ds-opps",
      "name": "Opportunities",
      "orgConnectionId": "org-prod",
      "soql": "SELECT Id, AccountId, StageName, CloseDate, Amount FROM Opportunity",
      "maxRows": 150000
    }
  ],
  "derivedTables": [
    {
      "id": "dt-won",
      "name": "WonOpportunities",
      "sql": "SELECT Id, AccountId, CloseDate, Amount FROM Opportunities WHERE StageName = 'Closed Won'"
    }
  ],
  "measures": [
    {
      "id": "m-total-amt",
      "name": "Total Amount",
      "datasetId": "ds-opps",
      "expression": "SUM(Amount)",
      "numberFormat": "currency",
      "decimals": 2
    }
  ],
  "datasets": [
    {
      "summary": {
        "id": "ds-accounts",
        "name": "Accounts",
        "orgConnectionId": "org-prod",
        "soql": "SELECT Id, Name, Industry FROM Account",
        "maxRows": 150000,
        "rowCount": 2,
        "columns": [
          { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" },
          { "name": "Name", "duckdbType": "VARCHAR", "salesforceType": "string" },
          { "name": "Industry", "duckdbType": "VARCHAR", "salesforceType": "picklist" }
        ]
      },
      "parquetPath": "data/ds-accounts.parquet"
    },
    {
      "summary": {
        "id": "ds-opps",
        "name": "Opportunities",
        "orgConnectionId": "org-prod",
        "soql": "SELECT Id, AccountId, StageName, CloseDate, Amount FROM Opportunity",
        "maxRows": 150000,
        "rowCount": 4,
        "columns": [
          { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" },
          { "name": "AccountId", "duckdbType": "VARCHAR", "salesforceType": "reference" },
          { "name": "StageName", "duckdbType": "VARCHAR", "salesforceType": "picklist" },
          { "name": "CloseDate", "duckdbType": "DATE", "salesforceType": "date" },
          { "name": "Amount", "duckdbType": "DECIMAL(18,2)", "salesforceType": "currency" }
        ]
      },
      "parquetPath": "data/ds-opps.parquet"
    },
    {
      "summary": {
        "id": "dt-won",
        "name": "WonOpportunities",
        "orgConnectionId": "",
        "soql": "",
        "maxRows": 0,
        "rowCount": 2,
        "columns": [
          { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": null },
          { "name": "AccountId", "duckdbType": "VARCHAR", "salesforceType": null },
          { "name": "CloseDate", "duckdbType": "DATE", "salesforceType": null },
          { "name": "Amount", "duckdbType": "DECIMAL(18,2)", "salesforceType": null }
        ],
        "isDerived": true
      },
      "parquetPath": "data/dt-won.parquet"
    }
  ],
  "relationships": [
    {
      "id": "rel-acc-opp",
      "fromDatasetId": "ds-accounts",
      "fromColumn": "Id",
      "toDatasetId": "ds-opps",
      "toColumn": "AccountId",
      "filterDirection": "single"
    }
  ],
  "reports": [
    {
      "id": "rep-exec",
      "name": "Executive Pipeline",
      "pages": [
        {
          "id": "page-overview",
          "name": "Overview",
          "slicers": [
            {
              "id": "sl-industry",
              "title": "Industry",
              "field": { "datasetId": "ds-accounts", "column": "Industry" },
              "mode": "categorical",
              "selection": {
                "kind": "categorical",
                "values": ["Technology"],
                "includeNull": false
              }
            },
            {
              "id": "sl-amount",
              "title": "Deal Size",
              "field": { "datasetId": "ds-opps", "column": "Amount" },
              "mode": "numericRange",
              "selection": {
                "kind": "numericRange",
                "min": 100.0
              }
            },
            {
              "id": "sl-close",
              "title": "Close Date",
              "field": { "datasetId": "ds-opps", "column": "CloseDate" },
              "mode": "dateRange",
              "selection": {
                "kind": "dateRange",
                "start": "2026-01-01",
                "end": "2026-12-31"
              }
            }
          ],
          "visuals": [
            {
              "id": "vis-qtr-col",
              "title": "Pipeline by Quarter",
              "layout": { "colSpan": 6, "rowSpan": 1 },
              "config": {
                "kind": "clusteredColumn",
                "dimension": {
                  "datasetId": "ds-opps",
                  "column": "CloseDate",
                  "dateGranularity": "quarter"
                },
                "values": [
                  { "measureId": "m-total-amt" }
                ],
                "sortBy": "category",
                "sortDirection": "asc",
                "limit": 25
              },
              "filters": [
                {
                  "id": "vf-stage-excl",
                  "field": { "datasetId": "ds-opps", "column": "StageName" },
                  "condition": {
                    "kind": "categorical",
                    "values": ["Closed Lost"],
                    "includeNull": false,
                    "exclude": true
                  }
                }
              ]
            },
            {
              "id": "vis-won-table",
              "title": "Won Deals",
              "layout": { "colSpan": 6, "rowSpan": 1 },
              "config": {
                "kind": "table",
                "columns": [
                  { "datasetId": "dt-won", "column": "Id" },
                  { "datasetId": "dt-won", "column": "CloseDate" },
                  { "datasetId": "dt-won", "column": "Amount" }
                ],
                "sortBy": { "datasetId": "dt-won", "column": "CloseDate" },
                "sortDirection": "asc",
                "pageSize": 50,
                "showTotals": true
              },
              "filters": [
                {
                  "id": "vf-date-range",
                  "field": { "datasetId": "dt-won", "column": "CloseDate" },
                  "condition": {
                    "kind": "dateRange",
                    "start": "2026-01-01",
                    "end": "2026-06-30"
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  ]
}"#;

/// Frozen v0.2.0 Template (`.soqlbit`) manifest JSON fixture with scrubbed Org Connection and
/// no Parquet caches.
const FROZEN_V0_2_TEMPLATE_MANIFEST: &str = r#"{
  "formatVersion": 1,
  "isTemplate": true,
  "orgConnections": [
    {
      "id": "org-prod",
      "name": "Production",
      "orgId": "",
      "instanceUrl": "",
      "username": "",
      "apiVersion": "64.0",
      "isSandbox": false
    }
  ],
  "queries": [
    {
      "id": "ds-accounts",
      "name": "Accounts",
      "orgConnectionId": "org-prod",
      "soql": "SELECT Id, Name, Industry FROM Account",
      "maxRows": 150000
    }
  ],
  "datasets": [
    {
      "summary": {
        "id": "ds-accounts",
        "name": "Accounts",
        "orgConnectionId": "org-prod",
        "soql": "SELECT Id, Name, Industry FROM Account",
        "maxRows": 150000,
        "rowCount": 0,
        "columns": [
          { "name": "Id", "duckdbType": "VARCHAR", "salesforceType": "id" },
          { "name": "Name", "duckdbType": "VARCHAR", "salesforceType": "string" },
          { "name": "Industry", "duckdbType": "VARCHAR", "salesforceType": "picklist" }
        ]
      },
      "parquetPath": null
    }
  ],
  "relationships": [],
  "reports": [
    {
      "id": "rep-template",
      "name": "Template Report",
      "pages": [
        {
          "id": "page-1",
          "name": "Summary",
          "visuals": []
        }
      ]
    }
  ]
}"#;

struct EmptySfCli;
impl CliRunner for EmptySfCli {
    fn run_sf(&self, _args: &[&str]) -> Result<String, CoreError> {
        Ok(r#"{"status":0,"result":{"nonScratchOrgs":[],"scratchOrgs":[]}}"#.to_string())
    }
}

struct PanicOnSfCli;
impl CliRunner for PanicOnSfCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        panic!("opening a Template must not invoke sf CLI, called with {args:?}");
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

fn export_parquet(conn: &Connection, table_name: &str, sql_table_def: &str, dest: &Path) {
    conn.execute_batch(sql_table_def)
        .expect("populate fixture table");
    let escaped = dest
        .to_string_lossy()
        .replace('\\', "/")
        .replace('\'', "''");
    conn.execute_batch(&format!(
        "COPY {table_name} TO '{escaped}' (FORMAT PARQUET); DROP TABLE {table_name};"
    ))
    .expect("export fixture parquet");
}

fn write_archive(archive_path: &Path, manifest_json: &str, parquet_entries: &[(&str, &Path)]) {
    let file = File::create(archive_path).expect("create workbook zip archive");
    let mut zip = ZipWriter::new(file);
    zip.start_file("workbook.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(manifest_json.as_bytes()).unwrap();

    for (entry_name, src_path) in parquet_entries {
        zip.start_file(*entry_name, SimpleFileOptions::default())
            .unwrap();
        zip.write_all(&fs::read(src_path).unwrap()).unwrap();
    }

    zip.finish().unwrap();
}

fn assert_quarter_chart(session: &WorkbookSession, expect_filter_count: bool) {
    match session
        .query_visual("rep-exec", "page-overview", "vis-qtr-col", &[], 0)
        .expect("query v0.2.0 clustered column visual")
    {
        VisualData::SeriesChart {
            categories,
            series,
            applied_filter_count,
            ..
        } => {
            assert_eq!(categories, vec!["2026-Q1", "2026-Q2"]);
            assert_eq!(series.len(), 1);
            assert_eq!(series[0].values, vec![Some(500.0), Some(300.0)]);
            if expect_filter_count {
                assert!(applied_filter_count >= 4);
            }
        }
        other => panic!("expected SeriesChart, got {other:?}"),
    }
}

#[test]
fn v0_2_workbook_manifest_and_parquet_open_and_round_trip() {
    // 1. Frozen v0.2.0 manifest JSON must deserialize directly without any M4 fields.
    let parsed: WorkbookManifest =
        serde_json::from_str(FROZEN_V0_2_WORKBOOK_MANIFEST).expect("v0.2.0 manifest deserializes");
    assert_eq!(parsed.format_version, WORKBOOK_FORMAT_VERSION);
    assert!(!parsed.is_template);
    assert_eq!(parsed.queries.len(), 2);
    assert_eq!(parsed.derived_tables.len(), 1);
    assert_eq!(parsed.measures.len(), 1);
    assert_eq!(parsed.relationships.len(), 1);
    assert_eq!(parsed.reports.len(), 1);
    assert!(parsed.model_layout.is_empty());
    assert!(parsed.reports[0].pages[0].drill_through_fields.is_empty());
    assert!(parsed.reports[0].pages[0].drill_through_keep_filters);
    let reserialized_v02 = serde_json::to_string(&parsed).expect("re-serialize v0.2.0 manifest");
    assert!(
        !reserialized_v02.contains("\"drillThroughFields\""),
        "empty drillThroughFields should be omitted from serialized manifest"
    );
    assert!(
        !reserialized_v02.contains("\"drillThroughKeepFilters\""),
        "default drillThroughKeepFilters=true should be omitted from serialized manifest"
    );

    // 2. Build a realistic v0.2.0 .soqlbi archive containing the frozen JSON + Parquet caches.
    let tmp = TempDirGuard::new("soql-bi-v02-compat");
    let accounts_pq = tmp.join("ds-accounts.parquet");
    let opps_pq = tmp.join("ds-opps.parquet");
    let won_pq = tmp.join("dt-won.parquet");
    let conn = Connection::open_in_memory().expect("in-memory duckdb");

    export_parquet(
        &conn,
        "accounts_fixture",
        r#"
        CREATE TABLE accounts_fixture (Id VARCHAR, Name VARCHAR, Industry VARCHAR);
        INSERT INTO accounts_fixture VALUES
            ('001A', 'Acme Corp', 'Technology'),
            ('001B', 'Global Health', 'Healthcare');
        "#,
        &accounts_pq,
    );
    export_parquet(
        &conn,
        "opps_fixture",
        r#"
        CREATE TABLE opps_fixture (
            Id VARCHAR,
            AccountId VARCHAR,
            StageName VARCHAR,
            CloseDate DATE,
            Amount DECIMAL(18,2)
        );
        INSERT INTO opps_fixture VALUES
            ('0061', '001A', 'Closed Won', DATE '2026-02-15', 500.00),
            ('0062', '001A', 'Proposal', DATE '2026-05-10', 300.00),
            ('0063', '001A', 'Closed Lost', DATE '2026-02-20', 999.00),
            ('0064', '001B', 'Closed Won', DATE '2026-03-01', 700.00);
        "#,
        &opps_pq,
    );
    export_parquet(
        &conn,
        "won_fixture",
        r#"
        CREATE TABLE won_fixture (
            Id VARCHAR,
            AccountId VARCHAR,
            CloseDate DATE,
            Amount DECIMAL(18,2)
        );
        INSERT INTO won_fixture VALUES
            ('0061', '001A', DATE '2026-02-15', 500.00),
            ('0064', '001B', DATE '2026-03-01', 700.00);
        "#,
        &won_pq,
    );

    let v02_path = tmp.join("legacy-v0.2.0.soqlbi");
    write_archive(
        &v02_path,
        FROZEN_V0_2_WORKBOOK_MANIFEST,
        &[
            ("data/ds-accounts.parquet", &accounts_pq),
            ("data/ds-opps.parquet", &opps_pq),
            ("data/dt-won.parquet", &won_pq),
        ],
    );

    // 3. Open the v0.2.0 Workbook and verify zero drift warnings + accurate Visual queries.
    let (mut session, open_result) =
        WorkbookSession::open_workbook(&v02_path, &EmptySfCli).expect("open v0.2.0 workbook");
    assert!(!open_result.is_template);
    assert_eq!(open_result.unauthenticated_org_count, 1);
    assert_eq!(session.fiscal_calendar(), FiscalCalendar::default());

    let snap = session.data_model_snapshot();
    assert!(
        snap.warnings.is_empty(),
        "expected zero schema drift warnings opening v0.2.0 workbook, got {:?}",
        snap.warnings
    );
    assert_eq!(snap.datasets.len(), 3); // 2 raw Datasets + 1 Derived Table
    assert_eq!(snap.derived_tables.len(), 1);
    assert_eq!(snap.measures.len(), 1);
    assert_eq!(snap.relationships.len(), 1);
    assert!(snap.model_layout.is_empty());

    // Visual 1: ClusteredColumn with calendar Quarter bucketing, Measure, active Slicers
    // (Industry=Technology, Amount>=100, CloseDate in 2026), and Visual Filter excluding Closed Lost.
    assert_quarter_chart(&session, true);

    // Visual 2: Table over Derived Table WonOpportunities with DateRange Visual Filter.
    match session
        .query_visual("rep-exec", "page-overview", "vis-won-table", &[], 0)
        .expect("query v0.2.0 derived-table visual")
    {
        VisualData::Table {
            rows, total_rows, ..
        } => {
            assert_eq!(total_rows, 2);
            assert_eq!(rows.len(), 2);
        }
        other => panic!("expected Table, got {other:?}"),
    }

    // 4. Round-trip save and re-open, verifying identical results.
    let round_trip_path = tmp.join("round-trip.soqlbi");
    session
        .save_workbook(Some(&round_trip_path))
        .expect("save round-tripped v0.2.0 workbook");

    let (reopened, _) = WorkbookSession::open_workbook(&round_trip_path, &EmptySfCli)
        .expect("re-open round-tripped workbook");
    assert!(reopened.data_model_snapshot().warnings.is_empty());
    assert_quarter_chart(&reopened, false);
}

#[test]
fn v0_2_template_manifest_opens_cleanly_without_sf_cli() {
    let tmp = TempDirGuard::new("soql-bi-v02-template");
    let template_path = tmp.join("legacy-v0.2.0.soqlbit");
    write_archive(&template_path, FROZEN_V0_2_TEMPLATE_MANIFEST, &[]);

    let (session, open_result) = WorkbookSession::open_workbook(&template_path, &PanicOnSfCli)
        .expect("open v0.2.0 template without sf CLI");
    assert!(open_result.is_template);
    assert!(open_result.status.path.is_none());
    assert_eq!(open_result.unauthenticated_org_count, 1);

    let snap = session.data_model_snapshot();
    assert!(snap.warnings.is_empty());
    assert!(snap.model_layout.is_empty());
    assert_eq!(snap.datasets.len(), 1);
    assert_eq!(snap.datasets[0].row_count, 0);
    assert_eq!(snap.datasets[0].columns.len(), 3);
}

#[test]
fn v0_1_minimal_manifest_without_model_layout_deserializes_cleanly() {
    let v0_1_json = r#"{
      "formatVersion": 1,
      "orgConnections": [],
      "queries": [],
      "datasets": [],
      "relationships": [],
      "reports": [
        {
          "id": "rep-v01",
          "name": "Legacy v0.1 Report",
          "pages": [
            {
              "id": "page-v01",
              "name": "Page 1",
              "visuals": []
            }
          ]
        }
      ]
    }"#;
    let parsed: WorkbookManifest =
        serde_json::from_str(v0_1_json).expect("v0.1.0 manifest deserializes");
    assert_eq!(parsed.format_version, WORKBOOK_FORMAT_VERSION);
    assert!(parsed.model_layout.is_empty());
    assert_eq!(parsed.reports.len(), 1);
    assert_eq!(parsed.reports[0].pages.len(), 1);
    assert!(parsed.reports[0].pages[0].slicers.is_empty());
    assert!(parsed.reports[0].pages[0].drill_through_fields.is_empty());
    assert!(parsed.reports[0].pages[0].drill_through_keep_filters);

    let serialized = serde_json::to_string(&parsed).expect("re-serialize v0.1.0 manifest");
    assert!(
        !serialized.contains("\"modelLayout\""),
        "empty model_layout should be omitted from serialized manifest"
    );
    assert!(
        !serialized.contains("\"drillThroughFields\""),
        "empty drillThroughFields should be omitted from serialized manifest"
    );
    assert!(
        !serialized.contains("\"drillThroughKeepFilters\""),
        "default drillThroughKeepFilters should be omitted from serialized manifest"
    );
}
