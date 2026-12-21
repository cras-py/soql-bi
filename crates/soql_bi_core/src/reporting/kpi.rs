use duckdb::params_from_iter;

use crate::CoreError;

use super::query::{sanitize_opt_f64, QueryContext};
use super::types::{Aggregation, FieldRef, NumberFormat, VisualData};

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_kpi_card_visual(
    ctx: &QueryContext<'_>,
    value_field: Option<&FieldRef>,
    measure_id: Option<&str>,
    aggregation: Aggregation,
    format: NumberFormat,
    decimals: Option<u8>,
    prefix: Option<&str>,
    suffix: Option<&str>,
) -> Result<VisualData, CoreError> {
    let Some(spec) = ctx.resolve_single_value(value_field, measure_id, aggregation)? else {
        return Ok(VisualData::Incomplete {
            message: "Bind a Value field or Measure to display a headline KPI.".into(),
        });
    };

    let grain_id = spec.grain_dataset_id();
    let planned = ctx.plan(&[grain_id], Some(grain_id))?;
    let agg_expr = spec.sql_double_expr(ctx, &planned.plan)?;
    let sql = format!(
        "SELECT {agg_expr}, COUNT(*) FROM {}{}",
        planned.from_sql, planned.filter_clause.where_sql
    );

    let (value, count_i64): (Option<f64>, i64) = ctx.conn.query_row(
        &sql,
        params_from_iter(planned.filter_clause.params.iter()),
        |row| Ok((sanitize_opt_f64(row.get(0)?), row.get(1)?)),
    )?;

    let effective_format = if format == NumberFormat::Auto {
        spec.number_format().unwrap_or(NumberFormat::Auto)
    } else {
        format
    };
    let effective_decimals = decimals.or_else(|| spec.decimals());

    Ok(VisualData::KpiCard {
        value_label: spec.label(true),
        value,
        record_count: usize::try_from(count_i64).unwrap_or(0),
        format: effective_format,
        decimals: effective_decimals,
        prefix: prefix.map(str::to_string),
        suffix: suffix.map(str::to_string),
        applied_filter_count: planned.filter_clause.applied_count,
    })
}
