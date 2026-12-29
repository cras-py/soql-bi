# soql-bi

Local desktop business intelligence built around Salesforce SOQL extracts, relational data modeling, and interactive reporting.

## Language

### Workbook & Sources

**Workbook**:
A self-contained, portable document holding **Org Connections**, **Queries**, a **Data Model**, and **Reports** (never containing authentication secrets).
_Avoid_: Project, workspace, file

**Template**:
A **Workbook** saved without cached **Dataset** records so its **Queries**, **Data Model**, and **Reports** can be shared without exposing Salesforce data.
_Avoid_: Blueprint, empty workbook, schema export

**Org Connection**:
A named reference to a Salesforce organization against which read-only **Queries** are executed.
_Avoid_: Login, org config, credential

**Query**:
A read-only SOQL statement bound to an **Org Connection** that populates a single **Dataset**.
_Avoid_: Extract, fetch, data source

**Fiscal Calendar**:
A **Workbook**-level fiscal-year start month and year-naming convention governing fiscal year and quarter date grouping and presets.
_Avoid_: Accounting year, FY config, financial calendar

### Data Model

**Data Model**:
The combined graph of **Datasets**, **Derived Tables**, **Relationships**, and **Measures** inside a **Workbook**.
_Avoid_: Schema, warehouse, database

**Dataset**:
A materialized local table holding the records returned by a single **Query**.
_Avoid_: Table, extract, cache

**Calculated Column**:
A per-row expression defined on a raw **Dataset** that produces an additional column alongside its **Query** fields.
_Avoid_: Custom field, formula column, virtual column

**Relationship**:
A directed join link between a key column on one **Dataset** or **Derived Table** and a column on another, governing how filters propagate across the **Data Model** (single-direction `1 → many` by default, with opt-in bidirectional propagation when acyclic).
_Avoid_: Join, edge, foreign key

**Derived Table**:
A local analytical table or view computed over one or more **Datasets** (or other **Derived Tables**) without querying Salesforce directly.
_Avoid_: View, transform, staging table

**Measure**:
A reusable named aggregation defined over the **Data Model** and evaluated within the active filter and grouping context of a **Visual**.
_Avoid_: Metric, KPI formula, calculated aggregate

### Reporting

**Report**:
A multi-page interactive analysis inside a **Workbook** backed by its **Data Model**.
_Avoid_: Dashboard, view

**Page**:
A single canvas within a **Report** containing **Visuals** and shared **Slicers**.
_Avoid_: Sheet, tab, screen

**Slicer**:
A persistent filter control on a **Page** that filters all **Visuals** and cascades across related **Slicers** on that **Page** through **Data Model** **Relationships**.
_Avoid_: Filter widget, global filter, filter tile

**Visual**:
An individual chart, table, matrix, or KPI card placed on a **Page** that queries the **Data Model** and participates in cross-filtering.
_Avoid_: Widget, tile, chart

**Visual Filter**:
A persistent filter condition attached to a single **Visual** that narrows only that **Visual**'s query without affecting sibling **Visuals** or **Slicers** on the **Page**.
_Avoid_: Local filter, chart filter, widget filter

**Drill-Through**:
Cross-**Page** navigation from a datum on a source **Visual** to a target **Page** carrying scoped filter context and back navigation.
_Avoid_: Drilldown, detail jump, sub-report
