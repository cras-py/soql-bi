use std::collections::{HashMap, HashSet};

use duckdb::params_from_iter;

use crate::CoreError;

use super::query::{
    cmp_category_str, cmp_opt_f64_nulls_last, format_field_label, format_field_ref_label,
    partition_by_grain, sql_field_category_expr, validate_numeric_column, QueryContext,
    ResolvedValueSpec,
};
use super::types::{
    FieldRef, ScatterPoint, ScatterSeries, SortDirection, ValueField, VisualData, MAX_LEGEND_SERIES,
};

pub(super) fn execute_scatter_visual(
    ctx: &QueryContext<'_>,
    detail: Option<&FieldRef>,
    legend: Option<&FieldRef>,
    x_field: Option<&ValueField>,
    y_field: Option<&ValueField>,
    size_field: Option<&ValueField>,
    limit: usize,
) -> Result<VisualData, CoreError> {
    let (Some(x_vf), Some(y_vf)) = (
        x_field.filter(|v| v.is_non_empty()),
        y_field.filter(|v| v.is_non_empty()),
    ) else {
        return Ok(VisualData::Incomplete {
            message: "Bind both an X-Axis and a Y-Axis field to render this Scatter Visual.".into(),
        });
    };
    let size_vf = size_field.filter(|v| v.is_non_empty());
    let detail_ref = detail.filter(|f| f.is_non_empty());
    let legend_ref = legend.filter(|f| f.is_non_empty());

    let limit = limit.clamp(1, 1000);

    let resolved_detail = match detail_ref {
        Some(d) => Some((d, ctx.resolve_field(d)?)),
        None => None,
    };
    let resolved_legend = match legend_ref {
        Some(l) => Some((l, ctx.resolve_field(l)?)),
        None => None,
    };

    if let Some((dref, (dds, dcol))) = resolved_detail {
        // Grouped scatter / bubble mode: supports multi-grain cross-Dataset columns and Measures per Detail entity.
        let x_spec = ctx.resolve_value_field(x_vf)?;
        let y_spec = ctx.resolve_value_field(y_vf)?;
        let size_spec = match size_vf {
            Some(svf) => Some(ctx.resolve_value_field(svf)?),
            None => None,
        };

        let mut distinct_datasets: HashSet<&str> = HashSet::new();
        distinct_datasets.insert(x_spec.grain_dataset_id());
        distinct_datasets.insert(y_spec.grain_dataset_id());
        if let Some(ref s) = size_spec {
            distinct_datasets.insert(s.grain_dataset_id());
        }
        distinct_datasets.insert(dds.id.as_str());
        if let Some((_, (lds, _))) = resolved_legend {
            distinct_datasets.insert(lds.id.as_str());
        }
        let multi_dataset = distinct_datasets.len() > 1;

        let detail_label = Some(format_field_ref_label(dds, dcol, dref, multi_dataset));
        let legend_label = resolved_legend
            .map(|(lref, (lds, lcol))| format_field_ref_label(lds, lcol, lref, multi_dataset));
        let x_label = x_spec.label(multi_dataset);
        let y_label = y_spec.label(multi_dataset);
        let size_label = size_spec.as_ref().map(|s| s.label(multi_dataset));
        let x_format = x_spec.number_format();
        let x_decimals = x_spec.decimals();
        let y_format = y_spec.number_format();
        let y_decimals = y_spec.decimals();
        let size_format = size_spec
            .as_ref()
            .and_then(ResolvedValueSpec::number_format);
        let size_decimals = size_spec.as_ref().and_then(ResolvedValueSpec::decimals);

        let x_is_count = x_spec.is_count_aggregation();
        let y_is_count = y_spec.is_count_aggregation();
        let size_is_count = size_spec
            .as_ref()
            .map(ResolvedValueSpec::is_count_aggregation)
            .unwrap_or(false);

        // 0 = X, 1 = Y, 2 = Size
        let mut slot_measures: Vec<(usize, ResolvedValueSpec<'_>)> = vec![(0, x_spec), (1, y_spec)];
        if let Some(s) = size_spec {
            slot_measures.push((2, s));
        }

        let grain_groups = partition_by_grain(&slot_measures, |(_, spec)| spec.grain_dataset_id());

        let mut point_map: HashMap<(String, Option<String>), [Option<f64>; 3]> = HashMap::new();
        let mut applied_filter_indices: HashSet<usize> = HashSet::new();

        for (grain_id, positions) in grain_groups {
            let mut extra_ds = vec![dref.dataset_id.as_str()];
            if let Some((lref, _)) = resolved_legend {
                extra_ds.push(lref.dataset_id.as_str());
            }
            let planned = ctx.plan_for_grain(grain_id, &extra_ds, &mut applied_filter_indices)?;
            let from_sql = &planned.from_sql;
            let filter_clause = &planned.filter_clause;

            let d_expr = sql_field_category_expr(&planned.plan, dref, dcol, ctx.fiscal_calendar)?;
            let mut agg_exprs = Vec::with_capacity(positions.len());
            for &pos in &positions {
                agg_exprs.push(slot_measures[pos].1.sql_double_expr(ctx, &planned.plan)?);
            }

            if let Some((lref, (_, lcol))) = resolved_legend {
                let l_expr =
                    sql_field_category_expr(&planned.plan, lref, lcol, ctx.fiscal_calendar)?;
                let sql = format!(
                    "SELECT {d_expr}, {l_expr}, {} FROM {from_sql}{} GROUP BY 1, 2",
                    agg_exprs.join(", "),
                    filter_clause.where_sql
                );
                let mut stmt = ctx.conn.prepare(&sql)?;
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
                    "SELECT {d_expr}, {} FROM {from_sql}{} GROUP BY 1",
                    agg_exprs.join(", "),
                    filter_clause.where_sql
                );
                let mut stmt = ctx.conn.prepare(&sql)?;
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
                .then_with(|| b.1.y.total_cmp(&a.1.y))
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
            x_format,
            x_decimals,
            y_format,
            y_decimals,
            size_format,
            size_decimals,
            applied_filter_count: applied_filter_indices.len(),
        });
    }

    // Row-level scatter mode (no Detail grouping): Measures require a Detail grouping field.
    if x_vf.measure_id_str().is_some()
        || y_vf.measure_id_str().is_some()
        || size_vf.and_then(ValueField::measure_id_str).is_some()
    {
        return Ok(VisualData::Incomplete {
            message: "Bind a Detail grouping field to evaluate Measures on this Scatter Visual."
                .into(),
        });
    }

    let (x_ds, x_col) = ctx.resolve_field(&x_vf.field)?;
    let (y_ds, y_col) = ctx.resolve_field(&y_vf.field)?;
    let resolved_size = match size_vf {
        Some(svf) => Some((svf, ctx.resolve_field(&svf.field)?)),
        None => None,
    };

    let mut distinct_datasets: HashSet<&str> = HashSet::new();
    distinct_datasets.insert(x_ds.id.as_str());
    distinct_datasets.insert(y_ds.id.as_str());
    if let Some((_, (sds, _))) = resolved_size {
        distinct_datasets.insert(sds.id.as_str());
    }
    if let Some((_, (lds, _))) = resolved_legend {
        distinct_datasets.insert(lds.id.as_str());
    }
    let multi_dataset = distinct_datasets.len() > 1;
    let detail_label = None;
    let legend_label = resolved_legend
        .map(|(lref, (lds, lcol))| format_field_ref_label(lds, lcol, lref, multi_dataset));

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
    let planned = ctx.plan(&req_ds, None)?;
    let from_sql = &planned.from_sql;
    let filter_clause = &planned.filter_clause;

    let x_expr = planned
        .plan
        .qualified_column(&x_vf.field.dataset_id, &x_col.name)?;
    let y_expr = planned
        .plan
        .qualified_column(&y_vf.field.dataset_id, &y_col.name)?;
    let size_expr = match resolved_size {
        Some((svf, (_, scol))) => format!(
            "CAST({} AS DOUBLE)",
            planned
                .plan
                .qualified_column(&svf.field.dataset_id, &scol.name)?
        ),
        None => "CAST(NULL AS DOUBLE)".to_string(),
    };
    let legend_expr = match resolved_legend {
        Some((lref, (_, lcol))) => {
            sql_field_category_expr(&planned.plan, lref, lcol, ctx.fiscal_calendar)?
        }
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

    let mut stmt = ctx.conn.prepare(&sql)?;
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
        x_format: None,
        x_decimals: None,
        y_format: None,
        y_decimals: None,
        size_format: None,
        size_decimals: None,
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
