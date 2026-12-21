use duckdb::params_from_iter;

use crate::CoreError;

use super::query::{format_value_label, sql_agg_double_expr, validate_aggregation, QueryContext};
use super::types::{Aggregation, FieldRef, NumberFormat, VisualData};

pub(super) fn execute_kpi_card_visual(
    ctx: &QueryContext<'_>,
    value_field: Option<&FieldRef>,
    aggregation: Aggregation,
    format: NumberFormat,
    decimals: Option<u8>,
    prefix: Option<&str>,
    suffix: Option<&str>,
) -> Result<VisualData, CoreError> {
    let Some(val_ref) = value_field.filter(|f| f.is_non_empty()) else {
        return Ok(VisualData::Incomplete {
            message: "Bind a Value field to display a headline KPI Measure.".into(),
        });
    };

    let (val_ds, val_col) = ctx.resolve_field(val_ref)?;
    validate_aggregation(val_col, aggregation)?;

    let planned = ctx.plan(
        &[val_ref.dataset_id.as_str()],
        Some(val_ref.dataset_id.as_str()),
    )?;
    let agg_expr =
        sql_agg_double_expr(&planned.plan, &val_ref.dataset_id, &val_col.name, aggregation)?;
    let sql = format!(
        "SELECT {agg_expr}, COUNT(*) FROM {}{}",
        planned.from_sql, planned.filter_clause.where_sql
    );

    let (value, count_i64): (Option<f64>, i64) = ctx.conn.query_row(
        &sql,
        params_from_iter(planned.filter_clause.params.iter()),
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(VisualData::KpiCard {
        value_label: format_value_label(val_ds, val_col, aggregation, true),
        value,
        record_count: usize::try_from(count_i64).unwrap_or(0),
        format,
        decimals,
        prefix: prefix.map(str::to_string),
        suffix: suffix.map(str::to_string),
        applied_filter_count: planned.filter_clause.applied_count,
    })
}
