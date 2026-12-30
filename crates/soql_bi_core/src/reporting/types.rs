use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::CoreError;

pub const DEFAULT_TABLE_PAGE_SIZE: usize = 50;
pub const DEFAULT_BAR_CHART_LIMIT: usize = 25;
pub const DEFAULT_SCATTER_LIMIT: usize = 200;
pub const DEFAULT_MATRIX_ROW_LIMIT: usize = 100;
pub const DEFAULT_MATRIX_COL_LIMIT: usize = 25;
pub const MAX_TOP_N_COUNT: usize = 500;
pub(super) const MAX_LEGEND_SERIES: usize = 25;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FiscalYearNaming {
    /// Salesforce default: fiscal year is named for the calendar year in which it ends
    /// (e.g., Feb 2026 – Jan 2027 is `FY2027`).
    #[default]
    EndingYear,
    /// Fiscal year is named for the calendar year in which it starts
    /// (e.g., Feb 2026 – Jan 2027 is `FY2026`).
    StartingYear,
}

fn default_fiscal_start_month() -> u8 {
    1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiscalCalendar {
    /// 1-indexed calendar month (1 = January .. 12 = December) in which the fiscal year begins.
    #[serde(default = "default_fiscal_start_month")]
    pub start_month: u8,
    #[serde(default)]
    pub year_naming: FiscalYearNaming,
}

impl Default for FiscalCalendar {
    fn default() -> Self {
        Self {
            start_month: 1,
            year_naming: FiscalYearNaming::EndingYear,
        }
    }
}

impl FiscalCalendar {
    pub fn new(start_month: u8, year_naming: FiscalYearNaming) -> Result<Self, CoreError> {
        Self {
            start_month,
            year_naming,
        }
        .validated()
    }

    pub fn validated(self) -> Result<Self, CoreError> {
        if !(1..=12).contains(&self.start_month) {
            return Err(CoreError::InvalidFiscalCalendar(format!(
                "fiscal start month must be between 1 and 12, got {}",
                self.start_month
            )));
        }
        // January-start fiscal years always match the calendar year; normalize naming so default
        // calendar Workbooks serialize identically and omit `fiscalCalendar` cleanly.
        let year_naming = if self.start_month == 1 {
            FiscalYearNaming::EndingYear
        } else {
            self.year_naming
        };
        Ok(Self {
            start_month: self.start_month,
            year_naming,
        })
    }

    pub fn is_default(&self) -> bool {
        self.start_month == 1
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DateGranularity {
    Year,
    Quarter,
    Month,
    Week,
    Day,
    FiscalYear,
    FiscalQuarter,
}

impl DateGranularity {
    pub fn label(self) -> &'static str {
        match self {
            Self::Year => "Year",
            Self::Quarter => "Quarter",
            Self::Month => "Month",
            Self::Week => "Week",
            Self::Day => "Day",
            Self::FiscalYear => "Fiscal Year",
            Self::FiscalQuarter => "Fiscal Quarter",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldRef {
    pub dataset_id: String,
    pub column: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_granularity: Option<DateGranularity>,
}

impl FieldRef {
    pub fn new(dataset_id: impl Into<String>, column: impl Into<String>) -> Self {
        Self {
            dataset_id: dataset_id.into(),
            column: column.into(),
            date_granularity: None,
        }
    }

    pub fn with_granularity(mut self, granularity: DateGranularity) -> Self {
        self.date_granularity = Some(granularity);
        self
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
    #[serde(default)]
    pub field: FieldRef,
    #[serde(default)]
    pub aggregation: Aggregation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measure_id: Option<String>,
}

impl ValueField {
    pub fn new(field: FieldRef, aggregation: Aggregation) -> Self {
        Self {
            field,
            aggregation,
            measure_id: None,
        }
    }

    pub fn new_measure(measure_id: impl Into<String>) -> Self {
        Self {
            field: FieldRef::default(),
            aggregation: Aggregation::Sum,
            measure_id: Some(measure_id.into()),
        }
    }

    pub fn measure_id_str(&self) -> Option<&str> {
        self.measure_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }

    pub fn is_non_empty(&self) -> bool {
        self.measure_id_str().is_some() || self.field.is_non_empty()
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
    /// Height in grid rows (clamped to 1..=3).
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
            row_span: self.row_span.clamp(1, 3),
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        measure_id: Option<String>,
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

fn is_true(value: &bool) -> bool {
    *value
}

/// Exhaustive borrowed view over `VisualConfig`, collapsing the 6 cartesian variants and
/// 4 distribution variants into single arms without changing the v1 enum struct-variant
/// wire schema or needing `unreachable!()` catch-all arms.
pub(super) enum VisualConfigView<'a> {
    Table {
        columns: &'a [FieldRef],
        sort_by: Option<&'a FieldRef>,
        sort_direction: SortDirection,
        page_size: usize,
        show_totals: bool,
    },
    BarChart {
        dimension: Option<&'a FieldRef>,
        value_field: Option<&'a FieldRef>,
        measure_id: Option<&'a str>,
        aggregation: Aggregation,
        sort_direction: SortDirection,
        limit: usize,
    },
    Cartesian {
        dimension: Option<&'a FieldRef>,
        legend: Option<&'a FieldRef>,
        values: &'a [ValueField],
        sort_by: ChartSortBy,
        sort_direction: SortDirection,
        limit: usize,
        is_line_default: bool,
    },
    Combo {
        dimension: Option<&'a FieldRef>,
        legend: Option<&'a FieldRef>,
        column_values: &'a [ValueField],
        line_values: &'a [ValueField],
        sort_by: ChartSortBy,
        sort_direction: SortDirection,
        limit: usize,
    },
    KpiCard {
        value_field: Option<&'a FieldRef>,
        measure_id: Option<&'a str>,
        aggregation: Aggregation,
        format: NumberFormat,
        decimals: Option<u8>,
        prefix: Option<&'a str>,
        suffix: Option<&'a str>,
    },
    Distribution {
        dimension: Option<&'a FieldRef>,
        legend: Option<&'a FieldRef>,
        value_field: Option<&'a FieldRef>,
        measure_id: Option<&'a str>,
        aggregation: Aggregation,
        sort_direction: SortDirection,
        limit: usize,
        is_treemap: bool,
    },
    Scatter {
        detail: Option<&'a FieldRef>,
        legend: Option<&'a FieldRef>,
        x_field: Option<&'a ValueField>,
        y_field: Option<&'a ValueField>,
        size_field: Option<&'a ValueField>,
        limit: usize,
    },
    Matrix {
        rows: &'a [FieldRef],
        columns: &'a [FieldRef],
        values: &'a [ValueField],
        sort_direction: SortDirection,
        row_limit: usize,
        column_limit: usize,
        show_row_totals: bool,
        show_column_totals: bool,
    },
}

impl VisualConfig {
    pub(super) fn as_view(&self) -> VisualConfigView<'_> {
        match self {
            Self::Table {
                columns,
                sort_by,
                sort_direction,
                page_size,
                show_totals,
            } => VisualConfigView::Table {
                columns,
                sort_by: sort_by.as_ref(),
                sort_direction: *sort_direction,
                page_size: *page_size,
                show_totals: *show_totals,
            },
            Self::BarChart {
                dimension,
                value_field,
                measure_id,
                aggregation,
                sort_direction,
                limit,
            } => VisualConfigView::BarChart {
                dimension: dimension.as_ref(),
                value_field: value_field.as_ref(),
                measure_id: measure_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                aggregation: *aggregation,
                sort_direction: *sort_direction,
                limit: *limit,
            },
            Self::ClusteredColumn {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            }
            | Self::StackedColumn {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            }
            | Self::ClusteredBar {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            }
            | Self::StackedBar {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            } => VisualConfigView::Cartesian {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                values,
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
                is_line_default: false,
            },
            Self::Line {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            }
            | Self::Area {
                dimension,
                legend,
                values,
                sort_by,
                sort_direction,
                limit,
            } => VisualConfigView::Cartesian {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                values,
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
                is_line_default: true,
            },
            Self::Combo {
                dimension,
                legend,
                column_values,
                line_values,
                sort_by,
                sort_direction,
                limit,
            } => VisualConfigView::Combo {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                column_values,
                line_values,
                sort_by: *sort_by,
                sort_direction: *sort_direction,
                limit: *limit,
            },
            Self::KpiCard {
                value_field,
                measure_id,
                aggregation,
                format,
                decimals,
                prefix,
                suffix,
            } => VisualConfigView::KpiCard {
                value_field: value_field.as_ref(),
                measure_id: measure_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                aggregation: *aggregation,
                format: *format,
                decimals: *decimals,
                prefix: prefix.as_deref(),
                suffix: suffix.as_deref(),
            },
            Self::Pie {
                dimension,
                value_field,
                measure_id,
                aggregation,
                sort_direction,
                limit,
            }
            | Self::Donut {
                dimension,
                value_field,
                measure_id,
                aggregation,
                sort_direction,
                limit,
            }
            | Self::Funnel {
                dimension,
                value_field,
                measure_id,
                aggregation,
                sort_direction,
                limit,
            } => VisualConfigView::Distribution {
                dimension: dimension.as_ref(),
                legend: None,
                value_field: value_field.as_ref(),
                measure_id: measure_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                aggregation: *aggregation,
                sort_direction: *sort_direction,
                limit: *limit,
                is_treemap: false,
            },
            Self::Treemap {
                dimension,
                legend,
                value_field,
                measure_id,
                aggregation,
                sort_direction,
                limit,
            } => VisualConfigView::Distribution {
                dimension: dimension.as_ref(),
                legend: legend.as_ref(),
                value_field: value_field.as_ref(),
                measure_id: measure_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
                aggregation: *aggregation,
                sort_direction: *sort_direction,
                limit: *limit,
                is_treemap: true,
            },
            Self::Scatter {
                detail,
                legend,
                x_field,
                y_field,
                size_field,
                limit,
            } => VisualConfigView::Scatter {
                detail: detail.as_ref(),
                legend: legend.as_ref(),
                x_field: x_field.as_ref(),
                y_field: y_field.as_ref(),
                size_field: size_field.as_ref(),
                limit: *limit,
            },
            Self::Matrix {
                rows,
                columns,
                values,
                sort_direction,
                row_limit,
                column_limit,
                show_row_totals,
                show_column_totals,
            } => VisualConfigView::Matrix {
                rows,
                columns,
                values,
                sort_direction: *sort_direction,
                row_limit: *row_limit,
                column_limit: *column_limit,
                show_row_totals: *show_row_totals,
                show_column_totals: *show_column_totals,
            },
        }
    }

    pub fn has_minimal_bindings(&self) -> bool {
        match self.as_view() {
            VisualConfigView::Table { columns, .. } => columns.iter().any(FieldRef::is_non_empty),
            VisualConfigView::BarChart {
                dimension,
                value_field,
                measure_id,
                ..
            }
            | VisualConfigView::Distribution {
                dimension,
                value_field,
                measure_id,
                ..
            } => {
                dimension.is_some_and(FieldRef::is_non_empty)
                    && (measure_id.is_some() || value_field.is_some_and(FieldRef::is_non_empty))
            }
            VisualConfigView::Cartesian {
                dimension, values, ..
            } => {
                dimension.is_some_and(FieldRef::is_non_empty)
                    && values.iter().any(ValueField::is_non_empty)
            }
            VisualConfigView::Combo {
                dimension,
                column_values,
                line_values,
                ..
            } => {
                dimension.is_some_and(FieldRef::is_non_empty)
                    && (column_values.iter().any(ValueField::is_non_empty)
                        || line_values.iter().any(ValueField::is_non_empty))
            }
            VisualConfigView::KpiCard {
                value_field,
                measure_id,
                ..
            } => measure_id.is_some() || value_field.is_some_and(FieldRef::is_non_empty),
            VisualConfigView::Scatter {
                x_field, y_field, ..
            } => {
                x_field.is_some_and(ValueField::is_non_empty)
                    && y_field.is_some_and(ValueField::is_non_empty)
            }
            VisualConfigView::Matrix {
                rows,
                columns,
                values,
                ..
            } => {
                (rows.iter().any(FieldRef::is_non_empty)
                    || columns.iter().any(FieldRef::is_non_empty))
                    && values.iter().any(ValueField::is_non_empty)
            }
        }
    }

    pub fn referenced_fields(&self) -> Vec<&FieldRef> {
        let mut refs: Vec<&FieldRef> = Vec::new();
        fn push_unique<'a>(refs: &mut Vec<&'a FieldRef>, field: &'a FieldRef) {
            if field.is_non_empty() && !refs.iter().any(|existing| existing.matches(field)) {
                refs.push(field);
            }
        }
        fn push_opt<'a>(refs: &mut Vec<&'a FieldRef>, field: Option<&'a FieldRef>) {
            if let Some(f) = field {
                push_unique(refs, f);
            }
        }
        fn push_values<'a>(refs: &mut Vec<&'a FieldRef>, values: &'a [ValueField]) {
            for v in values {
                if v.measure_id_str().is_none() {
                    push_unique(refs, &v.field);
                }
            }
        }

        match self.as_view() {
            VisualConfigView::Table {
                columns, sort_by, ..
            } => {
                for field in columns {
                    push_unique(&mut refs, field);
                }
                push_opt(&mut refs, sort_by);
            }
            VisualConfigView::BarChart {
                dimension,
                value_field,
                measure_id,
                ..
            } => {
                push_opt(&mut refs, dimension);
                if measure_id.is_none() {
                    push_opt(&mut refs, value_field);
                }
            }
            VisualConfigView::Cartesian {
                dimension,
                legend,
                values,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, legend);
                push_values(&mut refs, values);
            }
            VisualConfigView::Combo {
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
            VisualConfigView::KpiCard {
                value_field,
                measure_id,
                ..
            } => {
                if measure_id.is_none() {
                    push_opt(&mut refs, value_field);
                }
            }
            VisualConfigView::Distribution {
                dimension,
                legend,
                value_field,
                measure_id,
                ..
            } => {
                push_opt(&mut refs, dimension);
                push_opt(&mut refs, legend);
                if measure_id.is_none() {
                    push_opt(&mut refs, value_field);
                }
            }
            VisualConfigView::Scatter {
                detail,
                legend,
                x_field,
                y_field,
                size_field,
                ..
            } => {
                push_opt(&mut refs, detail);
                push_opt(&mut refs, legend);
                push_opt(
                    &mut refs,
                    x_field
                        .filter(|v| v.measure_id_str().is_none())
                        .map(|v| &v.field),
                );
                push_opt(
                    &mut refs,
                    y_field
                        .filter(|v| v.measure_id_str().is_none())
                        .map(|v| &v.field),
                );
                push_opt(
                    &mut refs,
                    size_field
                        .filter(|v| v.measure_id_str().is_none())
                        .map(|v| &v.field),
                );
            }
            VisualConfigView::Matrix {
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

    pub fn referenced_measure_ids(&self) -> Vec<&str> {
        let mut ids: Vec<&str> = Vec::new();
        fn push_unique<'a>(ids: &mut Vec<&'a str>, id: Option<&'a str>) {
            if let Some(m) = id {
                if !m.is_empty() && !ids.contains(&m) {
                    ids.push(m);
                }
            }
        }
        fn push_values<'a>(ids: &mut Vec<&'a str>, values: &'a [ValueField]) {
            for v in values {
                push_unique(ids, v.measure_id_str());
            }
        }

        match self.as_view() {
            VisualConfigView::Table { .. } => {}
            VisualConfigView::BarChart { measure_id, .. }
            | VisualConfigView::KpiCard { measure_id, .. }
            | VisualConfigView::Distribution { measure_id, .. } => {
                push_unique(&mut ids, measure_id);
            }
            VisualConfigView::Cartesian { values, .. }
            | VisualConfigView::Matrix { values, .. } => {
                push_values(&mut ids, values);
            }
            VisualConfigView::Combo {
                column_values,
                line_values,
                ..
            } => {
                push_values(&mut ids, column_values);
                push_values(&mut ids, line_values);
            }
            VisualConfigView::Scatter {
                x_field,
                y_field,
                size_field,
                ..
            } => {
                push_unique(&mut ids, x_field.and_then(ValueField::measure_id_str));
                push_unique(&mut ids, y_field.and_then(ValueField::measure_id_str));
                push_unique(&mut ids, size_field.and_then(ValueField::measure_id_str));
            }
        }
        ids
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TopNDirection {
    #[default]
    Top,
    Bottom,
}

impl TopNDirection {
    pub fn sql_order_keyword(self) -> &'static str {
        match self {
            Self::Top => "DESC",
            Self::Bottom => "ASC",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VisualFilterCondition {
    #[serde(rename_all = "camelCase")]
    Categorical {
        #[serde(default)]
        values: Vec<String>,
        /// When `exclude` is `false`, matches `NULL` (`(Blank)`) rows in addition to `values`.
        /// When `exclude` is `true`, excludes `NULL` (`(Blank)`) rows in addition to `values`.
        #[serde(default)]
        include_null: bool,
        #[serde(default)]
        exclude: bool,
    },
    #[serde(rename_all = "camelCase")]
    NumericRange {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    DateRange {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    TopN {
        #[serde(default)]
        direction: TopNDirection,
        count: usize,
        by: ValueField,
    },
}

impl VisualFilterCondition {
    pub fn is_active(&self) -> bool {
        match self {
            Self::Categorical {
                values,
                include_null,
                ..
            } => !values.is_empty() || *include_null,
            Self::NumericRange { min, max } => {
                min.is_some_and(|v| v.is_finite()) || max.is_some_and(|v| v.is_finite())
            }
            Self::DateRange { start, end } => {
                start.as_deref().is_some_and(|s| !s.trim().is_empty())
                    || end.as_deref().is_some_and(|s| !s.trim().is_empty())
            }
            Self::TopN { count, by, .. } => *count >= 1 && by.is_non_empty(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualFilter {
    #[serde(default)]
    pub id: String,
    pub field: FieldRef,
    pub condition: VisualFilterCondition,
}

impl VisualFilter {
    pub fn is_active(&self) -> bool {
        self.field.is_non_empty() && self.condition.is_active()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Visual {
    pub id: String,
    pub title: String,
    pub layout: GridLayout,
    pub config: VisualConfig,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub filters: Vec<VisualFilter>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisualInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub layout: GridLayout,
    pub config: VisualConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filters: Option<Vec<VisualFilter>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SlicerMode {
    Categorical,
    NumericRange,
    DateRange,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SlicerSelection {
    #[serde(rename_all = "camelCase")]
    Categorical {
        #[serde(default)]
        values: Vec<String>,
        #[serde(default)]
        include_null: bool,
    },
    #[serde(rename_all = "camelCase")]
    NumericRange {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        min: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max: Option<f64>,
    },
    #[serde(rename_all = "camelCase")]
    DateRange {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end: Option<String>,
    },
}

impl SlicerSelection {
    pub fn is_active(&self) -> bool {
        match self {
            Self::Categorical {
                values,
                include_null,
            } => !values.is_empty() || *include_null,
            Self::NumericRange { min, max } => {
                min.is_some_and(|v| v.is_finite()) || max.is_some_and(|v| v.is_finite())
            }
            Self::DateRange { start, end } => {
                start.as_deref().is_some_and(|s| !s.trim().is_empty())
                    || end.as_deref().is_some_and(|s| !s.trim().is_empty())
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSlicer {
    pub id: String,
    pub title: String,
    pub field: FieldRef,
    pub mode: SlicerMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection: Option<SlicerSelection>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlicerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    pub field: FieldRef,
    pub mode: SlicerMode,
    #[serde(default)]
    pub selection: Option<SlicerSelection>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoricalSlicerOption {
    pub value: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SlicerOptions {
    #[serde(rename_all = "camelCase")]
    Categorical {
        options: Vec<CategoricalSlicerOption>,
        has_null: bool,
        null_count: usize,
        total_distinct: usize,
        truncated: bool,
    },
    #[serde(rename_all = "camelCase")]
    NumericRange { min: Option<f64>, max: Option<f64> },
    #[serde(rename_all = "camelCase")]
    DateRange {
        min: Option<String>,
        max: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub name: String,
    pub visuals: Vec<Visual>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slicers: Vec<PageSlicer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub drill_through_fields: Vec<FieldRef>,
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub drill_through_keep_filters: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DrillThroughFilterCondition {
    #[serde(rename_all = "camelCase")]
    Datum {
        #[serde(default)]
        value: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Slicer { selection: SlicerSelection },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrillThroughFilter {
    pub field: FieldRef,
    pub condition: DrillThroughFilterCondition,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number_format: Option<NumberFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decimals: Option<u8>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub measure_id: Option<String>,
    #[serde(default)]
    pub number_format: NumberFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decimals: Option<u8>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        number_format: Option<NumberFormat>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        decimals: Option<u8>,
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
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x_format: Option<NumberFormat>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        x_decimals: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y_format: Option<NumberFormat>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        y_decimals: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size_format: Option<NumberFormat>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size_decimals: Option<u8>,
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
