use duckdb::params_from_iter;

use crate::duckdb_loader::DuckDbType;
use crate::join_planner::{FilterPredicate, FilterSpec};
use crate::CoreError;

use super::date_bucketing::{date_bucket_to_iso_range_with_calendar, sql_date_bucket_raw_expr};
use super::query::QueryContext;
use super::types::{VisualFilter, VisualFilterCondition, MAX_TOP_N_COUNT};

/// Evaluates an active `TopN` Visual Filter against the base filter context (Page Slicers,
/// sibling CrossFilters, and row-level Visual Filters) and materializes the qualifying bucket
/// keys into a concrete `FilterSpec` (`Categorical`, `DateRanges`, or `MatchNone`).
pub(super) fn resolve_top_n_filter(
    base_ctx: &QueryContext<'_>,
    filter: &VisualFilter,
) -> Result<Option<FilterSpec>, CoreError> {
    if !filter.is_active() {
        return Ok(None);
    }
    let VisualFilterCondition::TopN {
        direction,
        count,
        by,
    } = &filter.condition
    else {
        return Ok(None);
    };

    let limit = (*count).clamp(1, MAX_TOP_N_COUNT);
    let (_target_ds, target_col) = base_ctx.resolve_field(&filter.field)?;
    let value_spec = base_ctx.resolve_value_field(by)?;
    let grain_id = value_spec.grain_dataset_id();

    let planned = base_ctx.plan(
        &[grain_id, filter.field.dataset_id.as_str()],
        Some(grain_id),
    )?;
    let qualified_target = planned
        .plan
        .qualified_column(&filter.field.dataset_id, &target_col.name)?;
    let col_type = DuckDbType::from_sql(&target_col.duckdb_type);
    let effective_granularity = filter.field.date_granularity.filter(|_| col_type.is_date());

    let raw_bucket_expr = match effective_granularity {
        Some(gran) => {
            sql_date_bucket_raw_expr(&qualified_target, &col_type, gran, base_ctx.fiscal_calendar)
                .unwrap_or_else(|| format!("CAST({qualified_target} AS VARCHAR)"))
        }
        None => format!("CAST({qualified_target} AS VARCHAR)"),
    };

    let agg_expr = value_spec.sql_double_expr(base_ctx, &planned.plan)?;
    let sql = format!(
        "SELECT {raw_bucket_expr} AS bucket_key, \
                CASE WHEN isfinite({agg_expr}) THEN {agg_expr} ELSE NULL END AS rank_value \
         FROM {}{} \
         GROUP BY 1 \
         ORDER BY 2 {} NULLS LAST, 1 ASC NULLS LAST \
         LIMIT {limit}",
        planned.from_sql,
        planned.filter_clause.where_sql,
        direction.sql_order_keyword()
    );

    let mut stmt = base_ctx.conn.prepare(&sql)?;
    let mut cursor = stmt.query(params_from_iter(planned.filter_clause.params.iter()))?;
    let mut values: Vec<String> = Vec::new();
    let mut include_null = false;

    while let Some(row) = cursor.next()? {
        match row.get::<_, Option<String>>(0)? {
            Some(key) => values.push(key),
            None => include_null = true,
        }
    }

    let predicate = if values.is_empty() && !include_null {
        FilterPredicate::MatchNone
    } else if let Some(gran) = effective_granularity {
        let mut ranges: Vec<(String, String)> = Vec::with_capacity(values.len());
        for bucket in &values {
            if let Some(range) =
                date_bucket_to_iso_range_with_calendar(gran, bucket, base_ctx.fiscal_calendar)
            {
                ranges.push(range);
            }
        }
        if ranges.is_empty() && !include_null {
            FilterPredicate::MatchNone
        } else {
            FilterPredicate::DateRanges {
                ranges,
                include_null,
            }
        }
    } else {
        FilterPredicate::Categorical {
            values,
            include_null,
            exclude: false,
        }
    };

    Ok(Some(FilterSpec {
        source_visual_id: String::new(),
        source_slicer_id: String::new(),
        field: filter.field.clone(),
        predicate,
    }))
}
