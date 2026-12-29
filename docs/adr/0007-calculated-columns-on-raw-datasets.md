# Per-row Calculated Columns materialized on raw Datasets

Amending the single-table row-transform boundary in [ADR-0004](./0004-home-table-aggregate-measures.md), analysts can define per-row **Calculated Columns** directly on raw **Datasets** as read-only DuckDB scalar SQL expressions over that **Dataset**'s columns (supporting topological same-**Dataset** chaining with cycle detection and deterministic definition-order tie-breaking), while cross-table row transformations remain in **Derived Tables**. Expressions are stored in `workbook.json` and materialized deterministically onto the raw **Dataset**'s DuckDB table (raw SOQL columns → **Calculated Columns** → dependent **Derived Tables**) on **Workbook** open, **Query** refresh, or expression edit, whereas `.soqlbi` Parquet caches ([ADR-0003](./0003-zip-json-parquet-workbook-format.md)) persist only raw SOQL columns.

## Considered Options

- **Keep all row-level transformations exclusively in Derived Tables ([ADR-0004](./0004-home-table-aggregate-measures.md) status quo)**: keeps raw **Datasets** strictly 1:1 with SOQL **Query** results, rejected because creating a full **Derived Table** and rewiring **Relationships** just to add a single-table bucket, flag, or ratio column creates unnecessary authoring friction.
- **DuckDB `VIEW` wrapper over a hidden base table**: avoids re-materializing on expression edit, rejected because re-evaluating non-trivial scalar expressions on every **Visual** scan degrades interactive responsiveness on 150k-row **Datasets**, whereas one-time columnar materialization keeps downstream scans fast.
- **Persist Calculated Column values inside `.soqlbi` Parquet caches**: avoids recomputing on **Workbook** open, rejected because cached values can drift from edited expressions and complicate deterministic **Template** refresh behavior.

## Consequences

- Materialized **Calculated Columns** behave as ordinary typed columns across **Relationships**, **Derived Tables**, **Measures**, **Slicers**, **Visuals**, **Visual Filters**, and data exports with no special-casing in the query planner.
- Editing or deleting a **Calculated Column** re-projects from the preserved raw columns without re-querying Salesforce, and a SOQL refresh that drops a referenced column or introduces a colliding raw column records a `SchemaDriftWarning` rather than failing the **Query** refresh.
