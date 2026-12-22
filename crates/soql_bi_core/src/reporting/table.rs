use std::collections::HashSet;

use duckdb::params_from_iter;
use serde_json::Value;

use crate::duckdb_loader::{value_ref_to_json, DuckDbType};
use crate::join_planner::build_join_plan;
use crate::{CoreError, DatasetColumn, DatasetSummary};

use super::query::{format_field_label, QueryContext};
use super::types::{FieldRef, SortDirection, VisualData, VisualTableColumn};

pub(crate) enum TableRowWindow {
    Paged { page_size: usize, offset: usize },
    ExportCap { max_rows: usize },
}

pub(super) fn execute_table_visual(
    ctx: &QueryContext<'_>,
    columns: &[FieldRef],
    sort_by: Option<&FieldRef>,
    sort_direction: SortDirection,
    window: TableRowWindow,
    show_totals: bool,
) -> Result<VisualData, CoreError> {
    let valid_columns: Vec<&FieldRef> = columns.iter().filter(|f| f.is_non_empty()).collect();
    if valid_columns.is_empty() {
        return Ok(VisualData::Incomplete {
            message: "Add one or more fields to populate this Table Visual.".into(),
        });
    }

    let (limit, offset) = match window {
        TableRowWindow::Paged { page_size, offset } => (page_size.clamp(1, 500), offset),
        TableRowWindow::ExportCap { max_rows } => (max_rows.max(1), 0),
    };
    let active_sort = sort_by.filter(|f| f.is_non_empty());

    // Resolve all referenced columns before joining so schema drift produces clear errors.
    let mut resolved_cols: Vec<(&FieldRef, &DatasetSummary, &DatasetColumn)> =
        Vec::with_capacity(valid_columns.len());
    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    let mut column_datasets: Vec<&str> = Vec::with_capacity(valid_columns.len());
    for &field in &valid_columns {
        let (ds, col) = ctx.resolve_field(field)?;
        distinct_datasets.insert(ds.id.as_str());
        column_datasets.push(field.dataset_id.as_str());
        resolved_cols.push((field, ds, col));
    }

    let resolved_sort = match active_sort {
        Some(sort_field) => {
            let (_ds, col) = ctx.resolve_field(sort_field)?;
            Some((sort_field.dataset_id.as_str(), col))
        }
        None => None,
    };

    // Determine grain strictly from displayed column Datasets so an external sort_by
    // never silently shifts the Table grain and duplicates rows.
    let mut required_datasets = column_datasets;
    let grain_plan = build_join_plan(ctx.datasets, ctx.relationships, &required_datasets, None)?;
    let planned = match resolved_sort {
        Some((sort_ds_id, _)) if !distinct_datasets.contains(sort_ds_id) => {
            let grain_id = resolved_cols
                .iter()
                .find(|(f, _, _)| grain_plan.alias_for(&f.dataset_id).ok() == Some("t0"))
                .map(|(f, _, _)| f.dataset_id.as_str());
            required_datasets.push(sort_ds_id);
            ctx.plan(&required_datasets, grain_id)?
        }
        _ => ctx.finish_plan(grain_plan),
    };
    let from_sql = &planned.from_sql;
    let filter_clause = &planned.filter_clause;

    let total_rows_i64: i64 = ctx.conn.query_row(
        &format!("SELECT COUNT(*) FROM {from_sql}{}", filter_clause.where_sql),
        params_from_iter(filter_clause.params.iter()),
        |row| row.get(0),
    )?;
    let total_rows = usize::try_from(total_rows_i64).unwrap_or(0);

    let multi_dataset = distinct_datasets.len() > 1;
    let mut select_exprs = Vec::with_capacity(resolved_cols.len());
    let mut output_columns = Vec::with_capacity(resolved_cols.len());

    for (field, ds, col) in &resolved_cols {
        select_exprs.push(planned.plan.select_expr(&field.dataset_id, col)?);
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
            planned.plan.qualified_column(sort_ds_id, &sort_col.name)?,
            sort_direction.sql_keyword()
        ),
        None => String::new(),
    };

    let sql = format!(
        "SELECT {} FROM {from_sql}{}{order_clause} LIMIT {limit} OFFSET {offset}",
        select_exprs.join(", "),
        filter_clause.where_sql
    );

    let mut stmt = ctx.conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(filter_clause.params.iter()))?;
    let mut rows = Vec::new();
    while let Some(row) = cursor.next()? {
        let mut cells = Vec::with_capacity(output_columns.len());
        for idx in 0..output_columns.len() {
            cells.push(value_ref_to_json(row.get_ref(idx)?));
        }
        rows.push(cells);
    }

    let totals = if show_totals {
        let mut total_exprs = Vec::with_capacity(resolved_cols.len());
        let mut has_any_numeric = false;
        for (field, _, col) in &resolved_cols {
            let dt = DuckDbType::from_sql(&col.duckdb_type);
            if dt.is_numeric() {
                has_any_numeric = true;
                let qualified = planned
                    .plan
                    .qualified_column(&field.dataset_id, &col.name)?;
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
            let mut t_stmt = ctx.conn.prepare(&totals_sql)?;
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
