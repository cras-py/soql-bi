# Tauri v2 as the desktop runtime

`soql-bi` targets a lightweight cross-platform desktop experience across macOS, Windows, and Linux. We chose **Tauri v2** (Rust backend with a TypeScript/React frontend rendered in each OS's native webview) so installers stay small (~10–25 MB before embedded engines) and idle memory stays low while still giving us a rich web UI ecosystem for charts, pivot grids, and code editing.

## Considered Options

- **Electron (Node + Chromium)**: single-language TypeScript and pixel-identical rendering on every OS, rejected because bundled Chromium adds ~120+ MB to installers and significantly higher RAM overhead.
- **Pure native UI toolkits (Qt, iced, egui)**: very lightweight, rejected because charting, pivot tables, and schema-aware code editors require much more custom UI work than web components.

## Consequences

- The codebase spans two languages (Rust backend for Salesforce HTTP, OS keychain, file I/O, and DuckDB; TypeScript/React frontend for UI).
- UI changes must be verified against three native webviews: WebKit (macOS), WebView2 (Windows), and WebKitGTK (Linux).
