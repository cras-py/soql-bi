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
        #[serde(default)]
        columns: Vec<FieldRef>,
        #[serde(default)]
        sort_by: Option<FieldRef>,
        #[serde(default)]
        sort_direction: SortDirection,
        #[serde(default = "default_table_page_size")]
        page_size: usize,
    },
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
}

fn default_table_page_size() -> usize {
    DEFAULT_TABLE_PAGE_SIZE
}

fn default_bar_chart_limit() -> usize {
    DEFAULT_BAR_CHART_LIMIT
}

impl VisualConfig {
    pub fn referenced_fields(&self) -> Vec<&FieldRef> {
        let mut refs: Vec<&FieldRef> = Vec::new();
        fn push_unique<'a>(refs: &mut Vec<&'a FieldRef>, field: &'a FieldRef) {
            if field.is_non_empty() && !refs.iter().any(|existing| existing.matches(field)) {
                refs.push(field);
            }
        }
        match self {
            Self::Table {
                columns, sort_by, ..
            } => {
                for field in columns {
                    push_unique(&mut refs, field);
                }
                if let Some(sort_field) = sort_by {
                    push_unique(&mut refs, sort_field);
                }
            }
            Self::BarChart {
                dimension,
                value_field,
                ..
            } => {
                if let Some(dim) = dimension {
                    push_unique(&mut refs, dim);
                }
                if let Some(val) = value_field {
                    push_unique(&mut refs, val);
                }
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

fn validate_bar_chart_aggregation(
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
        let label = if multi_dataset {
            format!("{}.{}", ds.name, col.name)
        } else {
            col.name.clone()
        };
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

    Ok(VisualData::Table {
        columns: output_columns,
        rows,
        total_rows,
        offset,
        limit,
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
    validate_bar_chart_aggregation(val_col, *aggregation)?;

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
    let dimension_label = if cross_dataset {
        format!("{}.{}", dim_ds.name, dim_col.name)
    } else {
        dim_col.name.clone()
    };
    let value_label = if cross_dataset {
        format!("{}({}.{})", aggregation.sql_fn(), val_ds.name, val_col.name)
    } else {
        format!("{}({})", aggregation.sql_fn(), val_col.name)
    };

    Ok(VisualData::BarChart {
        dimension_label,
        value_label,
        categories,
        values,
        applied_filter_count: filter_clause.applied_count,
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
