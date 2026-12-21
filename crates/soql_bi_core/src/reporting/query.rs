use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use duckdb::Connection;

use crate::data_model::Relationship;
use crate::duckdb_loader::DuckDbType;
use crate::join_planner::{
    build_filter_clause, build_join_plan, resolve_dataset_column, DatasetTableRef,
    FilterSqlClause, JoinPlan,
};
use crate::{CoreError, DatasetColumn, DatasetSummary};

use super::types::{Aggregation, CrossFilter, FieldRef, SortDirection};

/// Shared execution context passed to every Visual query executor.
pub(super) struct QueryContext<'a> {
    pub conn: &'a Connection,
    pub visual_id: &'a str,
    pub datasets: &'a HashMap<String, DatasetTableRef<'a>>,
    pub relationships: &'a [Relationship],
    pub filters: &'a [CrossFilter],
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

    pub fn finish_plan(&self, plan: JoinPlan) -> PlannedQuery {
        let from_sql = plan.from_and_joins_sql();
        let filter_clause = build_filter_clause(
            self.datasets,
            self.relationships,
            &plan,
            self.filters,
            self.visual_id,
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

pub(super) fn sql_category_expr(
    plan: &JoinPlan,
    dataset_id: &str,
    col_name: &str,
) -> Result<String, CoreError> {
    let qualified = plan.qualified_column(dataset_id, col_name)?;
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

pub(super) fn cmp_opt_f64_nulls_last(
    a: Option<f64>,
    b: Option<f64>,
    direction: SortDirection,
) -> Ordering {
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => {
            let ord = x.partial_cmp(&y).unwrap_or(Ordering::Equal);
            match direction {
                SortDirection::Asc => ord,
                SortDirection::Desc => ord.reverse(),
            }
        }
    }
}
