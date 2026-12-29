use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use duckdb::Connection;

use crate::data_model::Relationship;
use crate::duckdb_loader::DuckDbType;
use crate::join_planner::{
    build_filter_clause_from_specs, build_join_plan, resolve_dataset_column, DatasetTableRef,
    FilterSpec, FilterSqlClause, JoinPlan,
};
use crate::measures::{compile_measure_expression, Measure};
use crate::{CoreError, DatasetColumn, DatasetSummary};

use super::date_bucketing::sql_date_bucket_expr;
use super::types::{
    Aggregation, FieldRef, FiscalCalendar, NumberFormat, SortDirection, ValueField,
};

/// Shared execution context passed to every Visual query executor.
pub(super) struct QueryContext<'a> {
    pub conn: &'a Connection,
    pub visual_id: &'a str,
    pub datasets: &'a HashMap<String, DatasetTableRef<'a>>,
    pub relationships: &'a [Relationship],
    pub measures: &'a [Measure],
    pub filters: &'a [FilterSpec],
    pub fiscal_calendar: &'a FiscalCalendar,
}

pub(super) enum ResolvedValueSource<'a> {
    Column {
        col: &'a DatasetColumn,
        aggregation: Aggregation,
    },
    Measure {
        measure: &'a Measure,
    },
}

pub(super) struct ResolvedValueSpec<'a> {
    pub dataset: &'a DatasetSummary,
    pub source: ResolvedValueSource<'a>,
}

impl<'a> ResolvedValueSpec<'a> {
    pub fn grain_dataset_id(&self) -> &'a str {
        self.dataset.id.as_str()
    }

    pub fn number_format(&self) -> Option<NumberFormat> {
        match self.source {
            ResolvedValueSource::Measure { measure }
                if measure.number_format != NumberFormat::Auto || measure.decimals.is_some() =>
            {
                Some(measure.number_format)
            }
            _ => None,
        }
    }

    pub fn decimals(&self) -> Option<u8> {
        match self.source {
            ResolvedValueSource::Measure { measure } => measure.decimals,
            ResolvedValueSource::Column { .. } => None,
        }
    }

    pub fn is_count_aggregation(&self) -> bool {
        matches!(
            self.source,
            ResolvedValueSource::Column {
                aggregation: Aggregation::Count,
                ..
            }
        )
    }

    pub fn label(&self, multi_dataset: bool) -> String {
        match self.source {
            ResolvedValueSource::Column { col, aggregation } => {
                format_value_label(self.dataset, col, aggregation, multi_dataset)
            }
            ResolvedValueSource::Measure { measure } => measure.name.clone(),
        }
    }

    pub fn sql_double_expr(
        &self,
        ctx: &QueryContext<'_>,
        plan: &JoinPlan,
    ) -> Result<String, CoreError> {
        match self.source {
            ResolvedValueSource::Column { col, aggregation } => {
                sql_agg_double_expr(plan, &self.dataset.id, &col.name, aggregation)
            }
            ResolvedValueSource::Measure { measure } => {
                let alias = plan.alias_for(&measure.dataset_id)?;
                let compiled = compile_measure_expression(
                    &measure.expression,
                    &measure.dataset_id,
                    alias,
                    &self.dataset.columns,
                    ctx.measures,
                    Some((&measure.id, &measure.name)),
                )?;
                Ok(format!("CAST((\n{compiled}\n) AS DOUBLE)"))
            }
        }
    }
}

/// Resolved DuckDB `FROM`/`JOIN` plan paired with its compiled `WHERE` filter clause.
pub(super) struct PlannedQuery {
    pub plan: JoinPlan,
    pub from_sql: String,
    pub filter_clause: FilterSqlClause,
}

impl<'a> QueryContext<'a> {
    pub fn resolve_field(
        &self,
        field_ref: &FieldRef,
    ) -> Result<(&'a DatasetSummary, &'a DatasetColumn), CoreError> {
        let entry = self
            .datasets
            .get(&field_ref.dataset_id)
            .ok_or_else(|| CoreError::DatasetNotFound(field_ref.dataset_id.clone()))?;
        let col = resolve_dataset_column(entry.summary, &field_ref.column)?;
        Ok((entry.summary, col))
    }

    pub fn resolve_measure(&self, measure_id: &str) -> Result<ResolvedValueSpec<'a>, CoreError> {
        let measure = self
            .measures
            .iter()
            .find(|m| m.id == measure_id)
            .ok_or_else(|| CoreError::MeasureNotFound(measure_id.to_string()))?;
        let entry = self
            .datasets
            .get(&measure.dataset_id)
            .ok_or_else(|| CoreError::DatasetNotFound(measure.dataset_id.clone()))?;
        Ok(ResolvedValueSpec {
            dataset: entry.summary,
            source: ResolvedValueSource::Measure { measure },
        })
    }

    pub fn resolve_value_field(&self, vf: &ValueField) -> Result<ResolvedValueSpec<'a>, CoreError> {
        if let Some(mid) = vf.measure_id_str() {
            return self.resolve_measure(mid);
        }
        let (dataset, col) = self.resolve_field(&vf.field)?;
        validate_aggregation(col, vf.aggregation)?;
        Ok(ResolvedValueSpec {
            dataset,
            source: ResolvedValueSource::Column {
                col,
                aggregation: vf.aggregation,
            },
        })
    }

    pub fn resolve_single_value(
        &self,
        field: Option<&FieldRef>,
        measure_id: Option<&str>,
        aggregation: Aggregation,
    ) -> Result<Option<ResolvedValueSpec<'a>>, CoreError> {
        if let Some(mid) = measure_id.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(Some(self.resolve_measure(mid)?));
        }
        let Some(f) = field.filter(|f| f.is_non_empty()) else {
            return Ok(None);
        };
        let (dataset, col) = self.resolve_field(f)?;
        validate_aggregation(col, aggregation)?;
        Ok(Some(ResolvedValueSpec {
            dataset,
            source: ResolvedValueSource::Column { col, aggregation },
        }))
    }

    pub fn finish_plan(&self, plan: JoinPlan) -> PlannedQuery {
        let from_sql = plan.from_and_joins_sql();
        let filter_clause = build_filter_clause_from_specs(
            self.datasets,
            self.relationships,
            &plan,
            self.filters,
            self.visual_id,
            None,
        );
        PlannedQuery {
            plan,
            from_sql,
            filter_clause,
        }
    }

    pub fn plan(
        &self,
        required_datasets: &[&str],
        preferred_grain: Option<&str>,
    ) -> Result<PlannedQuery, CoreError> {
        let plan = build_join_plan(
            self.datasets,
            self.relationships,
            required_datasets,
            preferred_grain,
        )?;
        Ok(self.finish_plan(plan))
    }

    pub fn plan_for_grain(
        &self,
        grain_id: &str,
        extra_datasets: &[&str],
        applied_filter_indices: &mut HashSet<usize>,
    ) -> Result<PlannedQuery, CoreError> {
        let mut req_ds = Vec::with_capacity(1 + extra_datasets.len());
        req_ds.push(grain_id);
        req_ds.extend_from_slice(extra_datasets);
        let planned = self.plan(&req_ds, Some(grain_id))?;
        for idx in &planned.filter_clause.applied_indices {
            applied_filter_indices.insert(*idx);
        }
        Ok(planned)
    }
}

/// Groups item indices by grain `Dataset` ID while preserving deterministic first-seen order.
/// Used by multi-grain `SeriesChart`, `Scatter`, and `Matrix` executors to prevent fan-out.
pub(super) fn partition_by_grain<'a, T>(
    items: &'a [T],
    grain_of: impl Fn(&'a T) -> &'a str,
) -> Vec<(&'a str, Vec<usize>)> {
    let mut order: Vec<&'a str> = Vec::new();
    let mut buckets: HashMap<&'a str, Vec<usize>> = HashMap::new();
    for (idx, item) in items.iter().enumerate() {
        let gid = grain_of(item);
        if !buckets.contains_key(gid) {
            order.push(gid);
        }
        buckets.entry(gid).or_default().push(idx);
    }
    order
        .into_iter()
        .map(|gid| {
            let indices = buckets.remove(gid).unwrap_or_default();
            (gid, indices)
        })
        .collect()
}

/// Builds a DuckDB category SQL expression for a `FieldRef`, applying ICU-free calendar or fiscal
/// date-hierarchy bucketing when `field.date_granularity` is set on a `DATE` or `TIMESTAMPTZ` column.
pub(super) fn sql_field_category_expr(
    plan: &JoinPlan,
    field: &FieldRef,
    col: &DatasetColumn,
    fiscal_calendar: &FiscalCalendar,
) -> Result<String, CoreError> {
    let qualified = plan.qualified_column(&field.dataset_id, &col.name)?;
    if let Some(granularity) = field.date_granularity {
        let col_type = DuckDbType::from_sql(&col.duckdb_type);
        if let Some(bucketed) =
            sql_date_bucket_expr(&qualified, &col_type, granularity, fiscal_calendar)
        {
            return Ok(bucketed);
        }
    }
    Ok(format!("COALESCE(CAST({qualified} AS VARCHAR), '(Blank)')"))
}

pub(super) fn sql_agg_double_expr(
    plan: &JoinPlan,
    dataset_id: &str,
    col_name: &str,
    aggregation: Aggregation,
) -> Result<String, CoreError> {
    let qualified = plan.qualified_column(dataset_id, col_name)?;
    Ok(format!(
        "CAST({}({qualified}) AS DOUBLE)",
        aggregation.sql_fn()
    ))
}

pub(super) fn validate_aggregation(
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

pub(super) fn validate_numeric_column(col: &DatasetColumn, role: &str) -> Result<(), CoreError> {
    if !DuckDbType::from_sql(&col.duckdb_type).is_numeric() {
        return Err(CoreError::InvalidVisual(format!(
            "{role} requires a numeric column, but `{}` has type {}",
            col.name, col.duckdb_type
        )));
    }
    Ok(())
}

pub(super) fn format_field_label(
    ds: &DatasetSummary,
    col: &DatasetColumn,
    multi_dataset: bool,
) -> String {
    if multi_dataset {
        format!("{}.{}", ds.name, col.name)
    } else {
        col.name.clone()
    }
}

pub(super) fn format_field_ref_label(
    ds: &DatasetSummary,
    col: &DatasetColumn,
    field: &FieldRef,
    multi_dataset: bool,
) -> String {
    let base = format_field_label(ds, col, multi_dataset);
    match field.date_granularity {
        Some(granularity) if DuckDbType::from_sql(&col.duckdb_type).is_date() => {
            format!("{base} ({})", granularity.label())
        }
        _ => base,
    }
}

pub(super) fn format_value_label(
    ds: &DatasetSummary,
    col: &DatasetColumn,
    aggregation: Aggregation,
    multi_dataset: bool,
) -> String {
    format!(
        "{}({})",
        aggregation.sql_fn(),
        format_field_label(ds, col, multi_dataset)
    )
}

pub(super) fn cmp_category_str(a: &str, b: &str, direction: SortDirection) -> Ordering {
    match (a == "(Blank)", b == "(Blank)") {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => match direction {
            SortDirection::Asc => a.cmp(b),
            SortDirection::Desc => b.cmp(a),
        },
    }
}

pub(super) fn cmp_key_tuple(a: &[String], b: &[String], direction: SortDirection) -> Ordering {
    for (x, y) in a.iter().zip(b.iter()) {
        let ord = cmp_category_str(x, y, direction);
        if ord != Ordering::Equal {
            return ord;
        }
    }
    a.len().cmp(&b.len())
}

pub(super) fn sanitize_opt_f64(val: Option<f64>) -> Option<f64> {
    val.filter(|v| v.is_finite())
}

pub(super) fn cmp_opt_f64_nulls_last(
    a: Option<f64>,
    b: Option<f64>,
    direction: SortDirection,
) -> Ordering {
    match (sanitize_opt_f64(a), sanitize_opt_f64(b)) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let ord = x.total_cmp(&y);
            match direction {
                SortDirection::Asc => ord,
                SortDirection::Desc => ord.reverse(),
            }
        }
    }
}
