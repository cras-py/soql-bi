# DuckDB as the embedded analytical engine

Users load up to 20 SOQL Datasets and run interactive multi-table joins, aggregations, pivots, and cross-filtering locally. We chose **embedded DuckDB** inside the Rust backend because it is built for analytical (OLAP) workloads and lets us use standard DuckDB SQL directly for Derived Tables and Measures instead of inventing a custom formula engine.

## Considered Options

- **SQLite**: smaller binary footprint (~2 MB vs ~20–30 MB for DuckDB) and ubiquitous, rejected because row-oriented OLTP storage is noticeably slower for ad-hoc analytical aggregations, window functions, and wide pivots.
- **In-memory JavaScript/Arrow tables**: avoids a native DB dependency, rejected because we would have to build our own query planner, join engine, and expression evaluator.

## Consequences

- Adds roughly 20–30 MB to the packaged binary and increases native compile/linking complexity in CI (especially cross-platform builds for macOS, Windows, and Linux).
- Derived Tables and Measures are authored directly in DuckDB SQL in v1, avoiding the scope of a custom DAX-like language.
