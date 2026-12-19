use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use duckdb::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::data_model::Relationship;
use crate::duckdb_loader::{value_ref_to_json, DuckDbType};
use crate::join_planner::{
    build_filter_clause, build_join_plan, resolve_dataset_column, DatasetTableRef,
};
use crate::{BrokenReferenceKind, CoreError, DatasetColumn, DatasetSummary, SchemaDriftWarning};

pub const DEFAULT_TABLE_PAGE_SIZE: usize = 50;
pub const DEFAULT_BAR_CHART_LIMIT: usize = 25;
pub const DEFAULT_SCATTER_LIMIT: usize = 200;
pub const DEFAULT_MATRIX_ROW_LIMIT: usize = 100;
pub const DEFAULT_MATRIX_COL_LIMIT: usize = 25;
const MAX_LEGEND_SERIES: usize = 25;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldRef {
    pub dataset_id: String,
    pub column: String,
}

impl FieldRef {
    pub fn new(dataset_id: impl Into<String>, column: impl Into<String>) -> Self {
        Self {
            dataset_id: dataset_id.into(),
            column: column.into(),
        }
    }

    pub fn matches(&self, other: &Self) -> bool {
        self.dataset_id == other.dataset_id && self.column.eq_ignore_ascii_case(&other.column)
    }

    pub fn is_non_empty(&self) -> bool {
        !self.dataset_id.trim().is_empty() && !self.column.trim().is_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Aggregation {
    #[default]
    Sum,
    Count,
    Avg,
    Min,
    Max,
}

impl Aggregation {
    pub fn sql_fn(self) -> &'static str {
        match self {
            Self::Sum => "SUM",
            Self::Count => "COUNT",
            Self::Avg => "AVG",
            Self::Min => "MIN",
            Self::Max => "MAX",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueField {
    pub field: FieldRef,
    #[serde(default)]
    pub aggregation: Aggregation,
}

impl ValueField {
    pub fn new(field: FieldRef, aggregation: Aggregation) -> Self {
        Self { field, aggregation }
    }

    pub fn is_non_empty(&self) -> bool {
        self.field.is_non_empty()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    Asc,
    #[default]
    Desc,
}

impl SortDirection {
    pub fn sql_keyword(self) -> &'static str {
        match self {
            Self::Asc => "ASC",
            Self::Desc => "DESC",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChartSortBy {
    #[default]
    Value,
    Category,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NumberFormat {
    #[default]
    Auto,
    Number,
    Currency,
    Percent,
    Compact,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GridLayout {
    /// Width in a 12-column snap grid (clamped to 3..=12).
    pub col_span: u8,
    /// Height in grid rows (clamped to 1..=2).
    pub row_span: u8,
}

impl Default for GridLayout {
    fn default() -> Self {
        Self {
            col_span: 6,
            row_span: 1,
        }
    }
}

impl GridLayout {
    pub fn normalized(self) -> Self {
        Self {
            col_span: self.col_span.clamp(3, 12),
            row_span: self.row_span.clamp(1, 2),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VisualConfig {
    #[serde(rename_all = "camelCase")]
    Table {
        #[serde(default)]
        columns: Vec<FieldRef>,
        #[serde(default)]
        sort_by: Option<FieldRef>,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_table_page_size")]
        page_size: usize,
        #[serde(default)]
        show_totals: bool,
    },
    /// Legacy single-measure bar chart kept for backwards compatibility with v1 Workbooks.
    #[serde(rename_all = "camelCase")]
    BarChart {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    ClusteredColumn {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    StackedColumn {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    ClusteredBar {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    StackedBar {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Line {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Area {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Combo {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        column_values: Vec<ValueField>,
        #[serde(default)]
        line_values: Vec<ValueField>,
        #[serde(default)]
        sort_by: ChartSortBy,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    KpiCard {
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        format: NumberFormat,
        #[serde(default)]
        decimals: Option<u8>,
        #[serde(default)]
        prefix: Option<String>,
        #[serde(default)]
        suffix: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Pie {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Donut {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Funnel {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Treemap {
        #[serde(default)]
        dimension: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        value_field: Option<FieldRef>,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Scatter {
        #[serde(default)]
        detail: Option<FieldRef>,
        #[serde(default)]
        legend: Option<FieldRef>,
        #[serde(default)]
        x_field: Option<ValueField>,
        #[serde(default)]
        y_field: Option<ValueField>,
        #[serde(default)]
        size_field: Option<ValueField>,
        #[serde(default = "default_scatter_limit")]
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    Matrix {
        #[serde(default)]
        rows: Vec<FieldRef>,
        #[serde(default)]
        columns: Vec<FieldRef>,
        #[serde(default)]
        values: Vec<ValueField>,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_matrix_row_limit")]
        row_limit: usize,
        #[serde(default = "default_matrix_col_limit")]
        column_limit: usize,
        #[serde(default = "default_true")]
        show_row_totals: bool,
        #[serde(default = "default_true")]
        show_column_totals: bool,
    },
}

fn default_table_page_size() -> usize {
    DEFAULT_TABLE_PAGE_SIZE
}

fn default_bar_chart_limit() -> usize {
    DEFAULT_BAR_CHART_LIMIT
}

fn default_scatter_limit() -> usize {
    DEFAULT_SCATTER_LIMIT
}

fn default_matrix_row_limit() -> usize {
    DEFAULT_MATRIX_ROW_LIMIT
}

fn default_matrix_col_limit() -> usize {
    DEFAULT_MATRIX_COL_LIMIT
}

fn default_true() -> bool {
    true
}

impl VisualConfig {
    pub fn referenced_fields(&self) -> Vec<&FieldRef> {
        let mut refs: Vec<&FieldRef> = Vec::new();
        fn push_unique<'a>(refs: &mut Vec<&'a FieldRef>, field: &'a FieldRef) {
            if field.is_non_empty() && !refs.iter().any(|existing| existing.matches(field)) {
                refs.push(field);
            }
        }
        fn push_opt<'a>(refs: &mut Vec<&'a FieldRef>, field: &'a Option<FieldRef>) {
            if let Some(f) = field {
                push_unique(refs, f);
            }
        }
        fn push_values<'a>(refs: &mut Vec<&'a FieldRef>, values: &'a [ValueField]) {
            for v in values {
                push_unique(refs, &v.field);
            }
        }

        match self {
            Self::Table {
                columns, sort_by, ..
            } => {
                for field in columns {
                    push_unique(&mut refs, field);
                }
                push_opt(&mut refs, sort_by);
            }
            Self::BarChart {
                dimension,
                value_field,
                ..
            }
            | Self::Pie {
                dimension,
                value_field,
                ..
            }
            | Self::Donut {
                dimension,
                value_field,
                ..
            }
            | Self::Funnel {
                dimension,
                value_field,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, value_field);
            }
            Self::Treemap {
                dimension,
                legend,
                value_field,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, legend);
                push_opt(&mut refs, value_field);
            }
            Self::ClusteredColumn {
                dimension,
                legend,
                values,
                ..
            }
            | Self::StackedColumn {
                dimension,
                legend,
                values,
                ..
            }
            | Self::ClusteredBar {
                dimension,
                legend,
                values,
                ..
            }
            | Self::StackedBar {
                dimension,
                legend,
                values,
                ..
            }
            | Self::Line {
                dimension,
                legend,
                values,
                ..
            }
            | Self::Area {
                dimension,
                legend,
                values,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, legend);
                push_values(&mut refs, values);
            }
            Self::Combo {
                dimension,
                legend,
                column_values,
                line_values,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, legend);
                push_values(&mut refs, column_values);
                push_values(&mut refs, line_values);
            }
            Self::KpiCard { value_field, .. } => {
                push_opt(&mut refs, value_field);
            }
            Self::Scatter {
                detail,
                legend,
                x_field,
                y_field,
                size_field,
                ..
            } => {
                push_opt(&mut refs, detail);
                push_opt(&mut refs, legend);
                if let Some(v) = x_field {
                    push_unique(&mut refs, &v.field);
                }
                if let Some(v) = y_field {
                    push_unique(&mut refs, &v.field);
                }
                if let Some(v) = size_field {
                    push_unique(&mut refs, &v.field);
                }
            }
            Self::Matrix {
                rows,
                columns,
                values,
                ..
            } => {
                for r in rows {
                    push_unique(&mut refs, r);
                }
                for c in columns {
                    push_unique(&mut refs, c);
                }
                push_values(&mut refs, values);
            }
        }
        refs
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Visual {
    pub id: String,
    pub title: String,
    pub layout: GridLayout,
    pub config: VisualConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub layout: GridLayout,
    pub config: VisualConfig,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub name: String,
    pub visuals: Vec<Visual>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub id: String,
    pub name: String,
    pub pages: Vec<Page>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossFilter {
    #[serde(default)]
    pub source_visual_id: String,
    pub field: FieldRef,
    pub value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualTableColumn {
    pub dataset_id: String,
    pub dataset_name: String,
    pub column: String,
    pub label: String,
    pub duckdb_type: String,
    pub salesforce_type: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSeries {
    pub name: String,
    pub legend_value: Option<String>,
    /// `"bar"` or `"line"` (used by Combo and cartesian charts).
    pub render_as: String,
    /// `0` = primary Y-axis, `1` = secondary Y-axis.
    pub y_axis_index: u8,
    pub values: Vec<Option<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScatterPoint {
    pub label: Option<String>,
    pub x: f64,
    pub y: f64,
    pub size: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScatterSeries {
    pub name: String,
    pub legend_value: Option<String>,
    pub points: Vec<ScatterPoint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixValueSpec {
    pub label: String,
    pub field: FieldRef,
    pub aggregation: Aggregation,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixRow {
    pub row_keys: Vec<String>,
    /// Outer vec aligns with `column_keys` (or length 1 when no column pivot fields are bound);
    /// inner vec aligns with `value_specs`.
    pub cells: Vec<Vec<Option<f64>>>,
    /// Exact row totals across all (untruncated) columns, aligned with `value_specs`.
    pub row_totals: Vec<Option<f64>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VisualData {
    #[serde(rename_all = "camelCase")]
    Incomplete { message: String },
    #[serde(rename_all = "camelCase")]
    Table {
        columns: Vec<VisualTableColumn>,
        rows: Vec<Vec<Value>>,
        total_rows: usize,
        offset: usize,
        limit: usize,
        #[serde(default)]
        totals: Option<Vec<Value>>,
        applied_filter_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    BarChart {
        dimension_label: String,
        value_label: String,
        categories: Vec<String>,
        values: Vec<Option<f64>>,
        applied_filter_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    SeriesChart {
        dimension_label: String,
        legend_label: Option<String>,
        value_labels: Vec<String>,
        secondary_value_labels: Vec<String>,
        categories: Vec<String>,
        series: Vec<ChartSeries>,
        applied_filter_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    KpiCard {
        value_label: String,
        value: Option<f64>,
        record_count: usize,
        format: NumberFormat,
        decimals: Option<u8>,
        prefix: Option<String>,
        suffix: Option<String>,
        applied_filter_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    Scatter {
        x_label: String,
        y_label: String,
        size_label: Option<String>,
        detail_label: Option<String>,
        legend_label: Option<String>,
        series: Vec<ScatterSeries>,
        applied_filter_count: usize,
    },
    #[serde(rename_all = "camelCase")]
    Matrix {
        row_labels: Vec<String>,
        column_labels: Vec<String>,
        value_specs: Vec<MatrixValueSpec>,
        column_keys: Vec<Vec<String>>,
        rows: Vec<MatrixRow>,
        column_totals: Vec<Vec<Option<f64>>>,
        grand_totals: Vec<Option<f64>>,
        total_row_groups: usize,
        total_column_groups: usize,
        show_row_totals: bool,
        show_column_totals: bool,
        applied_filter_count: usize,
    },
}

pub fn execute_visual_query(
    conn: &Connection,
    visual: &Visual,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    offset: usize,
) -> Result<VisualData, CoreError> {
    match &visual.config {
        VisualConfig::Table { .. } => execute_table_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            &visual.config,
            offset,
        ),
        VisualConfig::BarChart { .. } => execute_bar_chart_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            &visual.config,
        ),
        VisualConfig::ClusteredColumn {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        }
        | VisualConfig::StackedColumn {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        }
        | VisualConfig::ClusteredBar {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        }
        | VisualConfig::StackedBar {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        } => execute_series_chart_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            SeriesQueryParams {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                primary_values: values,
                secondary_values: &[],
                primary_render_as: "bar",
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
                incomplete_message:
                    "Bind a Category (Axis) field and at least one Value field to render this Visual.",
            },
        ),
        VisualConfig::Line {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        }
        | VisualConfig::Area {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
        } => execute_series_chart_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            SeriesQueryParams {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                primary_values: values,
                secondary_values: &[],
                primary_render_as: "line",
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
                incomplete_message:
                    "Bind an X-Axis field and at least one Y-Axis Value field to render this Visual.",
            },
        ),
        VisualConfig::Combo {
            dimension,
            legend,
            column_values,
            line_values,
            sort_by,
            sort_direction,
            limit,
        } => execute_series_chart_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            SeriesQueryParams {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                primary_values: column_values,
                secondary_values: line_values,
                primary_render_as: "bar",
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
                incomplete_message:
                    "Bind an X-Axis field and at least one Column or Line Value field to render this Combo Visual.",
            },
        ),
        VisualConfig::Pie {
            dimension,
            value_field,
            aggregation,
            sort_direction,
            limit,
        }
        | VisualConfig::Donut {
            dimension,
            value_field,
            aggregation,
            sort_direction,
            limit,
        }
        | VisualConfig::Funnel {
            dimension,
            value_field,
            aggregation,
            sort_direction,
            limit,
        } => {
            let single = value_field
                .as_ref()
                .filter(|f| f.is_non_empty())
                .map(|f| vec![ValueField::new(f.clone(), *aggregation)])
                .unwrap_or_default();
            execute_series_chart_visual(
                conn,
                &visual.id,
                datasets,
                relationships,
                filters,
                SeriesQueryParams {
                    dimension: dimension.as_ref(),
                    legend: None,
                    primary_values: &single,
                    secondary_values: &[],
                    primary_render_as: "bar",
                    sort_by: ChartSortBy::Value,
                    sort_direction: *sort_direction,
                    limit: *limit,
                    incomplete_message:
                        "Bind both a Category (Legend) field and a Value field to render this Visual.",
                },
            )
        }
        VisualConfig::Treemap {
            dimension,
            legend,
            value_field,
            aggregation,
            sort_direction,
            limit,
        } => {
            let single = value_field
                .as_ref()
                .filter(|f| f.is_non_empty())
                .map(|f| vec![ValueField::new(f.clone(), *aggregation)])
                .unwrap_or_default();
            execute_series_chart_visual(
                conn,
                &visual.id,
                datasets,
                relationships,
                filters,
                SeriesQueryParams {
                    dimension: dimension.as_ref(),
                    legend: legend.as_ref(),
                    primary_values: &single,
                    secondary_values: &[],
                    primary_render_as: "bar",
                    sort_by: ChartSortBy::Value,
                    sort_direction: *sort_direction,
                    limit: *limit,
                    incomplete_message:
                        "Bind a Category field and a Value field to render this Treemap Visual.",
                },
            )
        }
        VisualConfig::KpiCard { .. } => execute_kpi_card_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            &visual.config,
        ),
        VisualConfig::Scatter { .. } => execute_scatter_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            &visual.config,
        ),
        VisualConfig::Matrix { .. } => execute_matrix_visual(
            conn,
            &visual.id,
            datasets,
            relationships,
            filters,
            &visual.config,
        ),
    }
}

fn resolve_field_ref<'a>(
    datasets: &'a HashMap<String, DatasetTableRef<'a>>,
    field_ref: &FieldRef,
) -> Result<(&'a DatasetSummary, &'a DatasetColumn), CoreError> {
    let entry = datasets
        .get(&field_ref.dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(field_ref.dataset_id.clone()))?;
    let col = resolve_dataset_column(entry.summary, &field_ref.column)?;
    Ok((entry.summary, col))
}

fn validate_aggregation(
    value_col: &DatasetColumn,
    aggregation: Aggregation,
) -> Result<(), CoreError> {
    if aggregation != Aggregation::Count
        && !DuckDbType::from_sql(&value_col.duckdb_type).is_numeric()
    {
        return Err(CoreError::InvalidVisual(format!(
            "{} requires a numeric column, but `{}` has type {}",
            aggregation.sql_fn(),
            value_col.name,
            value_col.duckdb_type
        )));
    }
    Ok(())
}

fn validate_numeric_column(col: &DatasetColumn, role: &str) -> Result<(), CoreError> {
    if !DuckDbType::from_sql(&col.duckdb_type).is_numeric() {
        return Err(CoreError::InvalidVisual(format!(
            "{role} requires a numeric column, but `{}` has type {}",
            col.name, col.duckdb_type
        )));
    }
    Ok(())
}

fn format_field_label(ds: &DatasetSummary, col: &DatasetColumn, multi_dataset: bool) -> String {
    if multi_dataset {
        format!("{}.{}", ds.name, col.name)
    } else {
        col.name.clone()
    }
}

fn format_value_label(
    ds: &DatasetSummary,
    col: &DatasetColumn,
    aggregation: Aggregation,
    multi_dataset: bool,
) -> String {
    format!(
        "{}({})",
        aggregation.sql_fn(),
        format_field_label(ds, col, multi_dataset)
    )
}

fn cmp_category_str(a: &str, b: &str, direction: SortDirection) -> Ordering {
    match (a == "(Blank)", b == "(Blank)") {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => match direction {
            SortDirection::Asc => a.cmp(b),
            SortDirection::Desc => b.cmp(a),
        },
    }
}

fn cmp_key_tuple(a: &[String], b: &[String], direction: SortDirection) -> Ordering {
    for (x, y) in a.iter().zip(b.iter()) {
        let ord = cmp_category_str(x, y, direction);
        if ord != Ordering::Equal {
            return ord;
        }
    }
    a.len().cmp(&b.len())
}

fn cmp_opt_f64_nulls_last(a: Option<f64>, b: Option<f64>, direction: SortDirection) -> Ordering {
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let ord = x.partial_cmp(&y).unwrap_or(Ordering::Equal);
            match direction {
                SortDirection::Asc => ord,
                SortDirection::Desc => ord.reverse(),
            }
        }
    }
}

fn execute_table_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    config: &VisualConfig,
    offset: usize,
) -> Result<VisualData, CoreError> {
    let VisualConfig::Table {
        columns,
        sort_by,
        sort_direction,
        page_size,
        show_totals,
    } = config
    else {
        unreachable!("execute_table_visual requires VisualConfig::Table");
    };

    let valid_columns: Vec<&FieldRef> = columns.iter().filter(|f| f.is_non_empty()).collect();
    if valid_columns.is_empty() {
        return Ok(VisualData::Incomplete {
            message: "Add one or more fields to populate this Table Visual.".into(),
        });
    }

    let limit = (*page_size).clamp(1, 500);
    let active_sort = sort_by.as_ref().filter(|f| f.is_non_empty());

    // Resolve all referenced columns before joining so schema drift produces clear errors.
    let mut resolved_cols: Vec<(&FieldRef, &DatasetSummary, &DatasetColumn)> =
        Vec::with_capacity(valid_columns.len());
    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    let mut column_datasets: Vec<&str> = Vec::with_capacity(valid_columns.len());
    for &field in &valid_columns {
        let (ds, col) = resolve_field_ref(datasets, field)?;
        distinct_datasets.insert(ds.id.as_str());
        column_datasets.push(field.dataset_id.as_str());
        resolved_cols.push((field, ds, col));
    }

    let resolved_sort = match active_sort {
        Some(sort_field) => {
            let (_ds, col) = resolve_field_ref(datasets, sort_field)?;
            Some((sort_field.dataset_id.as_str(), col))
        }
        None => None,
    };

    // Determine grain strictly from displayed column Datasets so an external sort_by
    // never silently shifts the Table grain and duplicates rows.
    let mut required_datasets = column_datasets;
    let grain_plan = build_join_plan(datasets, relationships, &required_datasets, None)?;
    let plan = match resolved_sort {
        Some((sort_ds_id, _)) if !distinct_datasets.contains(sort_ds_id) => {
            let grain_id = resolved_cols
                .iter()
                .find(|(f, _, _)| grain_plan.alias_for(&f.dataset_id).ok() == Some("t0"))
                .map(|(f, _, _)| f.dataset_id.as_str());
            required_datasets.push(sort_ds_id);
            build_join_plan(datasets, relationships, &required_datasets, grain_id)?
        }
        _ => grain_plan,
    };
    let from_sql = plan.from_and_joins_sql();
    let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);

    let total_rows_i64: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM {from_sql}{}", filter_clause.where_sql),
        params_from_iter(filter_clause.params.iter()),
        |row| row.get(0),
    )?;
    let total_rows = usize::try_from(total_rows_i64).unwrap_or(0);

    let multi_dataset = distinct_datasets.len() > 1;
    let mut select_exprs = Vec::with_capacity(resolved_cols.len());
    let mut output_columns = Vec::with_capacity(resolved_cols.len());

    for (field, ds, col) in &resolved_cols {
        select_exprs.push(plan.select_expr(&field.dataset_id, col)?);
        let label = format_field_label(ds, col, multi_dataset);
        output_columns.push(VisualTableColumn {
            dataset_id: ds.id.clone(),
            dataset_name: ds.name.clone(),
            column: col.name.clone(),
            label,
            duckdb_type: col.duckdb_type.clone(),
            salesforce_type: col.salesforce_type.clone(),
        });
    }

    let order_clause = match resolved_sort {
        Some((sort_ds_id, sort_col)) => format!(
            " ORDER BY {} {} NULLS LAST",
            plan.qualified_column(sort_ds_id, &sort_col.name)?,
            sort_direction.sql_keyword()
        ),
        None => String::new(),
    };

    let sql = format!(
        "SELECT {} FROM {from_sql}{}{order_clause} LIMIT {limit} OFFSET {offset}",
        select_exprs.join(", "),
        filter_clause.where_sql
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
    let mut rows = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut cells = Vec::with_capacity(output_columns.len());
        for idx in 0..output_columns.len() {
            cells.push(value_ref_to_json(row.get_ref(idx)?));
        }
        rows.push(cells);
    }

    let totals = if *show_totals {
        let mut total_exprs = Vec::with_capacity(resolved_cols.len());
        let mut has_any_numeric = false;
        for (field, _, col) in &resolved_cols {
            let dt = DuckDbType::from_sql(&col.duckdb_type);
            if dt.is_numeric() {
                has_any_numeric = true;
                let qualified = plan.qualified_column(&field.dataset_id, &col.name)?;
                match dt {
                    DuckDbType::Decimal { .. } => {
                        total_exprs.push(format!("CAST(SUM({qualified}) AS VARCHAR)"));
                    }
                    _ => {
                        total_exprs.push(format!("SUM({qualified})"));
                    }
                }
            } else {
                total_exprs.push("NULL".to_string());
            }
        }
        if has_any_numeric {
            let totals_sql = format!(
                "SELECT {} FROM {from_sql}{}",
                total_exprs.join(", "),
                filter_clause.where_sql
            );
            let mut t_stmt = conn.prepare(&totals_sql)?;
            let mut t_cursor = t_stmt.query(params_from_iter(filter_clause.params.iter()))?;
            if let Some(row) = t_cursor.next()? {
                let mut cells = Vec::with_capacity(resolved_cols.len());
                for idx in 0..resolved_cols.len() {
                    cells.push(value_ref_to_json(row.get_ref(idx)?));
                }
                Some(cells)
            } else {
                Some(vec![Value::Null; resolved_cols.len()])
            }
        } else {
            Some(vec![Value::Null; resolved_cols.len()])
        }
    } else {
        None
    };

    Ok(VisualData::Table {
        columns: output_columns,
        rows,
        total_rows,
        offset,
        limit,
        totals,
        applied_filter_count: filter_clause.applied_count,
    })
}

fn execute_bar_chart_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    config: &VisualConfig,
) -> Result<VisualData, CoreError> {
    let VisualConfig::BarChart {
        dimension,
        value_field,
        aggregation,
        sort_direction,
        limit,
    } = config
    else {
        unreachable!("execute_bar_chart_visual requires VisualConfig::BarChart");
    };

    let (Some(dim_ref), Some(val_ref)) = (
        dimension.as_ref().filter(|f| f.is_non_empty()),
        value_field.as_ref().filter(|f| f.is_non_empty()),
    ) else {
        return Ok(VisualData::Incomplete {
            message: "Bind both an X-Axis (Dimension) and a Y-Axis (Value) field to render this Bar Chart Visual.".into(),
        });
    };

    let limit = (*limit).clamp(1, 200);
    let (dim_ds, dim_col) = resolve_field_ref(datasets, dim_ref)?;
    let (val_ds, val_col) = resolve_field_ref(datasets, val_ref)?;
    validate_aggregation(val_col, *aggregation)?;

    // The grain Dataset is the value_field's Dataset so aggregating never double-counts.
    let plan = build_join_plan(
        datasets,
        relationships,
        &[val_ref.dataset_id.as_str(), dim_ref.dataset_id.as_str()],
        Some(val_ref.dataset_id.as_str()),
    )?;

    let from_sql = plan.from_and_joins_sql();
    let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);
    let dim_expr = plan.qualified_column(&dim_ref.dataset_id, &dim_col.name)?;
    let val_expr = plan.qualified_column(&val_ref.dataset_id, &val_col.name)?;
    let agg_expr = format!("CAST({}({val_expr}) AS DOUBLE)", aggregation.sql_fn());

    let sql = format!(
        "SELECT COALESCE(CAST({dim_expr} AS VARCHAR), '(Blank)') AS category, {agg_expr} AS aggregated_value \
         FROM {from_sql}{} \
         GROUP BY 1 \
         ORDER BY 2 {} NULLS LAST, 1 ASC \
         LIMIT {limit}",
        filter_clause.where_sql,
        sort_direction.sql_keyword()
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
    let mut categories = Vec::new();
    let mut values = Vec::new();

    while let Some(row) = cursor.next()? {
        let cat: String = row.get(0)?;
        let val: Option<f64> = row.get(1)?;
        categories.push(cat);
        values.push(val);
    }

    let cross_dataset = dim_ref.dataset_id != val_ref.dataset_id;
    let dimension_label = format_field_label(dim_ds, dim_col, cross_dataset);
    let value_label = format_value_label(val_ds, val_col, *aggregation, cross_dataset);

    Ok(VisualData::BarChart {
        dimension_label,
        value_label,
        categories,
        values,
        applied_filter_count: filter_clause.applied_count,
    })
}

struct SeriesQueryParams<'a> {
    dimension: Option<&'a FieldRef>,
    legend: Option<&'a FieldRef>,
    primary_values: &'a [ValueField],
    secondary_values: &'a [ValueField],
    primary_render_as: &'a str,
    sort_by: ChartSortBy,
    sort_direction: SortDirection,
    limit: usize,
    incomplete_message: &'a str,
}

struct MeasurePlanEntry<'a> {
    index: usize,
    vf: &'a ValueField,
    col: &'a DatasetColumn,
    render_as: &'a str,
    y_axis_index: u8,
    split_by_legend: bool,
    label: String,
}

fn execute_series_chart_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    params: SeriesQueryParams<'_>,
) -> Result<VisualData, CoreError> {
    let dim_ref = params.dimension.filter(|f| f.is_non_empty());
    let legend_ref = params.legend.filter(|f| f.is_non_empty());
    let primary_valid: Vec<&ValueField> = params
        .primary_values
        .iter()
        .filter(|v| v.is_non_empty())
        .collect();
    let secondary_valid: Vec<&ValueField> = params
        .secondary_values
        .iter()
        .filter(|v| v.is_non_empty())
        .collect();

    let Some(dim_ref) = dim_ref else {
        return Ok(VisualData::Incomplete {
            message: params.incomplete_message.to_string(),
        });
    };
    if primary_valid.is_empty() && secondary_valid.is_empty() {
        return Ok(VisualData::Incomplete {
            message: params.incomplete_message.to_string(),
        });
    }

    let limit = params.limit.clamp(1, 200);
    let (dim_ds, dim_col) = resolve_field_ref(datasets, dim_ref)?;
    let resolved_legend = match legend_ref {
        Some(l) => Some((l, resolve_field_ref(datasets, l)?)),
        None => None,
    };

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    distinct_datasets.insert(dim_ds.id.as_str());
    if let Some((_, (lds, _))) = resolved_legend {
        distinct_datasets.insert(lds.id.as_str());
    }

    let mut resolved_primary = Vec::with_capacity(primary_valid.len());
    for vf in &primary_valid {
        let (ds, col) = resolve_field_ref(datasets, &vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_primary.push((*vf, ds, col));
    }
    let mut resolved_secondary = Vec::with_capacity(secondary_valid.len());
    for vf in &secondary_valid {
        let (ds, col) = resolve_field_ref(datasets, &vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_secondary.push((*vf, ds, col));
    }

    let multi_dataset = distinct_datasets.len() > 1;
    let dimension_label = format_field_label(dim_ds, dim_col, multi_dataset);
    let legend_label = resolved_legend.map(|(_, (lds, lcol))| {
        format_field_label(lds, lcol, multi_dataset)
    });

    let has_primary = !resolved_primary.is_empty();
    let mut measures: Vec<MeasurePlanEntry<'_>> =
        Vec::with_capacity(resolved_primary.len() + resolved_secondary.len());
    let mut value_labels = Vec::new();
    let mut secondary_value_labels = Vec::new();

    for (vf, ds, col) in resolved_primary {
        let label = format_value_label(ds, col, vf.aggregation, multi_dataset);
        value_labels.push(label.clone());
        measures.push(MeasurePlanEntry {
            index: measures.len(),
            vf,
            col,
            render_as: params.primary_render_as,
            y_axis_index: 0,
            split_by_legend: resolved_legend.is_some(),
            label,
        });
    }
    for (vf, ds, col) in resolved_secondary {
        let label = format_value_label(ds, col, vf.aggregation, multi_dataset);
        let y_axis_index = if has_primary { 1 } else { 0 };
        if has_primary {
            secondary_value_labels.push(label.clone());
        } else {
            value_labels.push(label.clone());
        }
        measures.push(MeasurePlanEntry {
            index: measures.len(),
            vf,
            col,
            render_as: "line",
            y_axis_index,
            split_by_legend: !has_primary && resolved_legend.is_some(),
            label,
        });
    }

    // Partition measures by grain Dataset so multi-Dataset measures never fan out or double-count.
    let mut grain_order: Vec<&str> = Vec::new();
    let mut grains: HashMap<&str, Vec<usize>> = HashMap::new();
    for m in &measures {
        let gid = m.vf.field.dataset_id.as_str();
        if !grains.contains_key(gid) {
            grain_order.push(gid);
        }
        grains.entry(gid).or_default().push(m.index);
    }

    // Storage:
    // - split_values: (measure_idx, category, legend_val) -> Option<f64>
    // - flat_values:  (measure_idx, category) -> Option<f64>
    // - rank_values:  category -> Option<f64> (exact un-split aggregate for measure 0)
    let mut split_values: HashMap<(usize, String, String), Option<f64>> = HashMap::new();
    let mut flat_values: HashMap<(usize, String), Option<f64>> = HashMap::new();
    let mut rank_values: HashMap<String, Option<f64>> = HashMap::new();
    let mut all_categories: HashSet<String> = HashSet::new();
    let mut applied_filter_indices: HashSet<usize> = HashSet::new();

    for grain_id in grain_order {
        let m_indices = &grains[grain_id];
        let split_indices: Vec<usize> = m_indices
            .iter()
            .copied()
            .filter(|&i| measures[i].split_by_legend)
            .collect();
        let flat_indices: Vec<usize> = m_indices
            .iter()
            .copied()
            .filter(|&i| !measures[i].split_by_legend)
            .collect();

        let mut req_ds: Vec<&str> = vec![grain_id, dim_ds.id.as_str()];
        if !split_indices.is_empty() {
            if let Some((lref, _)) = resolved_legend {
                req_ds.push(lref.dataset_id.as_str());
            }
        }

        let plan = build_join_plan(datasets, relationships, &req_ds, Some(grain_id))?;
        let from_sql = plan.from_and_joins_sql();
        let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);
        for idx in &filter_clause.applied_indices {
            applied_filter_indices.insert(*idx);
        }

        let dim_expr = plan.qualified_column(&dim_ref.dataset_id, &dim_col.name)?;

        if !split_indices.is_empty() {
            let (lref, (_, lcol)) = resolved_legend.unwrap();
            let leg_expr = plan.qualified_column(&lref.dataset_id, &lcol.name)?;
            let mut agg_exprs = Vec::with_capacity(split_indices.len());
            for &mi in &split_indices {
                let m = &measures[mi];
                let vexpr = plan.qualified_column(&m.vf.field.dataset_id, &m.col.name)?;
                agg_exprs.push(format!("CAST({}({vexpr}) AS DOUBLE)", m.vf.aggregation.sql_fn()));
            }
            let sql = format!(
                "SELECT COALESCE(CAST({dim_expr} AS VARCHAR), '(Blank)'), \
                        COALESCE(CAST({leg_expr} AS VARCHAR), '(Blank)'), \
                        {} \
                 FROM {from_sql}{} \
                 GROUP BY 1, 2",
                agg_exprs.join(", "),
                filter_clause.where_sql
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
            while let Some(row) = cursor.next()? {
                let cat: String = row.get(0)?;
                let leg: String = row.get(1)?;
                all_categories.insert(cat.clone());
                for (pos, &mi) in split_indices.iter().enumerate() {
                    let val: Option<f64> = row.get(pos + 2)?;
                    split_values.insert((mi, cat.clone(), leg.clone()), val);
                }
            }

            // Compute exact un-split category rank for measure 0 when sorting by Value
            // (so AVG/MIN/MAX rank accurately across legend buckets).
            if params.sort_by == ChartSortBy::Value && split_indices.contains(&0) {
                let m0 = &measures[0];
                let v0 = plan.qualified_column(&m0.vf.field.dataset_id, &m0.col.name)?;
                let rank_sql = format!(
                    "SELECT COALESCE(CAST({dim_expr} AS VARCHAR), '(Blank)'), \
                            CAST({}({v0}) AS DOUBLE) \
                     FROM {from_sql}{} \
                     GROUP BY 1",
                    m0.vf.aggregation.sql_fn(),
                    filter_clause.where_sql
                );
                let mut r_stmt = conn.prepare(&rank_sql)?;
                let mut r_cursor = r_stmt.query(params_from_iter(filter_clause.params.iter()))?;
                while let Some(row) = r_cursor.next()? {
                    let cat: String = row.get(0)?;
                    let val: Option<f64> = row.get(1)?;
                    rank_values.insert(cat, val);
                }
            }
        }

        if !flat_indices.is_empty() {
            let mut agg_exprs = Vec::with_capacity(flat_indices.len());
            for &mi in &flat_indices {
                let m = &measures[mi];
                let vexpr = plan.qualified_column(&m.vf.field.dataset_id, &m.col.name)?;
                agg_exprs.push(format!("CAST({}({vexpr}) AS DOUBLE)", m.vf.aggregation.sql_fn()));
            }
            let sql = format!(
                "SELECT COALESCE(CAST({dim_expr} AS VARCHAR), '(Blank)'), {} \
                 FROM {from_sql}{} \
                 GROUP BY 1",
                agg_exprs.join(", "),
                filter_clause.where_sql
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
            while let Some(row) = cursor.next()? {
                let cat: String = row.get(0)?;
                all_categories.insert(cat.clone());
                for (pos, &mi) in flat_indices.iter().enumerate() {
                    let val: Option<f64> = row.get(pos + 1)?;
                    if mi == 0 {
                        rank_values.insert(cat.clone(), val);
                    }
                    flat_values.insert((mi, cat.clone()), val);
                }
            }
        }
    }

    let mut categories: Vec<String> = all_categories.into_iter().collect();
    categories.sort_by(|a, b| match params.sort_by {
        ChartSortBy::Value => {
            let ra = rank_values.get(a).copied().flatten();
            let rb = rank_values.get(b).copied().flatten();
            cmp_opt_f64_nulls_last(ra, rb, params.sort_direction)
                .then_with(|| cmp_category_str(a, b, SortDirection::Asc))
        }
        ChartSortBy::Category => cmp_category_str(a, b, params.sort_direction),
    });
    categories.truncate(limit);

    // Collect legend buckets visible in the selected categories, ranked by total magnitude.
    let selected_cat_set: HashSet<&str> = categories.iter().map(String::as_str).collect();
    let split_measure_count = measures.iter().filter(|m| m.split_by_legend).count();
    let legend_buckets: Vec<String> = if split_measure_count > 0 {
        let mut legend_totals: HashMap<String, f64> = HashMap::new();
        for ((mi, cat, leg), val) in &split_values {
            if !selected_cat_set.contains(cat.as_str()) {
                continue;
            }
            let entry = legend_totals.entry(leg.clone()).or_insert(0.0);
            if *mi == 0 || split_measure_count == 1 {
                *entry += val.unwrap_or(0.0).abs();
            }
        }
        let mut buckets: Vec<(String, f64)> = legend_totals.into_iter().collect();
        buckets.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(Ordering::Equal)
                .then_with(|| cmp_category_str(&a.0, &b.0, SortDirection::Asc))
        });
        buckets.truncate(MAX_LEGEND_SERIES);
        buckets.into_iter().map(|(l, _)| l).collect()
    } else {
        Vec::new()
    };

    let mut series: Vec<ChartSeries> = Vec::new();
    for m in &measures {
        if m.split_by_legend {
            for leg in &legend_buckets {
                let values: Vec<Option<f64>> = categories
                    .iter()
                    .map(|cat| {
                        split_values
                            .get(&(m.index, cat.clone(), leg.clone()))
                            .copied()
                            .flatten()
                    })
                    .collect();
                let name = if split_measure_count == 1 {
                    leg.clone()
                } else {
                    format!("{leg} · {}", m.label)
                };
                series.push(ChartSeries {
                    name,
                    legend_value: Some(leg.clone()),
                    render_as: m.render_as.to_string(),
                    y_axis_index: m.y_axis_index,
                    values,
                });
            }
        } else {
            let values: Vec<Option<f64>> = categories
                .iter()
                .map(|cat| flat_values.get(&(m.index, cat.clone())).copied().flatten())
                .collect();
            series.push(ChartSeries {
                name: m.label.clone(),
                legend_value: None,
                render_as: m.render_as.to_string(),
                y_axis_index: m.y_axis_index,
                values,
            });
        }
    }

    Ok(VisualData::SeriesChart {
        dimension_label,
        legend_label,
        value_labels,
        secondary_value_labels,
        categories,
        series,
        applied_filter_count: applied_filter_indices.len(),
    })
}

fn execute_kpi_card_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    config: &VisualConfig,
) -> Result<VisualData, CoreError> {
    let VisualConfig::KpiCard {
        value_field,
        aggregation,
        format,
        decimals,
        prefix,
        suffix,
    } = config
    else {
        unreachable!("execute_kpi_card_visual requires VisualConfig::KpiCard");
    };

    let Some(val_ref) = value_field.as_ref().filter(|f| f.is_non_empty()) else {
        return Ok(VisualData::Incomplete {
            message: "Bind a Value field to display a headline KPI Measure.".into(),
        });
    };

    let (val_ds, val_col) = resolve_field_ref(datasets, val_ref)?;
    validate_aggregation(val_col, *aggregation)?;

    let plan = build_join_plan(
        datasets,
        relationships,
        &[val_ref.dataset_id.as_str()],
        Some(val_ref.dataset_id.as_str()),
    )?;
    let from_sql = plan.from_and_joins_sql();
    let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);
    let val_expr = plan.qualified_column(&val_ref.dataset_id, &val_col.name)?;
    let sql = format!(
        "SELECT CAST({}({val_expr}) AS DOUBLE), COUNT(*) FROM {from_sql}{}",
        aggregation.sql_fn(),
        filter_clause.where_sql
    );

    let (value, count_i64): (Option<f64>, i64) = conn.query_row(
        &sql,
        params_from_iter(filter_clause.params.iter()),
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(VisualData::KpiCard {
        value_label: format_value_label(val_ds, val_col, *aggregation, true),
        value,
        record_count: usize::try_from(count_i64).unwrap_or(0),
        format: *format,
        decimals: *decimals,
        prefix: prefix.clone(),
        suffix: suffix.clone(),
        applied_filter_count: filter_clause.applied_count,
    })
}

fn execute_scatter_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    config: &VisualConfig,
) -> Result<VisualData, CoreError> {
    let VisualConfig::Scatter {
        detail,
        legend,
        x_field,
        y_field,
        size_field,
        limit,
    } = config
    else {
        unreachable!("execute_scatter_visual requires VisualConfig::Scatter");
    };

    let (Some(x_vf), Some(y_vf)) = (
        x_field.as_ref().filter(|v| v.is_non_empty()),
        y_field.as_ref().filter(|v| v.is_non_empty()),
    ) else {
        return Ok(VisualData::Incomplete {
            message: "Bind both an X-Axis and a Y-Axis field to render this Scatter Visual.".into(),
        });
    };
    let size_vf = size_field.as_ref().filter(|v| v.is_non_empty());
    let detail_ref = detail.as_ref().filter(|f| f.is_non_empty());
    let legend_ref = legend.as_ref().filter(|f| f.is_non_empty());

    let limit = (*limit).clamp(1, 1000);

    let (x_ds, x_col) = resolve_field_ref(datasets, &x_vf.field)?;
    let (y_ds, y_col) = resolve_field_ref(datasets, &y_vf.field)?;
    let resolved_size = match size_vf {
        Some(svf) => Some((svf, resolve_field_ref(datasets, &svf.field)?)),
        None => None,
    };
    let resolved_detail = match detail_ref {
        Some(d) => Some((d, resolve_field_ref(datasets, d)?)),
        None => None,
    };
    let resolved_legend = match legend_ref {
        Some(l) => Some((l, resolve_field_ref(datasets, l)?)),
        None => None,
    };

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    distinct_datasets.insert(x_ds.id.as_str());
    distinct_datasets.insert(y_ds.id.as_str());
    if let Some((_, (sds, _))) = resolved_size {
        distinct_datasets.insert(sds.id.as_str());
    }
    if let Some((_, (dds, _))) = resolved_detail {
        distinct_datasets.insert(dds.id.as_str());
    }
    if let Some((_, (lds, _))) = resolved_legend {
        distinct_datasets.insert(lds.id.as_str());
    }
    let multi_dataset = distinct_datasets.len() > 1;

    let detail_label =
        resolved_detail.map(|(_, (dds, dcol))| format_field_label(dds, dcol, multi_dataset));
    let legend_label =
        resolved_legend.map(|(_, (lds, lcol))| format_field_label(lds, lcol, multi_dataset));

    if let Some((dref, (_, dcol))) = resolved_detail {
        // Grouped scatter / bubble mode: supports multi-grain cross-Dataset measures per Detail entity!
        validate_aggregation(x_col, x_vf.aggregation)?;
        validate_aggregation(y_col, y_vf.aggregation)?;
        if let Some((svf, (_, scol))) = resolved_size {
            validate_aggregation(scol, svf.aggregation)?;
        }

        let x_label = format_value_label(x_ds, x_col, x_vf.aggregation, multi_dataset);
        let y_label = format_value_label(y_ds, y_col, y_vf.aggregation, multi_dataset);
        let size_label = resolved_size
            .map(|(svf, (sds, scol))| format_value_label(sds, scol, svf.aggregation, multi_dataset));

        // 0 = X, 1 = Y, 2 = Size
        let mut slot_measures: Vec<(usize, &ValueField, &DatasetColumn)> =
            vec![(0, x_vf, x_col), (1, y_vf, y_col)];
        if let Some((svf, (_, scol))) = resolved_size {
            slot_measures.push((2, svf, scol));
        }

        let mut grain_order: Vec<&str> = Vec::new();
        let mut grains: HashMap<&str, Vec<usize>> = HashMap::new();
        for (pos, (_, vf, _)) in slot_measures.iter().enumerate() {
            let gid = vf.field.dataset_id.as_str();
            if !grains.contains_key(gid) {
                grain_order.push(gid);
            }
            grains.entry(gid).or_default().push(pos);
        }

        // Key: (detail_val, legend_val_opt) -> [x, y, size]
        let mut point_map: HashMap<(String, Option<String>), [Option<f64>; 3]> = HashMap::new();
        let mut applied_filter_indices: HashSet<usize> = HashSet::new();

        for grain_id in grain_order {
            let positions = &grains[grain_id];
            let mut req_ds = vec![grain_id, dref.dataset_id.as_str()];
            if let Some((lref, _)) = resolved_legend {
                req_ds.push(lref.dataset_id.as_str());
            }
            let plan = build_join_plan(datasets, relationships, &req_ds, Some(grain_id))?;
            let from_sql = plan.from_and_joins_sql();
            let filter_clause =
                build_filter_clause(datasets, relationships, &plan, filters, visual_id);
            for idx in &filter_clause.applied_indices {
                applied_filter_indices.insert(*idx);
            }

            let d_expr = plan.qualified_column(&dref.dataset_id, &dcol.name)?;
            let mut agg_exprs = Vec::with_capacity(positions.len());
            for &pos in positions {
                let (_, vf, col) = slot_measures[pos];
                let vexpr = plan.qualified_column(&vf.field.dataset_id, &col.name)?;
                agg_exprs.push(format!("CAST({}({vexpr}) AS DOUBLE)", vf.aggregation.sql_fn()));
            }

            if let Some((lref, (_, lcol))) = resolved_legend {
                let l_expr = plan.qualified_column(&lref.dataset_id, &lcol.name)?;
                let sql = format!(
                    "SELECT COALESCE(CAST({d_expr} AS VARCHAR), '(Blank)'), \
                            COALESCE(CAST({l_expr} AS VARCHAR), '(Blank)'), \
                            {} \
                     FROM {from_sql}{} \
                     GROUP BY 1, 2",
                    agg_exprs.join(", "),
                    filter_clause.where_sql
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
                while let Some(row) = cursor.next()? {
                    let d_val: String = row.get(0)?;
                    let l_val: String = row.get(1)?;
                    let entry = point_map.entry((d_val, Some(l_val))).or_insert([None; 3]);
                    for (offset_idx, &pos) in positions.iter().enumerate() {
                        let slot = slot_measures[pos].0;
                        entry[slot] = row.get(offset_idx + 2)?;
                    }
                }
            } else {
                let sql = format!(
                    "SELECT COALESCE(CAST({d_expr} AS VARCHAR), '(Blank)'), {} \
                     FROM {from_sql}{} \
                     GROUP BY 1",
                    agg_exprs.join(", "),
                    filter_clause.where_sql
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
                while let Some(row) = cursor.next()? {
                    let d_val: String = row.get(0)?;
                    let entry = point_map.entry((d_val, None)).or_insert([None; 3]);
                    for (offset_idx, &pos) in positions.iter().enumerate() {
                        let slot = slot_measures[pos].0;
                        entry[slot] = row.get(offset_idx + 1)?;
                    }
                }
            }
        }

        let x_is_count = x_vf.aggregation == Aggregation::Count;
        let y_is_count = y_vf.aggregation == Aggregation::Count;
        let size_is_count = resolved_size
            .map(|(svf, _)| svf.aggregation == Aggregation::Count)
            .unwrap_or(false);

        let mut flat_points: Vec<(Option<String>, ScatterPoint)> = point_map
            .into_iter()
            .filter_map(|((d_val, l_val), [x, y, size])| {
                let xv = x.or(if x_is_count { Some(0.0) } else { None })?;
                let yv = y.or(if y_is_count { Some(0.0) } else { None })?;
                if !xv.is_finite() || !yv.is_finite() {
                    return None;
                }
                let sv = size
                    .or(if size_is_count { Some(0.0) } else { None })
                    .filter(|v| v.is_finite());
                Some((
                    l_val,
                    ScatterPoint {
                        label: Some(d_val),
                        x: xv,
                        y: yv,
                        size: sv,
                    },
                ))
            })
            .collect();

        flat_points.sort_by(|a, b| {
            cmp_opt_f64_nulls_last(a.1.size, b.1.size, SortDirection::Desc)
                .then_with(|| b.1.y.partial_cmp(&a.1.y).unwrap_or(Ordering::Equal))
                .then_with(|| a.1.label.cmp(&b.1.label))
        });
        flat_points.truncate(limit);

        let series = group_scatter_points_into_series(
            flat_points,
            resolved_legend.is_some(),
            &format!("{y_label} vs {x_label}"),
        );

        return Ok(VisualData::Scatter {
            x_label,
            y_label,
            size_label,
            detail_label,
            legend_label,
            series,
            applied_filter_count: applied_filter_indices.len(),
        });
    }

    // Row-level scatter mode (no Detail grouping): plot individual numeric rows.
    validate_numeric_column(x_col, "Scatter X-Axis")?;
    validate_numeric_column(y_col, "Scatter Y-Axis")?;
    if let Some((_, (_, scol))) = resolved_size {
        validate_numeric_column(scol, "Scatter Size")?;
    }

    let x_label = format_field_label(x_ds, x_col, multi_dataset);
    let y_label = format_field_label(y_ds, y_col, multi_dataset);
    let size_label =
        resolved_size.map(|(_, (sds, scol))| format_field_label(sds, scol, multi_dataset));

    let mut req_ds = vec![x_ds.id.as_str(), y_ds.id.as_str()];
    if let Some((_, (sds, _))) = resolved_size {
        req_ds.push(sds.id.as_str());
    }
    if let Some((_, (lds, _))) = resolved_legend {
        req_ds.push(lds.id.as_str());
    }
    let plan = build_join_plan(datasets, relationships, &req_ds, None)?;
    let from_sql = plan.from_and_joins_sql();
    let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);

    let x_expr = plan.qualified_column(&x_vf.field.dataset_id, &x_col.name)?;
    let y_expr = plan.qualified_column(&y_vf.field.dataset_id, &y_col.name)?;
    let size_expr = match resolved_size {
        Some((svf, (_, scol))) => format!(
            "CAST({} AS DOUBLE)",
            plan.qualified_column(&svf.field.dataset_id, &scol.name)?
        ),
        None => "CAST(NULL AS DOUBLE)".to_string(),
    };
    let legend_expr = match resolved_legend {
        Some((lref, (_, lcol))) => format!(
            "COALESCE(CAST({} AS VARCHAR), '(Blank)')",
            plan.qualified_column(&lref.dataset_id, &lcol.name)?
        ),
        None => "CAST(NULL AS VARCHAR)".to_string(),
    };

    let non_null_cond = format!("{x_expr} IS NOT NULL AND {y_expr} IS NOT NULL");
    let full_where = if filter_clause.where_sql.is_empty() {
        format!(" WHERE {non_null_cond}")
    } else {
        format!("{} AND {non_null_cond}", filter_clause.where_sql)
    };

    let order_clause = if resolved_size.is_some() {
        " ORDER BY 3 DESC NULLS LAST, 2 DESC, 1 DESC"
    } else {
        " ORDER BY 2 DESC, 1 DESC"
    };

    let sql = format!(
        "SELECT CAST({x_expr} AS DOUBLE), CAST({y_expr} AS DOUBLE), {size_expr}, {legend_expr} \
         FROM {from_sql}{full_where}{order_clause} \
         LIMIT {limit}"
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
    let mut flat_points = Vec::new();
    while let Some(row) = cursor.next()? {
        let x: Option<f64> = row.get(0)?;
        let y: Option<f64> = row.get(1)?;
        let size: Option<f64> = row.get(2)?;
        let leg: Option<String> = row.get(3)?;
        if let (Some(xv), Some(yv)) = (x, y) {
            if xv.is_finite() && yv.is_finite() {
                flat_points.push((
                    leg,
                    ScatterPoint {
                        label: None,
                        x: xv,
                        y: yv,
                        size: size.filter(|v| v.is_finite()),
                    },
                ));
            }
        }
    }

    let series = group_scatter_points_into_series(
        flat_points,
        resolved_legend.is_some(),
        &format!("{y_label} vs {x_label}"),
    );

    Ok(VisualData::Scatter {
        x_label,
        y_label,
        size_label,
        detail_label,
        legend_label,
        series,
        applied_filter_count: filter_clause.applied_count,
    })
}

fn group_scatter_points_into_series(
    points: Vec<(Option<String>, ScatterPoint)>,
    has_legend: bool,
    default_name: &str,
) -> Vec<ScatterSeries> {
    if !has_legend {
        let pts: Vec<ScatterPoint> = points.into_iter().map(|(_, p)| p).collect();
        if pts.is_empty() {
            return Vec::new();
        }
        return vec![ScatterSeries {
            name: default_name.to_string(),
            legend_value: None,
            points: pts,
        }];
    }

    let mut by_legend: HashMap<String, Vec<ScatterPoint>> = HashMap::new();
    for (leg, pt) in points {
        let key = leg.unwrap_or_else(|| "(Blank)".to_string());
        by_legend.entry(key).or_default().push(pt);
    }
    let mut keys: Vec<String> = by_legend.keys().cloned().collect();
    keys.sort_by(|a, b| {
        by_legend[b]
            .len()
            .cmp(&by_legend[a].len())
            .then_with(|| cmp_category_str(a, b, SortDirection::Asc))
    });
    keys.truncate(MAX_LEGEND_SERIES);

    keys.into_iter()
        .map(|k| {
            let pts = by_legend.remove(&k).unwrap_or_default();
            ScatterSeries {
                name: k.clone(),
                legend_value: Some(k),
                points: pts,
            }
        })
        .collect()
}

fn execute_matrix_visual(
    conn: &Connection,
    visual_id: &str,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    filters: &[CrossFilter],
    config: &VisualConfig,
) -> Result<VisualData, CoreError> {
    let VisualConfig::Matrix {
        rows,
        columns,
        values,
        sort_direction,
        row_limit,
        column_limit,
        show_row_totals,
        show_column_totals,
    } = config
    else {
        unreachable!("execute_matrix_visual requires VisualConfig::Matrix");
    };

    let valid_rows: Vec<&FieldRef> = rows.iter().filter(|f| f.is_non_empty()).collect();
    let valid_cols: Vec<&FieldRef> = columns.iter().filter(|f| f.is_non_empty()).collect();
    let valid_vals: Vec<&ValueField> = values.iter().filter(|v| v.is_non_empty()).collect();

    if valid_vals.is_empty() || (valid_rows.is_empty() && valid_cols.is_empty()) {
        return Ok(VisualData::Incomplete {
            message:
                "Bind at least one Row or Column field and one Value field to render this Matrix Visual."
                    .into(),
        });
    }

    let row_limit = (*row_limit).clamp(1, 500);
    let col_limit = (*column_limit).clamp(1, 50);

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    let mut resolved_rows = Vec::with_capacity(valid_rows.len());
    for &r in &valid_rows {
        let (ds, col) = resolve_field_ref(datasets, r)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_rows.push((r, ds, col));
    }
    let mut resolved_cols = Vec::with_capacity(valid_cols.len());
    for &c in &valid_cols {
        let (ds, col) = resolve_field_ref(datasets, c)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_cols.push((c, ds, col));
    }
    let mut resolved_vals = Vec::with_capacity(valid_vals.len());
    for &vf in &valid_vals {
        let (ds, col) = resolve_field_ref(datasets, &vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_vals.push((vf, ds, col));
    }

    let multi_dataset = distinct_datasets.len() > 1;
    let row_labels: Vec<String> = resolved_rows
        .iter()
        .map(|(_, ds, col)| format_field_label(ds, col, multi_dataset))
        .collect();
    let column_labels: Vec<String> = resolved_cols
        .iter()
        .map(|(_, ds, col)| format_field_label(ds, col, multi_dataset))
        .collect();
    let value_specs: Vec<MatrixValueSpec> = resolved_vals
        .iter()
        .map(|(vf, ds, col)| MatrixValueSpec {
            label: format_value_label(ds, col, vf.aggregation, multi_dataset),
            field: vf.field.clone(),
            aggregation: vf.aggregation,
        })
        .collect();

    let n_rows = resolved_rows.len();
    let n_cols = resolved_cols.len();
    let n_vals = resolved_vals.len();

    // Partition values by grain Dataset so cross-fact Matrix queries never double-count.
    let mut grain_order: Vec<&str> = Vec::new();
    let mut grains: HashMap<&str, Vec<usize>> = HashMap::new();
    for (vi, (vf, _, _)) in resolved_vals.iter().enumerate() {
        let gid = vf.field.dataset_id.as_str();
        if !grains.contains_key(gid) {
            grain_order.push(gid);
        }
        grains.entry(gid).or_default().push(vi);
    }

    let mut cells_map: HashMap<(Vec<String>, Vec<String>), Vec<Option<f64>>> = HashMap::new();
    let mut row_totals_map: HashMap<Vec<String>, Vec<Option<f64>>> = HashMap::new();
    let mut col_totals_map: HashMap<Vec<String>, Vec<Option<f64>>> = HashMap::new();
    let mut grand_totals: Vec<Option<f64>> = vec![None; n_vals];
    let mut applied_filter_indices: HashSet<usize> = HashSet::new();

    for grain_id in grain_order {
        let val_indices = &grains[grain_id];
        let mut req_ds: Vec<&str> = vec![grain_id];
        for (r, _, _) in &resolved_rows {
            req_ds.push(r.dataset_id.as_str());
        }
        for (c, _, _) in &resolved_cols {
            req_ds.push(c.dataset_id.as_str());
        }

        let plan = build_join_plan(datasets, relationships, &req_ds, Some(grain_id))?;
        let from_sql = plan.from_and_joins_sql();
        let filter_clause = build_filter_clause(datasets, relationships, &plan, filters, visual_id);
        for idx in &filter_clause.applied_indices {
            applied_filter_indices.insert(*idx);
        }

        let mut row_exprs = Vec::with_capacity(n_rows);
        for (r, _, col) in &resolved_rows {
            let q = plan.qualified_column(&r.dataset_id, &col.name)?;
            row_exprs.push(format!("COALESCE(CAST({q} AS VARCHAR), '(Blank)')"));
        }
        let mut col_exprs = Vec::with_capacity(n_cols);
        for (c, _, col) in &resolved_cols {
            let q = plan.qualified_column(&c.dataset_id, &col.name)?;
            col_exprs.push(format!("COALESCE(CAST({q} AS VARCHAR), '(Blank)')"));
        }
        let mut agg_exprs = Vec::with_capacity(val_indices.len());
        for &vi in val_indices {
            let (vf, _, col) = resolved_vals[vi];
            let q = plan.qualified_column(&vf.field.dataset_id, &col.name)?;
            agg_exprs.push(format!("CAST({}({q}) AS DOUBLE)", vf.aggregation.sql_fn()));
        }

        // 1. Cells query (GROUP BY rows..., cols...)
        let mut key_exprs = Vec::with_capacity(n_rows + n_cols);
        key_exprs.extend(row_exprs.iter().cloned());
        key_exprs.extend(col_exprs.iter().cloned());
        let group_ordinals: Vec<String> = (1..=key_exprs.len()).map(|i| i.to_string()).collect();

        let cells_sql = format!(
            "SELECT {}, {} FROM {from_sql}{} GROUP BY {}",
            key_exprs.join(", "),
            agg_exprs.join(", "),
            filter_clause.where_sql,
            group_ordinals.join(", ")
        );
        let mut stmt = conn.prepare(&cells_sql)?;
        let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
        while let Some(row) = cursor.next()? {
            let mut r_key = Vec::with_capacity(n_rows);
            for i in 0..n_rows {
                r_key.push(row.get::<_, String>(i)?);
            }
            let mut c_key = Vec::with_capacity(n_cols);
            for i in 0..n_cols {
                c_key.push(row.get::<_, String>(n_rows + i)?);
            }
            let entry = cells_map
                .entry((r_key.clone(), c_key.clone()))
                .or_insert_with(|| vec![None; n_vals]);
            for (pos, &vi) in val_indices.iter().enumerate() {
                let v: Option<f64> = row.get(n_rows + n_cols + pos)?;
                entry[vi] = v;
            }
            if n_cols == 0 {
                let r_entry = row_totals_map
                    .entry(r_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for &vi in val_indices {
                    r_entry[vi] = entry[vi];
                }
            }
            if n_rows == 0 {
                let c_entry = col_totals_map
                    .entry(c_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for &vi in val_indices {
                    c_entry[vi] = entry[vi];
                }
            }
        }

        // 2. Exact row totals (needed for ranking rows and/or show_row_totals when both rows & cols exist)
        if n_rows > 0 && n_cols > 0 {
            let r_ordinals: Vec<String> = (1..=n_rows).map(|i| i.to_string()).collect();
            let row_tot_sql = format!(
                "SELECT {}, {} FROM {from_sql}{} GROUP BY {}",
                row_exprs.join(", "),
                agg_exprs.join(", "),
                filter_clause.where_sql,
                r_ordinals.join(", ")
            );
            let mut r_stmt = conn.prepare(&row_tot_sql)?;
            let mut r_cursor = r_stmt.query(params_from_iter(filter_clause.params.iter()))?;
            while let Some(row) = r_cursor.next()? {
                let mut r_key = Vec::with_capacity(n_rows);
                for i in 0..n_rows {
                    r_key.push(row.get::<_, String>(i)?);
                }
                let entry = row_totals_map
                    .entry(r_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for (pos, &vi) in val_indices.iter().enumerate() {
                    entry[vi] = row.get(n_rows + pos)?;
                }
            }

            // 3. Exact column totals
            let c_ordinals: Vec<String> = (1..=n_cols).map(|i| i.to_string()).collect();
            let col_tot_sql = format!(
                "SELECT {}, {} FROM {from_sql}{} GROUP BY {}",
                col_exprs.join(", "),
                agg_exprs.join(", "),
                filter_clause.where_sql,
                c_ordinals.join(", ")
            );
            let mut c_stmt = conn.prepare(&col_tot_sql)?;
            let mut c_cursor = c_stmt.query(params_from_iter(filter_clause.params.iter()))?;
            while let Some(row) = c_cursor.next()? {
                let mut c_key = Vec::with_capacity(n_cols);
                for i in 0..n_cols {
                    c_key.push(row.get::<_, String>(i)?);
                }
                let entry = col_totals_map
                    .entry(c_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for (pos, &vi) in val_indices.iter().enumerate() {
                    entry[vi] = row.get(n_cols + pos)?;
                }
            }
        }

        // 4. Exact grand totals
        let grand_sql = format!(
            "SELECT {} FROM {from_sql}{}",
            agg_exprs.join(", "),
            filter_clause.where_sql
        );
        let mut g_stmt = conn.prepare(&grand_sql)?;
        let mut g_cursor = g_stmt.query(params_from_iter(filter_clause.params.iter()))?;
        if let Some(row) = g_cursor.next()? {
            for (pos, &vi) in val_indices.iter().enumerate() {
                grand_totals[vi] = row.get(pos)?;
            }
        }
    }

    // Order and limit column keys
    let total_column_groups = if n_cols > 0 { col_totals_map.len() } else { 0 };
    let column_keys: Vec<Vec<String>> = if n_cols > 0 {
        let mut cols_vec: Vec<Vec<String>> = col_totals_map.keys().cloned().collect();
        if cols_vec.len() > col_limit {
            cols_vec.sort_by(|a, b| {
                let ta = col_totals_map.get(a).and_then(|v| v[0]);
                let tb = col_totals_map.get(b).and_then(|v| v[0]);
                cmp_opt_f64_nulls_last(ta, tb, SortDirection::Desc)
                    .then_with(|| cmp_key_tuple(a, b, SortDirection::Asc))
            });
            cols_vec.truncate(col_limit);
        }
        cols_vec.sort_by(|a, b| cmp_key_tuple(a, b, SortDirection::Asc));
        cols_vec
    } else {
        Vec::new()
    };

    // Order and limit row keys
    let total_row_groups = if n_rows > 0 {
        row_totals_map.len()
    } else if cells_map.is_empty() {
        0
    } else {
        1
    };
    let ordered_row_keys: Vec<Vec<String>> = if n_rows > 0 {
        let mut rows_vec: Vec<Vec<String>> = row_totals_map.keys().cloned().collect();
        rows_vec.sort_by(|a, b| {
            let ta = row_totals_map.get(a).and_then(|v| v[0]);
            let tb = row_totals_map.get(b).and_then(|v| v[0]);
            cmp_opt_f64_nulls_last(ta, tb, *sort_direction)
                .then_with(|| cmp_key_tuple(a, b, SortDirection::Asc))
        });
        rows_vec.truncate(row_limit);
        rows_vec
    } else if cells_map.is_empty() {
        Vec::new()
    } else {
        vec![Vec::new()]
    };

    let matrix_rows: Vec<MatrixRow> = ordered_row_keys
        .into_iter()
        .map(|r_key| {
            let cells = if n_cols > 0 {
                column_keys
                    .iter()
                    .map(|c_key| {
                        cells_map
                            .get(&(r_key.clone(), c_key.clone()))
                            .cloned()
                            .unwrap_or_else(|| vec![None; n_vals])
                    })
                    .collect()
            } else {
                vec![cells_map
                    .get(&(r_key.clone(), Vec::new()))
                    .cloned()
                    .unwrap_or_else(|| vec![None; n_vals])]
            };
            let row_totals = if n_rows > 0 {
                row_totals_map
                    .get(&r_key)
                    .cloned()
                    .unwrap_or_else(|| vec![None; n_vals])
            } else {
                grand_totals.clone()
            };
            MatrixRow {
                row_keys: r_key,
                cells,
                row_totals,
            }
        })
        .collect();

    let column_totals: Vec<Vec<Option<f64>>> = if n_cols > 0 {
        column_keys
            .iter()
            .map(|c_key| {
                col_totals_map
                    .get(c_key)
                    .cloned()
                    .unwrap_or_else(|| vec![None; n_vals])
            })
            .collect()
    } else {
        vec![grand_totals.clone()]
    };

    Ok(VisualData::Matrix {
        row_labels,
        column_labels,
        value_specs,
        column_keys,
        rows: matrix_rows,
        column_totals,
        grand_totals,
        total_row_groups,
        total_column_groups,
        show_row_totals: *show_row_totals,
        show_column_totals: *show_column_totals,
        applied_filter_count: applied_filter_indices.len(),
    })
}

pub fn compute_visual_schema_drift_warnings(
    reports: &[Report],
    datasets: &HashMap<String, DatasetSummary>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();

    for report in reports {
        for page in &report.pages {
            for visual in &page.visuals {
                let mut warned_missing_datasets: HashSet<&str> = HashSet::new();
                for field in visual.config.referenced_fields() {
                    match datasets.get(&field.dataset_id) {
                        None => {
                            if warned_missing_datasets.insert(field.dataset_id.as_str()) {
                                warnings.push(SchemaDriftWarning {
                                    target_kind: BrokenReferenceKind::Visual,
                                    target_id: visual.id.clone(),
                                    dataset_id: field.dataset_id.clone(),
                                    dataset_name: field.dataset_id.clone(),
                                    missing_column: String::new(),
                                    message: format!(
                                        "Visual `{}` references missing Dataset `{}`",
                                        visual.title, field.dataset_id
                                    ),
                                });
                            }
                        }
                        Some(ds) => {
                            let exists = ds
                                .columns
                                .iter()
                                .any(|c| c.name.eq_ignore_ascii_case(&field.column));
                            if !exists {
                                warnings.push(SchemaDriftWarning {
                                    target_kind: BrokenReferenceKind::Visual,
                                    target_id: visual.id.clone(),
                                    dataset_id: ds.id.clone(),
                                    dataset_name: ds.name.clone(),
                                    missing_column: field.column.clone(),
                                    message: format!(
                                        "Column `{}` used by Visual `{}` is missing on Dataset `{}` after refresh",
                                        field.column, visual.title, ds.name
                                    ),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    warnings
}
