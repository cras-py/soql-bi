# Zero-dependency SVG and HTML canvas for the Data Model ER diagram

**Workbooks** model up to 20 **Datasets** alongside **Derived Tables**, **Measures**, and **Relationships**, and must render reliably across WebKit (macOS), WebView2 (Windows), and WebKitGTK (Linux) ([ADR-0001](./0001-tauri-desktop-runtime.md)) without bloating desktop installers. We implement the interactive **Data Model** ER diagram as a zero-dependency React and Tailwind HTML card canvas overlaid with cubic-bezier SVG **Relationship** connectors, persisting optional per-table `{ x, y }` coordinates in `workbook.json` (`modelLayout`) alongside deterministic auto-arrange and a `Diagram | List` view toggle.

## Considered Options

- **Third-party graph libraries (`@xyflow/react`, Cytoscape)**: supply built-in minimaps and pan/zoom primitives, rejected because they add a sizable runtime dependency, React 19 / Tailwind v4 styling surface, and cross-webview edge cases for a bounded 20–30 node ER diagram.
- **Pure `<canvas>` ER renderer**: offers high frame rates for very large graphs, rejected because crisp typography, keyboard accessibility, inline column/badge controls, and scrollable column lists are far simpler and sharper in native HTML cards paired with SVG connectors.

## Consequences

- Adds zero new runtime npm dependencies and gives full control over `fx` **Calculated Column** badges, key/drift indicators, column-port drag-to-connect **Relationship** authoring, and `Diagram | List` parity.
- Pan, zoom, auto-arrange, and fit-to-view geometry live in pure, unit-testable TypeScript modules owned directly by the repository.
