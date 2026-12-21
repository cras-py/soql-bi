use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use duckdb::params_from_iter;

use crate::{CoreError, DatasetColumn};

use super::query::{
    cmp_category_str, cmp_opt_f64_nulls_last, format_field_label, format_value_label,
    partition_by_grain, sql_agg_double_expr, sql_category_expr, validate_aggregation, QueryContext,
};
use super::types::{
    Aggregation, ChartSeries, ChartSortBy, FieldRef, SortDirection, ValueField, VisualData,
    MAX_LEGEND_SERIES,
};

#[derive(Debug, Clone, Copy)]
pub(super) enum SeriesRenderAs {
    Bar,
    Line,
}

impl SeriesRenderAs {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bar => "bar",
            Self::Line => "line",
        }
    }
}

pub(super) struct SeriesQueryParams<'a> {
    pub dimension: Option<&'a FieldRef>,
    pub legend: Option<&'a FieldRef>,
    pub primary_values: &'a [ValueField],
    pub secondary_values: &'a [ValueField],
    pub primary_render_as: SeriesRenderAs,
    pub sort_by: ChartSortBy,
    pub sort_direction: SortDirection,
    pub limit: usize,
    pub incomplete_message: &'a str,
}

struct MeasurePlanEntry<'a> {
    index: usize,
    vf: &'a ValueField,
    col: &'a DatasetColumn,
    render_as: SeriesRenderAs,
    y_axis_index: u8,
    split_by_legend: bool,
    label: String,
}

pub(super) fn execute_bar_chart_visual(
    ctx: &QueryContext<'_>,
    dimension: Option<&FieldRef>,
    value_field: Option<&FieldRef>,
    aggregation: Aggregation,
    sort_direction: SortDirection,
    limit: usize,
) -> Result<VisualData, CoreError> {
    let (Some(dim_ref), Some(val_ref)) = (
        dimension.filter(|f| f.is_non_empty()),
        value_field.filter(|f| f.is_non_empty()),
    ) else {
        return Ok(VisualData::Incomplete {
            message: "Bind both an X-Axis (Dimension) and a Y-Axis (Value) field to render this Bar Chart Visual.".into(),
        });
    };

    let limit = limit.clamp(1, 200);
    let (dim_ds, dim_col) = ctx.resolve_field(dim_ref)?;
    let (val_ds, val_col) = ctx.resolve_field(val_ref)?;
    validate_aggregation(val_col, aggregation)?;

    // The grain Dataset is the value_field's Dataset so aggregating never double-counts.
    let planned = ctx.plan(
        &[val_ref.dataset_id.as_str(), dim_ref.dataset_id.as_str()],
        Some(val_ref.dataset_id.as_str()),
    )?;
    let dim_expr = sql_category_expr(&planned.plan, &dim_ref.dataset_id, &dim_col.name)?;
    let agg_expr =
        sql_agg_double_expr(&planned.plan, &val_ref.dataset_id, &val_col.name, aggregation)?;

    let sql = format!(
        "SELECT {dim_expr} AS category, {agg_expr} AS aggregated_value \
         FROM {}{} \
         GROUP BY 1 \
         ORDER BY 2 {} NULLS LAST, 1 ASC \
         LIMIT {limit}",
        planned.from_sql,
        planned.filter_clause.where_sql,
        sort_direction.sql_keyword()
    );

    let mut stmt = ctx.conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(planned.filter_clause.params.iter()))?;
    let mut categories = Vec::new();
    let mut values = Vec::new();

    while let Some(row) = cursor.next()? {
        categories.push(row.get::<_, String>(0)?);
        values.push(row.get::<_, Option<f64>>(1)?);
    }

    let cross_dataset = dim_ref.dataset_id != val_ref.dataset_id;
    let dimension_label = format_field_label(dim_ds, dim_col, cross_dataset);
    let value_label = format_value_label(val_ds, val_col, aggregation, cross_dataset);

    Ok(VisualData::BarChart {
        dimension_label,
        value_label,
        categories,
        values,
        applied_filter_count: planned.filter_clause.applied_count,
    })
}

pub(super) fn execute_series_chart_visual(
    ctx: &QueryContext<'_>,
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
    let (dim_ds, dim_col) = ctx.resolve_field(dim_ref)?;
    let resolved_legend = match legend_ref {
        Some(l) => Some((l, ctx.resolve_field(l)?)),
        None => None,
    };

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    distinct_datasets.insert(dim_ds.id.as_str());
    if let Some((_, (lds, _))) = resolved_legend {
        distinct_datasets.insert(lds.id.as_str());
    }

    let mut resolved_primary = Vec::with_capacity(primary_valid.len());
    for vf in &primary_valid {
        let (ds, col) = ctx.resolve_field(&vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_primary.push((*vf, ds, col));
    }
    let mut resolved_secondary = Vec::with_capacity(secondary_valid.len());
    for vf in &secondary_valid {
        let (ds, col) = ctx.resolve_field(&vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        distinct_datasets.insert(ds.id.as_str());
        resolved_secondary.push((*vf, ds, col));
    }

    let multi_dataset = distinct_datasets.len() > 1;
    let dimension_label = format_field_label(dim_ds, dim_col, multi_dataset);
    let legend_label = resolved_legend
        .map(|(_, (lds, lcol))| format_field_label(lds, lcol, multi_dataset));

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
            render_as: SeriesRenderAs::Line,
            y_axis_index,
            split_by_legend: !has_primary && resolved_legend.is_some(),
            label,
        });
    }

    // Partition measures by grain Dataset so multi-Dataset measures never fan out or double-count.
    let grain_groups = partition_by_grain(&measures, |m| m.vf.field.dataset_id.as_str());

    let mut split_values: HashMap<(usize, String, String), Option<f64>> = HashMap::new();
    let mut flat_values: HashMap<(usize, String), Option<f64>> = HashMap::new();
    let mut rank_values: HashMap<String, Option<f64>> = HashMap::new();
    let mut all_categories: HashSet<String> = HashSet::new();
    let mut applied_filter_indices: HashSet<usize> = HashSet::new();

    for (grain_id, m_indices) in grain_groups {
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

        let mut extra_ds: Vec<&str> = vec![dim_ds.id.as_str()];
        if !split_indices.is_empty() {
            if let Some((lref, _)) = resolved_legend {
                extra_ds.push(lref.dataset_id.as_str());
            }
        }

        let planned = ctx.plan_for_grain(grain_id, &extra_ds, &mut applied_filter_indices)?;
        let from_sql = &planned.from_sql;
        let filter_clause = &planned.filter_clause;
        let dim_expr = sql_category_expr(&planned.plan, &dim_ref.dataset_id, &dim_col.name)?;

        if !split_indices.is_empty() {
            let (lref, (_, lcol)) = resolved_legend.unwrap();
            let leg_expr = sql_category_expr(&planned.plan, &lref.dataset_id, &lcol.name)?;
            let mut agg_exprs = Vec::with_capacity(split_indices.len());
            for &mi in &split_indices {
                let m = &measures[mi];
                agg_exprs.push(sql_agg_double_expr(
                    &planned.plan,
                    &m.vf.field.dataset_id,
                    &m.col.name,
                    m.vf.aggregation,
                )?);
            }
            let sql = format!(
                "SELECT {dim_expr}, {leg_expr}, {} FROM {from_sql}{} GROUP BY 1, 2",
                agg_exprs.join(", "),
                filter_clause.where_sql
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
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
                let rank_agg = sql_agg_double_expr(
                    &planned.plan,
                    &m0.vf.field.dataset_id,
                    &m0.col.name,
                    m0.vf.aggregation,
                )?;
                let rank_sql = format!(
                    "SELECT {dim_expr}, {rank_agg} FROM {from_sql}{} GROUP BY 1",
                    filter_clause.where_sql
                );
                let mut r_stmt = ctx.conn.prepare(&rank_sql)?;
                let mut r_cursor = r_stmt.query(params_from_iter(filter_clause.params.iter()))?;
                while let Some(row) = r_cursor.next()? {
                    rank_values.insert(row.get(0)?, row.get(1)?);
                }
            }
        }

        if !flat_indices.is_empty() {
            let mut agg_exprs = Vec::with_capacity(flat_indices.len());
            for &mi in &flat_indices {
                let m = &measures[mi];
                agg_exprs.push(sql_agg_double_expr(
                    &planned.plan,
                    &m.vf.field.dataset_id,
                    &m.col.name,
                    m.vf.aggregation,
                )?);
            }
            let sql = format!(
                "SELECT {dim_expr}, {} FROM {from_sql}{} GROUP BY 1",
                agg_exprs.join(", "),
                filter_clause.where_sql
            );
            let mut stmt = ctx.conn.prepare(&sql)?;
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
                    render_as: m.render_as.as_str().to_string(),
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
                render_as: m.render_as.as_str().to_string(),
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
