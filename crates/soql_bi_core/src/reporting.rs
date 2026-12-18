use std::collections::HashMap;

use duckdb::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::duckdb_loader::{quote_ident, select_expr_for_column, value_ref_to_json, DuckDbType};
use crate::{BrokenReferenceKind, CoreError, DatasetColumn, DatasetSummary, SchemaDriftWarning};

pub const DEFAULT_TABLE_PAGE_SIZE: usize = 50;
pub const DEFAULT_BAR_CHART_LIMIT: usize = 25;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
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
        dataset_id: String,
        columns: Vec<String>,
        #[serde(default)]
        sort_by: Option<String>,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_table_page_size")]
        page_size: usize,
    },
    #[serde(rename_all = "camelCase")]
    BarChart {
        dataset_id: String,
        dimension: String,
        measure_column: String,
        #[serde(default)]
        aggregation: Aggregation,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_bar_chart_limit")]
        limit: usize,
    },
}

fn default_table_page_size() -> usize {
    DEFAULT_TABLE_PAGE_SIZE
}

fn default_bar_chart_limit() -> usize {
    DEFAULT_BAR_CHART_LIMIT
}

impl VisualConfig {
    pub fn dataset_id(&self) -> &str {
        match self {
            Self::Table { dataset_id, .. } | Self::BarChart { dataset_id, .. } => dataset_id,
        }
    }

    pub fn referenced_columns(&self) -> Vec<&str> {
        match self {
            Self::Table {
                columns, sort_by, ..
            } => {
                let mut refs: Vec<&str> = Vec::with_capacity(columns.len() + 1);
                for col in columns {
                    if !refs.iter().any(|c| c.eq_ignore_ascii_case(col)) {
                        refs.push(col.as_str());
                    }
                }
                if let Some(sort_col) = sort_by.as_deref().map(str::trim).filter(|s| !s.is_empty())
                {
                    if !refs.iter().any(|c| c.eq_ignore_ascii_case(sort_col)) {
                        refs.push(sort_col);
                    }
                }
                refs
            }
            Self::BarChart {
                dimension,
                measure_column,
                ..
            } => {
                let mut refs = vec![dimension.as_str()];
                if !measure_column.eq_ignore_ascii_case(dimension) {
                    refs.push(measure_column.as_str());
                }
                refs
            }
        }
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VisualData {
    #[serde(rename_all = "camelCase")]
    Table {
        columns: Vec<DatasetColumn>,
        rows: Vec<Vec<Value>>,
        total_rows: usize,
        offset: usize,
        limit: usize,
    },
    #[serde(rename_all = "camelCase")]
    BarChart {
        dimension_label: String,
        value_label: String,
        categories: Vec<String>,
        values: Vec<Option<f64>>,
    },
}

pub fn validate_visual_config(
    config: &VisualConfig,
    dataset: &DatasetSummary,
) -> Result<(), CoreError> {
    match config {
        VisualConfig::Table {
            columns, sort_by, ..
        } => {
            for col in columns {
                resolve_dataset_column(dataset, col)?;
            }
            if let Some(sort_col) = sort_by.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                resolve_dataset_column(dataset, sort_col)?;
            }
            Ok(())
        }
        VisualConfig::BarChart {
            dimension,
            measure_column,
            aggregation,
            ..
        } => {
            resolve_dataset_column(dataset, dimension)?;
            let measure_col = resolve_dataset_column(dataset, measure_column)?;
            validate_bar_chart_aggregation(measure_col, *aggregation)?;
            Ok(())
        }
    }
}

struct DatasetTarget<'a> {
    summary: &'a DatasetSummary,
    duckdb_table_name: &'a str,
}

pub fn execute_visual_query(
    conn: &Connection,
    visual: &Visual,
    dataset: &DatasetSummary,
    duckdb_table_name: &str,
    offset: usize,
) -> Result<VisualData, CoreError> {
    let target = DatasetTarget {
        summary: dataset,
        duckdb_table_name,
    };
    match &visual.config {
        VisualConfig::Table { .. } => execute_table_visual(conn, &target, &visual.config, offset),
        VisualConfig::BarChart { .. } => execute_bar_chart_visual(conn, &target, &visual.config),
    }
}

fn resolve_dataset_column<'a>(
    dataset: &'a DatasetSummary,
    col_name: &str,
) -> Result<&'a DatasetColumn, CoreError> {
    dataset
        .columns
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(col_name))
        .ok_or_else(|| CoreError::VisualColumnMissing {
            dataset_name: dataset.name.clone(),
            column: col_name.to_string(),
        })
}

fn validate_bar_chart_aggregation(
    measure_col: &DatasetColumn,
    aggregation: Aggregation,
) -> Result<(), CoreError> {
    if aggregation != Aggregation::Count
        && !DuckDbType::from_sql(&measure_col.duckdb_type).is_numeric()
    {
        return Err(CoreError::InvalidVisual(format!(
            "{} requires a numeric column, but `{}` has type {}",
            aggregation.sql_fn(),
            measure_col.name,
            measure_col.duckdb_type
        )));
    }
    Ok(())
}

fn execute_table_visual(
    conn: &Connection,
    target: &DatasetTarget<'_>,
    config: &VisualConfig,
    offset: usize,
) -> Result<VisualData, CoreError> {
    let VisualConfig::Table {
        columns: requested_columns,
        sort_by,
        sort_direction,
        page_size,
        ..
    } = config
    else {
        unreachable!("execute_table_visual requires VisualConfig::Table");
    };

    let limit = (*page_size).clamp(1, 500);
    let selected_cols: Vec<DatasetColumn> = if requested_columns.is_empty() {
        target.summary.columns.clone()
    } else {
        requested_columns
            .iter()
            .map(|name| resolve_dataset_column(target.summary, name).cloned())
            .collect::<Result<Vec<_>, _>>()?
    };

    let order_clause = match sort_by.as_deref() {
        Some(col_name) if !col_name.trim().is_empty() => {
            let resolved = resolve_dataset_column(target.summary, col_name)?;
            format!(
                " ORDER BY {} {} NULLS LAST",
                quote_ident(&resolved.name),
                sort_direction.sql_keyword()
            )
        }
        _ => String::new(),
    };

    if selected_cols.is_empty() {
        return Ok(VisualData::Table {
            columns: vec![],
            rows: vec![],
            total_rows: 0,
            offset,
            limit,
        });
    }

    let quoted_table = quote_ident(target.duckdb_table_name);
    let total_rows_i64: i64 =
        conn.query_row(&format!("SELECT COUNT(*) FROM {quoted_table}"), [], |row| {
            row.get(0)
        })?;
    let total_rows = usize::try_from(total_rows_i64).unwrap_or(0);

    let select_exprs: Vec<String> = selected_cols.iter().map(select_expr_for_column).collect();
    let sql = format!(
        "SELECT {} FROM {quoted_table}{order_clause} LIMIT {limit} OFFSET {offset}",
        select_exprs.join(", ")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut cursor = stmt.query([])?;
    let mut rows = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut cells = Vec::with_capacity(selected_cols.len());
        for idx in 0..selected_cols.len() {
            cells.push(value_ref_to_json(row.get_ref(idx)?));
        }
        rows.push(cells);
    }

    Ok(VisualData::Table {
        columns: selected_cols,
        rows,
        total_rows,
        offset,
        limit,
    })
}

fn execute_bar_chart_visual(
    conn: &Connection,
    target: &DatasetTarget<'_>,
    config: &VisualConfig,
) -> Result<VisualData, CoreError> {
    let VisualConfig::BarChart {
        dimension,
        measure_column,
        aggregation,
        sort_direction,
        limit,
        ..
    } = config
    else {
        unreachable!("execute_bar_chart_visual requires VisualConfig::BarChart");
    };

    let limit = (*limit).clamp(1, 200);
    let dim_col = resolve_dataset_column(target.summary, dimension)?;
    let measure_col = resolve_dataset_column(target.summary, measure_column)?;
    validate_bar_chart_aggregation(measure_col, *aggregation)?;

    let quoted_table = quote_ident(target.duckdb_table_name);
    let dim_ident = quote_ident(&dim_col.name);
    let measure_ident = quote_ident(&measure_col.name);

    let agg_expr = format!("CAST({}({measure_ident}) AS DOUBLE)", aggregation.sql_fn());

    let sql = format!(
        "SELECT COALESCE(CAST({dim_ident} AS VARCHAR), '(Blank)') AS category, {agg_expr} AS aggregated_value \
         FROM {quoted_table} \
         GROUP BY 1 \
         ORDER BY 2 {} NULLS LAST, 1 ASC \
         LIMIT {limit}",
        sort_direction.sql_keyword()
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut cursor = stmt.query([])?;
    let mut categories = Vec::new();
    let mut values = Vec::new();

    while let Some(row) = cursor.next()? {
        let cat: String = row.get(0)?;
        let val: Option<f64> = row.get(1)?;
        categories.push(cat);
        values.push(val);
    }

    Ok(VisualData::BarChart {
        dimension_label: dim_col.name.clone(),
        value_label: format!("{}({})", aggregation.sql_fn(), measure_col.name),
        categories,
        values,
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
                let ds_id = visual.config.dataset_id();
                match datasets.get(ds_id) {
                    None => {
                        warnings.push(SchemaDriftWarning {
                            target_kind: BrokenReferenceKind::Visual,
                            target_id: visual.id.clone(),
                            dataset_id: ds_id.to_string(),
                            dataset_name: ds_id.to_string(),
                            missing_column: String::new(),
                            message: format!(
                                "Visual `{}` references missing Dataset `{ds_id}`",
                                visual.title
                            ),
                        });
                    }
                    Some(ds) => {
                        for col_name in visual.config.referenced_columns() {
                            let exists = ds
                                .columns
                                .iter()
                                .any(|c| c.name.eq_ignore_ascii_case(col_name));
                            if !exists {
                                warnings.push(SchemaDriftWarning {
                                    target_kind: BrokenReferenceKind::Visual,
                                    target_id: visual.id.clone(),
                                    dataset_id: ds.id.clone(),
                                    dataset_name: ds.name.clone(),
                                    missing_column: col_name.to_string(),
                                    message: format!(
                                        "Column `{col_name}` used by Visual `{}` is missing on Dataset `{}` after refresh",
                                        visual.title, ds.name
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
