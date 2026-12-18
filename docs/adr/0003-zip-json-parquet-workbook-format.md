# ZIP container of JSON definitions and Parquet caches for Workbooks

Workbooks must be portable single files that survive app upgrades and can be shared safely without leaking sensitive Salesforce records. We store each `.soqlbi` Workbook as a **ZIP archive** containing human-readable JSON definitions (`workbook.json`) and optional Parquet files (`data/<dataset>.parquet`), which are hydrated into a session DuckDB instance when opened.

## Considered Options

- **Single `.duckdb` database file**: simpler load path, rejected because DuckDB's binary storage format can break across major engine upgrades and makes stripping cached Salesforce data for sharing awkward.
- **Loose project folder**: git-friendly, rejected because desktop users expect a single portable file to save, email, or double-click.

## Consequences

- Exporting a **Template** (a Workbook without Salesforce data) simply omits the `data/*.parquet` entries from the archive.
- Opening and saving a Workbook incurs a fast Parquet-to-DuckDB hydration/export step rather than opening a database file in place.
