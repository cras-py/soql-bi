use std::collections::{HashMap, HashSet};

use duckdb::params_from_iter;

use crate::CoreError;

use super::query::{
    cmp_key_tuple, cmp_opt_f64_nulls_last, format_field_ref_label, partition_by_grain,
    sanitize_opt_f64, sql_field_category_expr, PlannedQuery, QueryContext,
};
use super::types::{
    FieldRef, MatrixRow, MatrixValueSpec, NumberFormat, SortDirection, ValueField, VisualData,
};

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_matrix_visual(
    ctx: &QueryContext<'_>,
    rows: &[FieldRef],
    columns: &[FieldRef],
    values: &[ValueField],
    sort_direction: SortDirection,
    row_limit: usize,
    column_limit: usize,
    show_row_totals: bool,
    show_column_totals: bool,
) -> Result<VisualData, CoreError> {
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

    let row_limit = row_limit.clamp(1, 500);
    let col_limit = column_limit.clamp(1, 50);

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    let mut resolved_rows = Vec::with_capacity(valid_rows.len());
    for &r in &valid_rows {
        let (ds, col) = ctx.resolve_field(r)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_rows.push((r, ds, col));
    }
    let mut resolved_cols = Vec::with_capacity(valid_cols.len());
    for &c in &valid_cols {
        let (ds, col) = ctx.resolve_field(c)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_cols.push((c, ds, col));
    }
    let mut resolved_vals = Vec::with_capacity(valid_vals.len());
    for &vf in &valid_vals {
        let spec = ctx.resolve_value_field(vf)?;
        distinct_datasets.insert(spec.grain_dataset_id());
        resolved_vals.push((vf, spec));
    }

    let multi_dataset = distinct_datasets.len() > 1;
    let row_labels: Vec<String> = resolved_rows
        .iter()
        .map(|(r, ds, col)| format_field_ref_label(ds, col, r, multi_dataset))
        .collect();
    let column_labels: Vec<String> = resolved_cols
        .iter()
        .map(|(c, ds, col)| format_field_ref_label(ds, col, c, multi_dataset))
        .collect();
    let value_specs: Vec<MatrixValueSpec> = resolved_vals
        .iter()
        .map(|(vf, spec)| MatrixValueSpec {
            label: spec.label(multi_dataset),
            field: vf.field.clone(),
            aggregation: vf.aggregation,
            measure_id: vf.measure_id.clone(),
            number_format: spec.number_format().unwrap_or(NumberFormat::Auto),
            decimals: spec.decimals(),
        })
        .collect();

    let n_rows = resolved_rows.len();
    let n_cols = resolved_cols.len();
    let n_vals = resolved_vals.len();

    // Partition values by grain Dataset so cross-fact Matrix queries never double-count.
    let grain_groups = partition_by_grain(&resolved_vals, |(_, spec)| spec.grain_dataset_id());

    type MatrixCellKey = (Vec<String>, Vec<String>);
    type MatrixCellValues = Vec<Option<f64>>;

    let mut cells_map: HashMap<MatrixCellKey, MatrixCellValues> = HashMap::new();
    let mut row_totals_map: HashMap<Vec<String>, MatrixCellValues> = HashMap::new();
    let mut col_totals_map: HashMap<Vec<String>, MatrixCellValues> = HashMap::new();
    let mut grand_totals: Vec<Option<f64>> = vec![None; n_vals];
    let mut applied_filter_indices: HashSet<usize> = HashSet::new();

    for (grain_id, val_indices) in grain_groups {
        let mut extra_ds: Vec<&str> = Vec::with_capacity(n_rows + n_cols);
        for (r, _, _) in &resolved_rows {
            extra_ds.push(r.dataset_id.as_str());
        }
        for (c, _, _) in &resolved_cols {
            extra_ds.push(c.dataset_id.as_str());
        }

        let planned = ctx.plan_for_grain(grain_id, &extra_ds, &mut applied_filter_indices)?;
        let from_sql = &planned.from_sql;
        let filter_clause = &planned.filter_clause;

        let mut row_exprs = Vec::with_capacity(n_rows);
        for (r, _, col) in &resolved_rows {
            row_exprs.push(sql_field_category_expr(
                &planned.plan,
                r,
                col,
                ctx.fiscal_calendar,
            )?);
        }
        let mut col_exprs = Vec::with_capacity(n_cols);
        for (c, _, col) in &resolved_cols {
            col_exprs.push(sql_field_category_expr(
                &planned.plan,
                c,
                col,
                ctx.fiscal_calendar,
            )?);
        }
        let mut agg_exprs = Vec::with_capacity(val_indices.len());
        for &vi in &val_indices {
            agg_exprs.push(resolved_vals[vi].1.sql_double_expr(ctx, &planned.plan)?);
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
        let mut stmt = ctx.conn.prepare(&cells_sql)?;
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
                entry[vi] = sanitize_opt_f64(row.get(n_rows + n_cols + pos)?);
            }
            if n_cols == 0 {
                let r_entry = row_totals_map
                    .entry(r_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for &vi in &val_indices {
                    r_entry[vi] = entry[vi];
                }
            }
            if n_rows == 0 {
                let c_entry = col_totals_map
                    .entry(c_key)
                    .or_insert_with(|| vec![None; n_vals]);
                for &vi in &val_indices {
                    c_entry[vi] = entry[vi];
                }
            }
        }

        // 2 & 3. Exact row and column totals when both rows and columns exist
        if n_rows > 0 && n_cols > 0 {
            query_axis_totals(
                ctx,
                &planned,
                &row_exprs,
                &agg_exprs,
                &val_indices,
                n_vals,
                &mut row_totals_map,
            )?;
            query_axis_totals(
                ctx,
                &planned,
                &col_exprs,
                &agg_exprs,
                &val_indices,
                n_vals,
                &mut col_totals_map,
            )?;
        }

        // 4. Exact grand totals
        let grand_sql = format!(
            "SELECT {} FROM {from_sql}{}",
            agg_exprs.join(", "),
            filter_clause.where_sql
        );
        let mut g_stmt = ctx.conn.prepare(&grand_sql)?;
        let mut g_cursor = g_stmt.query(params_from_iter(filter_clause.params.iter()))?;
        if let Some(row) = g_cursor.next()? {
            for (pos, &vi) in val_indices.iter().enumerate() {
                grand_totals[vi] = sanitize_opt_f64(row.get(pos)?);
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
            cmp_opt_f64_nulls_last(ta, tb, sort_direction)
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
        show_row_totals,
        show_column_totals,
        applied_filter_count: applied_filter_indices.len(),
    })
}

fn query_axis_totals(
    ctx: &QueryContext<'_>,
    planned: &PlannedQuery,
    axis_exprs: &[String],
    agg_exprs: &[String],
    val_indices: &[usize],
    n_vals: usize,
    totals_map: &mut HashMap<Vec<String>, Vec<Option<f64>>>,
) -> Result<(), CoreError> {
    let n_keys = axis_exprs.len();
    let ordinals: Vec<String> = (1..=n_keys).map(|i| i.to_string()).collect();
    let sql = format!(
        "SELECT {}, {} FROM {}{} GROUP BY {}",
        axis_exprs.join(", "),
        agg_exprs.join(", "),
        planned.from_sql,
        planned.filter_clause.where_sql,
        ordinals.join(", ")
    );
    let mut stmt = ctx.conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(planned.filter_clause.params.iter()))?;
    while let Some(row) = cursor.next()? {
        let mut key = Vec::with_capacity(n_keys);
        for i in 0..n_keys {
            key.push(row.get::<_, String>(i)?);
        }
        let entry = totals_map.entry(key).or_insert_with(|| vec![None; n_vals]);
        for (pos, &vi) in val_indices.iter().enumerate() {
            entry[vi] = sanitize_opt_f64(row.get(n_keys + pos)?);
        }
    }
    Ok(())
}
