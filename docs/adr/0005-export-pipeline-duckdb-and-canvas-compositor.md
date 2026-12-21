# Backend DuckDB data exports and deterministic canvas compositor for Page snapshots

Exporting filtered **Visual** data (CSV / `.xlsx`) and capturing **Report** **Pages** (PNG / PDF) must behave identically across macOS WebKit, Windows WebView2, and Linux WebKitGTK ([ADR-0001](./0001-tauri-desktop-runtime.md)) without bundling a headless browser. We generate tabular CSV and `.xlsx` exports directly in `soql_bi_core` from embedded DuckDB ([ADR-0002](./0002-duckdb-analytical-engine.md)) via `rust_xlsxwriter`, and render **Page** PNG/PDF snapshots through a deterministic high-DPI frontend canvas compositor (combining ECharts `getDataURL()` with crisp canvas rendering for KPI Cards, Tables, Matrices, and filter headers) wrapped into a landscape PDF in Rust.

## Considered Options

- **Webview `window.print()` for PDF export**: zero extra code, rejected because print dialog behavior, dark-theme background rendering, and pagination vary wildly across WebKit, WebView2, and WebKitGTK.
- **DOM screenshot libraries (`html2canvas` / `dom-to-image`)**: convenient for arbitrary DOM nodes, rejected because CSS screenshot parsers frequently break on Tailwind v4 `oklch()` colors and capture unwanted editor chrome.
- **Frontend-only CSV/Excel generation from rendered `VisualData`**: simpler IPC surface, rejected because paginated `Table` **Visuals** only hold one paginated slice of rows in memory, whereas backend DuckDB export streams all matching rows under active **Slicers**, **Visual Filters**, and cross-filters.

## Consequences

- **Visual** data exports (`Table` up to 150k rows, plus aggregated chart, Scatter, KPI, and Matrix **Visuals** with totals) and multi-worksheet **Page** `.xlsx` exports stay fast, typed, and fully testable in Rust without a browser.
- **Page** PNG/PDF snapshots require keeping the deterministic canvas compositor aligned with the 12-column **Page** grid and **Visual** types, in exchange for reliable, chrome-free, cross-platform output.
