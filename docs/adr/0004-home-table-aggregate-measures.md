# Home-table aggregate SQL expressions for Measures

Each **Measure** is anchored to a single home **Dataset** or **Derived Table** and authored as a DuckDB SQL aggregate expression over that table's columns (with optional same-table `{{Measure Name}}` composition), rather than a standalone full SQL query. Anchoring each **Measure** to a home grain lets `soql_bi_core` compile it directly inside a **Visual**'s `JoinPlan`, automatically inheriting active **Slicers**, cross-filters, `GROUP BY` axes, and multi-grain fan-out protection without fragile SQL AST rewriting.

## Considered Options

- **Standalone full `SELECT ... FROM ...` SQL queries**: allows arbitrary cross-table joins inside a Measure, rejected because injecting a **Visual**'s dynamic `GROUP BY` dimensions, **Relationship**-propagated filters, and multi-grain merging into arbitrary user SQL requires a full SQL parser/rewriter.
- **Custom DAX-like formula language**: richer cross-table filter-context modifiers (`CALCULATE`, `RELATED`), rejected per [ADR-0002](./0002-duckdb-analytical-engine.md) to avoid building and maintaining a bespoke formula engine in v1.

## Consequences

- Row-level cross-table calculations needed before aggregating belong in a **Derived Table**, while **Measures** focus on reusable grain-level aggregations and ratios (`{{Won Amount}} / NULLIF({{Total Amount}}, 0)`).
- Multi-grain **Visuals** (for example, plotting an `Opportunities` **Measure** alongside a `Cases` **Measure** grouped by `Account.Industry`) work automatically through the existing per-grain `JoinPlan` partitioning.
