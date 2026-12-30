<p align="center">
  <img src="docs/images/logo.svg" alt="soql-bi logo" width="96" height="96" />
</p>

<h1 align="center">soql-bi</h1>

<p align="center"><strong>Lightweight cross-platform desktop business intelligence for Salesforce SOQL.</strong></p>

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8D8?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust + DuckDB](https://img.shields.io/badge/Engine-Rust%20%2B%20DuckDB-DEA584?logo=rust&logoColor=white)](https://duckdb.org/)
[![React 19 + TypeScript](https://img.shields.io/badge/UI-React%2019%20%2B%20TypeScript-3178C6?logo=react&logoColor=white)](https://react.dev/)

`soql-bi` is a local-first desktop app (macOS, Windows, Linux) that connects to your already-authenticated Salesforce CLI (`sf`) orgs, runs read-only SOQL **Queries**, loads results into an embedded **DuckDB** analytical **Data Model**, and lets you author interactive multi-**Page** **Reports** and export CSV, Excel (`.xlsx`), PNG, and landscape PDF outputs—without shipping Salesforce data or credentials to any third-party cloud.

![soql-bi Report Studio](docs/images/report-studio.png)

---

## Key Capabilities

### 1. Schema-Aware SOQL Authoring & Embedded DuckDB Datasets

![Queries and SOQL Editor](docs/images/queries-editor.png)

- **Zero-credential Salesforce CLI discovery**: Imports authenticated **Org Connections** directly via the local `sf` CLI without storing OAuth tokens or passwords.
- **Read-only SOQL editor**: Powered by CodeMirror 6 with Salesforce object and field schema autocomplete (`Tab` to accept, `F5` to execute), automatic REST pagination, configurable row caps (default 150,000 rows), and mid-flight cancellation.
- **Typed local Datasets**: Flattens parent lookup paths (e.g., `Account.Name`) and materializes typed DuckDB tables via bulk `Appender` loading with non-destructive **Refresh All** concurrency.
- **DuckDB SQL Derived Tables**: Author local analytical **Derived Tables** over one or more **Datasets** (or chained **Derived Tables**) with automatic topological refresh ordering and DuckDB SQL autocomplete.

### 2. Interactive Data Model ER Canvas, Calculated Columns & Measures

![Data Model, Relationships, and Measures](docs/images/data-model.png)

- **Interactive ER Diagram Canvas**: Explore your **Data Model** on a pan/zoom SVG + HTML entity-relationship canvas with a `Diagram | List` toggle, persisted layout coordinates (`modelLayout`), deterministic **Auto-Arrange** and **Fit to View**, drag-to-connect **Relationships**, and an inline card/edge inspector.
- **Directed Relationships**: Link **Datasets** and **Derived Tables** with single-direction (`1 → many`) or opt-in acyclic bidirectional filter propagation.
- **Per-Row Calculated Columns**: Author reusable DuckDB scalar SQL **Calculated Columns** directly on raw **Datasets** with read-only lexer guardrails, live type inference, topological same-**Dataset** chaining, raw-only Parquet persistence, and `fx` badges.
- **Reusable Measures**: Define named DuckDB aggregate **Measures** (with currency, percent, compact, or decimal formatting) evaluated dynamically in each **Visual**'s active filter and grouping context—even across multi-hop **Relationships** and different grains.
- **Non-destructive schema drift detection**: When a Salesforce refresh drops or renames a column, broken **Relationships**, **Calculated Columns**, **Derived Tables**, **Measures**, **Slicers**, **Visuals**, and **Page** **Drill-Through** fields surface clear warnings without deleting user definitions.

### 3. Interactive Power BI–Style Report Studio

- **15 Visual types**: Clustered Column, Stacked Column, Clustered Bar, Stacked Bar, Bar Chart, Line, Area, Combo (dual Y-axis), Pie, Donut, Funnel, Treemap, Scatter, KPI Card, Table (with pagination & Totals row), and Matrix pivot (with row, column, and grand totals).
- **Custom Fiscal Calendars & Date-Hierarchy Bucketing**: Configure a **Workbook**-level **Fiscal Calendar** (start month `1..=12` and `Ending Year` / `Starting Year` naming) and bucket `DATE`/`TIMESTAMPTZ` wells inline across `Raw | Yr | Qtr | Mo | Wk | Day | FY | FQ` (ICU-free SQL) with exact bucket-to-date-range cross-filtering across **Relationships**.
- **Layered filtering**:
  - **Page Slicers**: Persistent categorical (with search & `(Blank)`), numeric range (with slider), and date range (with calendar & fiscal relative presets like `This FY` / `Last FQ`) **Slicers** that cascade across sibling **Slicers** and incoming **Drill-Through** context.
  - **Visual Filters (including Top-N / Bottom-N)**: Persistent per-**Visual** Include/Exclude categorical, numeric range, date range, and **Top-N / Bottom-N** (`1..=500`, ranked by any column aggregation or **Measure** with optional date bucketing) filters strictly isolated to the owning **Visual**.
  - **Click cross-filtering & Cross-Page Drill-Through**: Click any datum to cross-filter sibling **Visuals**, or jump to configured target **Pages** via datum right-click context menu or the cross-filter bar's **`Drill through ↗`** control—complete with a session-only multi-level **`← Back`** navigation stack, removable carried filter chips, and optional **"Keep all filters"** context propagation.
- **Direct authoring & 50-step Undo/Redo**: Inline **Report**, **Page**, and **Slicer** renaming, **Page** reordering, **Visual** duplication, **Slicer** mode switching, drag-and-drop **Visual** reordering, interactive right/bottom edge 12-column snap resize handles (`rowSpan` `1×`–`3×`), and a bounded 50-step Rust-owned **Report** Undo/Redo stack (`Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z`).

### 4. Portable Workbooks, Templates & Data/Snapshot Exports

- **Portable `.soqlbi` Workbooks**: Self-contained ZIP archives storing `workbook.json` plus Parquet **Dataset** snapshots for fast offline exploration with zero authentication secrets and strict backwards compatibility across releases.
- **Shareable `.soqlbit` Templates**: Export your **Queries**, **Data Model**, and **Reports** with zero cached Salesforce records and scrubbed **Org Connection** identifiers; recipients remap to their own local `sf` CLI org and refresh.
- **CSV & Excel (`.xlsx`) data export**: Export any **Visual** to RFC 4180 CSV or typed `.xlsx` (bypassing Table UI pagination up to 150,000 rows while honoring all active **Slicers**, **Visual Filters**, **Drill-Through** filters, date buckets, and cross-filters), or click **Export Page (.xlsx)** to write one formatted worksheet per **Visual**.
- **High-DPI PNG & Landscape PDF snapshots**: Deterministic 2×-DPI canvas compositor (combining ECharts `getDataURL()` with crisp canvas renderers for KPI Cards, Tables, Matrices, and active Slicer/cross-filter/Drill-Through headers—no `window.print()` or headless browser required) saved to PNG, single-**Page** landscape PDF, or **multi-Page full-Report landscape PDF**.

---

## Architecture

```mermaid
flowchart LR
    SF["Salesforce Org<br/>(via local sf CLI)"] -->|Read-only SOQL REST| Core["soql_bi_core (Rust)"]
    Core <--> DuckDB[("Embedded DuckDB<br/>Datasets & Derived Tables")]
    Core <--> Archive[".soqlbi Workbook /<br/>.soqlbit Template<br/>(ZIP + JSON + Parquet)"]
    Core --> Tabular["CSV & Typed .xlsx<br/>(rust_xlsxwriter)"]
    Core --> Snapshot["High-DPI PNG &<br/>Landscape PDF Writer"]
    Core <--> Tauri["src-tauri<br/>Tauri v2 IPC & Native Dialogs"]
    Tauri <--> UI["React 19 + TypeScript<br/>CodeMirror 6 · ECharts 6 · TanStack Table"]
    UI -->|2x Canvas Compositor| Snapshot
```

Key design decisions are documented in [GLOSSARY.md](GLOSSARY.md) and [`docs/adr/`](docs/adr/):

| Document | Topic |
| --- | --- |
| [GLOSSARY.md](GLOSSARY.md) | Canonical domain terminology (**Workbook**, **Template**, **Dataset**, **Visual**, etc.) |
| [ADR-0001](docs/adr/0001-tauri-desktop-runtime.md) | Tauri v2 cross-platform desktop runtime |
| [ADR-0002](docs/adr/0002-duckdb-analytical-engine.md) | Embedded DuckDB analytical engine |
| [ADR-0003](docs/adr/0003-zip-json-parquet-workbook-format.md) | Portable `.soqlbi` / `.soqlbit` ZIP + JSON + Parquet archive format |
| [ADR-0004](docs/adr/0004-home-table-aggregate-measures.md) | Home-table aggregate **Measures** and multi-grain evaluation |
| [ADR-0005](docs/adr/0005-export-pipeline-duckdb-and-canvas-compositor.md) | DuckDB CSV/Excel exports & deterministic canvas compositor for PNG/PDF |
| [ADR-0006](docs/adr/0006-report-snapshot-undo-redo-in-workbook-session.md) | Bounded 50-step **Report**-snapshot Undo/Redo in `WorkbookSession` |
| [ADR-0007](docs/adr/0007-calculated-columns-on-raw-datasets.md) | Per-row **Calculated Columns** on raw **Datasets** (amending ADR-0004) |
| [ADR-0008](docs/adr/0008-custom-svg-html-data-model-er-canvas.md) | Zero-dependency SVG + HTML **Data Model** ER diagram canvas |

---

## Prerequisites

- **Salesforce CLI (`sf`)** installed and on your `PATH`, with at least one authenticated org (`sf org login web`).
- **Node.js** 22+ and `npm`.
- **Rust** stable toolchain (`rustup` / `cargo`).
- **Platform webview/build prerequisites** (see [Tauri v2 Prerequisites](https://v2.tauri.app/start/prerequisites/)):
  - **Linux (Debian/Ubuntu)**: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `build-essential`, `pkg-config`, `libssl-dev`.
  - **macOS**: Xcode Command Line Tools (`xcode-select --install`).
  - **Windows**: Microsoft Visual Studio C++ Build Tools & WebView2.

---

## Getting Started

```bash
# 1. Clone the repository
git clone https://github.com/cras-py/soql-bi.git
cd soql-bi

# 2. Install frontend dependencies
npm install

# 3. Launch the desktop app in development mode
npm run tauri dev
```

To build a production desktop installer for your platform:

```bash
npm run tauri build
```

---

## Keyboard Shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `F5` | Query / Derived Table editor | Execute active SOQL **Query** or **Derived Table** |
| `Tab` | SOQL / DuckDB SQL editor | Accept highlighted schema autocomplete suggestion |
| `Ctrl/Cmd + S` | Global | Save current **Workbook** (`.soqlbi`) |
| `Ctrl/Cmd + O` | Global | Open an existing **Workbook** (`.soqlbi`) or **Template** (`.soqlbit`) |
| `Ctrl/Cmd + Z` | **Report** studio | Undo last **Report** change (up to 50 steps) |
| `Ctrl/Cmd + Shift + Z` / `Ctrl + Y` | **Report** studio | Redo **Report** change |

---

## Development & Testing

### Frontend Checks

```bash
npm run typecheck    # TypeScript strict typecheck (tsc --noEmit)
npm test             # Vitest unit & component tests
npm run build        # Production Vite bundle
```

### Rust Core & Tauri Checks

```bash
cargo fmt --all -- --check
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

### Optional Performance Benchmark & Live Org Smoke Test

```bash
# 150k-row synthetic analytical pipeline & .soqlbi round-trip benchmark
cargo test -p soql_bi_core --test perf_benchmark -- --ignored --nocapture

# End-to-end live smoke test against a local authenticated sf CLI org
cargo test -p soql_bi_core --test live_org_smoke -- --ignored --nocapture
```

---

## Security & Privacy

- **Local-only execution**: All **Datasets**, **Derived Tables**, DuckDB queries, and exports run exclusively on your machine.
- **Read-only Salesforce access**: SOQL validation rejects non-`SELECT` statements before execution.
- **No secrets persisted**: `.soqlbi` **Workbooks** store only org metadata (alias/name/username/instance URL) and never persist OAuth access or refresh tokens; `.soqlbit` **Templates** scrub org identifiers and exclude all cached **Dataset** records.

---

## License

`soql-bi` is open-source software licensed under the [MIT License](LICENSE).
