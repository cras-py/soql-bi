use std::collections::{HashMap, HashSet};

use crate::data_model::{FilterDirection, Relationship};
use crate::duckdb_loader::{quote_ident, select_expr_for_qualified_column, DuckDbType};
use crate::reporting::date_bucketing::{
    date_bucket_to_iso_range_with_calendar, is_iso_date_only, next_iso_day,
};
use crate::reporting::{
    CrossFilter, DrillThroughFilter, DrillThroughFilterCondition, FieldRef, FiscalCalendar,
    PageSlicer, SlicerSelection, VisualFilter, VisualFilterCondition,
};
use crate::{CoreError, DatasetColumn, DatasetSummary};

#[derive(Debug, Clone, Copy)]
pub struct DatasetTableRef<'a> {
    pub summary: &'a DatasetSummary,
    pub duckdb_table_name: &'a str,
}

#[derive(Debug, Clone)]
struct JoinStep {
    parent_alias: String,
    parent_duckdb_table: String,
    child_alias: String,
    child_join_col: String,
    parent_join_col: String,
}

#[derive(Debug, Clone)]
pub struct JoinPlan {
    base_dataset_id: String,
    base_duckdb_table: String,
    aliases: HashMap<String, String>,
    joins: Vec<JoinStep>,
}

impl JoinPlan {
    pub fn base_dataset_id(&self) -> &str {
        &self.base_dataset_id
    }

    pub fn alias_for(&self, dataset_id: &str) -> Result<&str, CoreError> {
        self.aliases
            .get(dataset_id)
            .map(String::as_str)
            .ok_or_else(|| CoreError::DatasetNotFound(dataset_id.to_string()))
    }

    pub fn qualified_column(&self, dataset_id: &str, col_name: &str) -> Result<String, CoreError> {
        let alias = self.alias_for(dataset_id)?;
        Ok(format!("{alias}.{}", quote_ident(col_name)))
    }

    pub fn select_expr(&self, dataset_id: &str, col: &DatasetColumn) -> Result<String, CoreError> {
        let alias = self.alias_for(dataset_id)?;
        Ok(select_expr_for_qualified_column(Some(alias), col))
    }

    pub fn from_and_joins_sql(&self) -> String {
        let mut sql = format!("{} AS t0", quote_ident(&self.base_duckdb_table));
        for step in &self.joins {
            sql.push_str(&format!(
                " LEFT JOIN {} AS {} ON {}.{} = {}.{}",
                quote_ident(&step.parent_duckdb_table),
                step.parent_alias,
                step.child_alias,
                quote_ident(&step.child_join_col),
                step.parent_alias,
                quote_ident(&step.parent_join_col),
            ));
        }
        sql
    }
}

pub fn resolve_dataset_column<'a>(
    dataset: &'a DatasetSummary,
    col_name: &str,
) -> Result<&'a DatasetColumn, CoreError> {
    dataset
        .columns
        .iter()
        .find(|c| c.name.eq_ignore_ascii_case(col_name))
        .ok_or_else(|| CoreError::VisualColumnMissing {
            dataset_name: dataset.name.clone(),
            column: col_name.to_string(),
        })
}

/// Plans a non-fan-out DuckDB join tree over Data Model `Relationships` (`from` = 1-side,
/// `to` = many-side). Every hop follows `many → 1` (`LEFT JOIN`) from the grain `Dataset`
/// so aggregated value fields are never double-counted and column names never collide across Datasets.
pub fn build_join_plan(
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    required_datasets: &[&str],
    preferred_grain: Option<&str>,
) -> Result<JoinPlan, CoreError> {
    let mut unique_required: Vec<&str> = Vec::new();
    for &ds_id in required_datasets {
        if !unique_required.contains(&ds_id) {
            if !datasets.contains_key(ds_id) {
                return Err(CoreError::DatasetNotFound(ds_id.to_string()));
            }
            unique_required.push(ds_id);
        }
    }

    if unique_required.is_empty() {
        return Err(CoreError::InvalidVisual(
            "Visual must reference at least one Dataset".into(),
        ));
    }

    // Build `many → 1` adjacency list: child (to_dataset_id) -> Relationships pointing to parent (from_dataset_id).
    let mut many_to_one: HashMap<&str, Vec<&Relationship>> = HashMap::new();
    for rel in relationships {
        many_to_one
            .entry(rel.to_dataset_id.as_str())
            .or_default()
            .push(rel);
    }

    let dataset_name = |id: &str| -> String {
        datasets
            .get(id)
            .map(|d| d.summary.name.clone())
            .unwrap_or_else(|| id.to_string())
    };

    let (base_id, paths_to_targets): (&str, Vec<Vec<&Relationship>>) = match preferred_grain {
        Some(grain_id) => {
            if !datasets.contains_key(grain_id) {
                return Err(CoreError::DatasetNotFound(grain_id.to_string()));
            }
            let mut paths = Vec::new();
            for &target_id in &unique_required {
                if target_id == grain_id {
                    continue;
                }
                let found = find_many_to_one_paths(grain_id, target_id, &many_to_one);
                match found.len() {
                    1 => paths.push(found.into_iter().next().unwrap()),
                    0 => {
                        let reverse = find_many_to_one_paths(target_id, grain_id, &many_to_one);
                        if !reverse.is_empty() {
                            return Err(CoreError::InvalidVisual(format!(
                                "Aggregating `{}` by `{}` crosses a 1 → many Relationship and would duplicate `{}` rows. Aggregate a field from `{}` instead, or review the Relationship direction in the Data Model view.",
                                dataset_name(grain_id),
                                dataset_name(target_id),
                                dataset_name(grain_id),
                                dataset_name(target_id),
                            )));
                        }
                        if are_connected_undirected(grain_id, target_id, relationships) {
                            return Err(CoreError::InvalidVisual(format!(
                                "Cannot aggregate `{}` by `{}` directly because they sit on separate many-to-many branches in the Data Model (ambiguous grain).",
                                dataset_name(grain_id),
                                dataset_name(target_id),
                            )));
                        }
                        return Err(CoreError::InvalidVisual(format!(
                            "No Relationship path connects `{}` to `{}` in the Data Model. Add a Relationship in the Data Model view to combine fields across these Datasets.",
                            dataset_name(grain_id),
                            dataset_name(target_id),
                        )));
                    }
                    _ => {
                        return Err(CoreError::InvalidVisual(format!(
                            "Multiple ambiguous Relationship paths connect `{}` to `{}`.",
                            dataset_name(grain_id),
                            dataset_name(target_id),
                        )));
                    }
                }
            }
            (grain_id, paths)
        }
        None => {
            // Table / row-level Visual: find a unique grain Dataset among the referenced Datasets
            // that can reach every other referenced Dataset via a unique many → 1 path.
            let mut candidates: Vec<(&str, Vec<Vec<&Relationship>>)> = Vec::new();
            for &candidate in &unique_required {
                let mut candidate_paths = Vec::new();
                let mut ok = true;
                for &target in &unique_required {
                    if target == candidate {
                        continue;
                    }
                    let found = find_many_to_one_paths(candidate, target, &many_to_one);
                    if found.len() == 1 {
                        candidate_paths.push(found.into_iter().next().unwrap());
                    } else {
                        ok = false;
                        break;
                    }
                }
                if ok {
                    candidates.push((candidate, candidate_paths));
                }
            }

            if candidates.len() == 1 {
                candidates.into_iter().next().unwrap()
            } else {
                let names: Vec<String> =
                    unique_required.iter().map(|id| dataset_name(id)).collect();
                return Err(CoreError::InvalidVisual(format!(
                    "Cannot combine fields from {} in a single Visual: no unique many → 1 Relationship path links them to a common grain Dataset. Add or review Relationships in the Data Model view.",
                    names.join(", ")
                )));
            }
        }
    };

    let base_entry = datasets
        .get(base_id)
        .ok_or_else(|| CoreError::DatasetNotFound(base_id.to_string()))?;

    let mut aliases: HashMap<String, String> = HashMap::new();
    aliases.insert(base_id.to_string(), "t0".to_string());
    let mut joins: Vec<JoinStep> = Vec::new();
    let mut next_alias_idx: usize = 1;

    for path in paths_to_targets {
        let mut current_ds_id = base_id;
        for rel in path {
            let parent_ds_id = rel.from_dataset_id.as_str();
            if !aliases.contains_key(parent_ds_id) {
                let child_entry = datasets
                    .get(current_ds_id)
                    .ok_or_else(|| CoreError::DatasetNotFound(current_ds_id.to_string()))?;
                let parent_entry = datasets
                    .get(parent_ds_id)
                    .ok_or_else(|| CoreError::DatasetNotFound(parent_ds_id.to_string()))?;

                let child_col = resolve_dataset_column(child_entry.summary, &rel.to_column)?;
                let parent_col = resolve_dataset_column(parent_entry.summary, &rel.from_column)?;

                let child_alias = aliases[current_ds_id].clone();
                let parent_alias = format!("t{next_alias_idx}");
                next_alias_idx += 1;

                aliases.insert(parent_ds_id.to_string(), parent_alias.clone());
                joins.push(JoinStep {
                    parent_alias,
                    parent_duckdb_table: parent_entry.duckdb_table_name.to_string(),
                    child_alias,
                    child_join_col: child_col.name.clone(),
                    parent_join_col: parent_col.name.clone(),
                });
            }
            current_ds_id = parent_ds_id;
        }
    }

    Ok(JoinPlan {
        base_dataset_id: base_id.to_string(),
        base_duckdb_table: base_entry.duckdb_table_name.to_string(),
        aliases,
        joins,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub enum FilterPredicate {
    Categorical {
        values: Vec<String>,
        /// When `exclude` is `false`, includes `NULL` (`(Blank)`) rows.
        /// When `exclude` is `true`, excludes `NULL` (`(Blank)`) rows.
        include_null: bool,
        exclude: bool,
    },
    NumericRange {
        min: Option<f64>,
        max: Option<f64>,
    },
    DateRange {
        start: Option<String>,
        end: Option<String>,
    },
    /// Union of inclusive ISO date ranges (used for date-bucketed Top-N Visual Filters).
    DateRanges {
        ranges: Vec<(String, String)>,
        include_null: bool,
    },
    /// Unsatisfiable predicate emitted when a Top-N Visual Filter evaluates to zero qualifying keys.
    MatchNone,
}

#[derive(Debug, Clone)]
pub struct FilterSpec {
    pub source_visual_id: String,
    pub source_slicer_id: String,
    pub field: FieldRef,
    pub predicate: FilterPredicate,
}

fn datum_to_predicate(
    field: &FieldRef,
    value: Option<&str>,
    fiscal_calendar: &FiscalCalendar,
) -> FilterPredicate {
    match (&field.date_granularity, value) {
        (Some(granularity), Some(bucket)) => {
            if let Some((start, end)) =
                date_bucket_to_iso_range_with_calendar(*granularity, bucket, fiscal_calendar)
            {
                FilterPredicate::DateRange {
                    start: Some(start),
                    end: Some(end),
                }
            } else {
                FilterPredicate::Categorical {
                    values: vec![bucket.to_string()],
                    include_null: false,
                    exclude: false,
                }
            }
        }
        (_, Some(v)) => FilterPredicate::Categorical {
            values: vec![v.to_string()],
            include_null: false,
            exclude: false,
        },
        (_, None) => FilterPredicate::Categorical {
            values: vec![],
            include_null: true,
            exclude: false,
        },
    }
}

fn slicer_selection_to_predicate(selection: &SlicerSelection) -> Option<FilterPredicate> {
    if !selection.is_active() {
        return None;
    }
    Some(match selection {
        SlicerSelection::Categorical {
            values,
            include_null,
        } => FilterPredicate::Categorical {
            values: values.clone(),
            include_null: *include_null,
            exclude: false,
        },
        SlicerSelection::NumericRange { min, max } => FilterPredicate::NumericRange {
            min: min.filter(|v| v.is_finite()),
            max: max.filter(|v| v.is_finite()),
        },
        SlicerSelection::DateRange { start, end } => FilterPredicate::DateRange {
            start: start
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            end: end
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
        },
    })
}

impl FilterSpec {
    pub fn from_cross_filter(filter: &CrossFilter) -> Self {
        Self::from_cross_filter_with_calendar(filter, &FiscalCalendar::default())
    }

    pub fn from_cross_filter_with_calendar(
        filter: &CrossFilter,
        fiscal_calendar: &FiscalCalendar,
    ) -> Self {
        let predicate = datum_to_predicate(&filter.field, filter.value.as_deref(), fiscal_calendar);
        Self {
            source_visual_id: filter.source_visual_id.clone(),
            source_slicer_id: String::new(),
            field: filter.field.clone(),
            predicate,
        }
    }

    pub fn from_drill_through_filter_with_calendar(
        filter: &DrillThroughFilter,
        fiscal_calendar: &FiscalCalendar,
    ) -> Option<Self> {
        let predicate = match &filter.condition {
            DrillThroughFilterCondition::Datum { value } => {
                datum_to_predicate(&filter.field, value.as_deref(), fiscal_calendar)
            }
            DrillThroughFilterCondition::Slicer { selection } => {
                slicer_selection_to_predicate(selection)?
            }
        };
        Some(Self {
            source_visual_id: String::new(),
            source_slicer_id: String::new(),
            field: filter.field.clone(),
            predicate,
        })
    }

    pub fn from_page_slicer(slicer: &PageSlicer) -> Option<Self> {
        let selection = slicer.selection.as_ref()?;
        let predicate = slicer_selection_to_predicate(selection)?;
        Some(Self {
            source_visual_id: String::new(),
            source_slicer_id: slicer.id.clone(),
            field: slicer.field.clone(),
            predicate,
        })
    }

    pub fn from_visual_filter(filter: &VisualFilter) -> Option<Self> {
        if !filter.is_active() {
            return None;
        }
        let predicate = match &filter.condition {
            VisualFilterCondition::Categorical {
                values,
                include_null,
                exclude,
            } => FilterPredicate::Categorical {
                values: values.clone(),
                include_null: *include_null,
                exclude: *exclude,
            },
            VisualFilterCondition::NumericRange { min, max } => FilterPredicate::NumericRange {
                min: min.filter(|v| v.is_finite()),
                max: max.filter(|v| v.is_finite()),
            },
            VisualFilterCondition::DateRange { start, end } => FilterPredicate::DateRange {
                start: start
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                end: end
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            },
            VisualFilterCondition::TopN { .. } => return None,
        };
        Some(Self {
            source_visual_id: String::new(),
            source_slicer_id: String::new(),
            field: filter.field.clone(),
            predicate,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct FilterSqlClause {
    pub where_sql: String,
    pub params: Vec<String>,
    pub applied_count: usize,
    pub applied_indices: Vec<usize>,
}

#[derive(Debug, Clone, Copy)]
struct PropagationHop<'a> {
    relationship_id: &'a str,
    next_dataset_id: &'a str,
    source_key_col: &'a str,
    target_key_col: &'a str,
    is_forward: bool,
}

#[derive(Default)]
struct FilterTreeNode<'a> {
    direct_predicates: Vec<(String, Vec<String>)>,
    upstream_children: HashMap<&'a str, PropagationHop<'a>>,
}

/// Translates Page-scoped `CrossFilter`s into a parameterized DuckDB `WHERE` clause
/// scoped to a target Visual's `JoinPlan`.
pub fn build_filter_clause(
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    plan: &JoinPlan,
    filters: &[CrossFilter],
    current_visual_id: &str,
) -> FilterSqlClause {
    let specs: Vec<FilterSpec> = filters.iter().map(FilterSpec::from_cross_filter).collect();
    build_filter_clause_from_specs(
        datasets,
        relationships,
        plan,
        &specs,
        current_visual_id,
        None,
    )
}

/// Translates generalized `FilterSpec`s (both persisted Page Slicers and ephemeral click
/// `CrossFilter`s) into a parameterized DuckDB `WHERE` clause scoped to `plan`.
///
/// Propagation strictly obeys each `Relationship`'s `FilterDirection`:
/// - `Single`: filters flow `from → to` (`1 → many`) only.
/// - `Bidirectional`: filters flow in both directions without bouncing back across the same Relationship.
///
/// Filters traversing shared upstream Datasets are combined inside the same subquery tree
/// so multiple filters on a many-side Dataset never produce false-positive intersections,
/// and semi-joins (`IN (SELECT ...)`) prevent row fan-out or double-counting.
pub fn build_filter_clause_from_specs(
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    plan: &JoinPlan,
    filters: &[FilterSpec],
    current_visual_id: &str,
    current_slicer_id: Option<&str>,
) -> FilterSqlClause {
    let mut root_predicates: Vec<String> = Vec::new();
    let mut root_params: Vec<String> = Vec::new();
    let mut applied_count: usize = 0;
    let mut applied_indices: Vec<usize> = Vec::new();

    let mut tree: HashMap<&str, FilterTreeNode<'_>> = HashMap::new();

    for (filter_idx, filter) in filters.iter().enumerate() {
        if !filter.source_visual_id.is_empty() && filter.source_visual_id == current_visual_id {
            continue;
        }
        if let Some(sid) = current_slicer_id {
            if !filter.source_slicer_id.is_empty() && filter.source_slicer_id == sid {
                continue;
            }
        }
        if !filter.field.is_non_empty() {
            continue;
        }
        let Some(filter_entry) = datasets.get(&filter.field.dataset_id) else {
            continue;
        };
        let Ok(filter_col) = resolve_dataset_column(filter_entry.summary, &filter.field.column)
        else {
            continue;
        };

        // Fast path: if the filtered Dataset is already joined into this Visual's `many → 1`
        // JoinPlan (including the grain `t0` itself), predicate directly on that alias.
        if let Ok(alias) = plan.alias_for(&filter.field.dataset_id) {
            let col_expr = format!("{alias}.{}", quote_ident(&filter_col.name));
            let Some((pred, mut bound)) =
                build_predicate_sql(&col_expr, filter_col, &filter.predicate)
            else {
                continue;
            };
            root_predicates.push(pred);
            root_params.append(&mut bound);
            applied_count += 1;
            applied_indices.push(filter_idx);
            continue;
        }

        // Otherwise, find the active filter propagation path from `filter.field.dataset_id`
        // to the Visual's grain Dataset `t0`.
        let Some(hops) = find_filter_propagation_path(
            &filter.field.dataset_id,
            plan.base_dataset_id(),
            relationships,
        ) else {
            // No active propagation path (e.g., blocked by single-direction Relationship or unrelated branch).
            continue;
        };

        if !validate_hop_chain(filter.field.dataset_id.as_str(), &hops, datasets) {
            continue;
        }

        if matches!(filter.predicate, FilterPredicate::MatchNone) {
            root_predicates.push("1 = 0".to_string());
            applied_count += 1;
            applied_indices.push(filter_idx);
            continue;
        }

        // Special handling for `(Blank)` / `NULL` inclusion or non-blank value exclusion along a pure
        // forward `1 → many` chain so orphan child rows (whose parent key is NULL or unmatched) match
        // consistently with `LEFT JOIN`.
        if hops.iter().all(|h| h.is_forward) {
            let forward_override = match &filter.predicate {
                FilterPredicate::Categorical {
                    values,
                    include_null: true,
                    exclude: false,
                } => build_forward_nullable_match_predicate(
                    filter.field.dataset_id.as_str(),
                    filter_col,
                    if values.is_empty() {
                        None
                    } else {
                        Some(FilterPredicate::Categorical {
                            values: values.clone(),
                            include_null: false,
                            exclude: false,
                        })
                    }
                    .as_ref(),
                    &hops,
                    datasets,
                ),
                FilterPredicate::Categorical {
                    values,
                    include_null: false,
                    exclude: true,
                } if !values.is_empty() => build_forward_match_predicate(
                    filter.field.dataset_id.as_str(),
                    filter_col,
                    &FilterPredicate::Categorical {
                        values: values.clone(),
                        include_null: false,
                        exclude: false,
                    },
                    &hops,
                    datasets,
                    true,
                ),
                FilterPredicate::DateRanges {
                    ranges,
                    include_null: true,
                } => build_forward_nullable_match_predicate(
                    filter.field.dataset_id.as_str(),
                    filter_col,
                    if ranges.is_empty() {
                        None
                    } else {
                        Some(FilterPredicate::DateRanges {
                            ranges: ranges.clone(),
                            include_null: false,
                        })
                    }
                    .as_ref(),
                    &hops,
                    datasets,
                ),
                _ => None,
            };
            if let Some((pred, mut pred_params)) = forward_override {
                root_predicates.push(pred);
                root_params.append(&mut pred_params);
                applied_count += 1;
                applied_indices.push(filter_idx);
                continue;
            }
        }

        let base_col_expr = quote_ident(&filter_col.name);
        let Some(pred) = build_predicate_sql(&base_col_expr, filter_col, &filter.predicate) else {
            continue;
        };
        tree.entry(filter_entry.summary.id.as_str())
            .or_default()
            .direct_predicates
            .push(pred);

        let mut src_id = filter_entry.summary.id.as_str();
        for hop in hops {
            tree.entry(hop.next_dataset_id)
                .or_default()
                .upstream_children
                .entry(src_id)
                .or_insert(hop);
            src_id = hop.next_dataset_id;
        }
        applied_count += 1;
        applied_indices.push(filter_idx);
    }

    if let Some(root_node) = tree.get(plan.base_dataset_id()) {
        let mut children: Vec<(&str, PropagationHop<'_>)> = root_node
            .upstream_children
            .iter()
            .map(|(&id, &h)| (id, h))
            .collect();
        children.sort_by_key(|(id, _)| *id);
        for (child_id, hop) in children {
            if let Some((pred, mut child_params)) =
                compile_filter_subtree(child_id, hop, true, &tree, datasets)
            {
                root_predicates.push(pred);
                root_params.append(&mut child_params);
            }
        }
    }

    if root_predicates.is_empty() {
        FilterSqlClause::default()
    } else {
        FilterSqlClause {
            where_sql: format!(" WHERE {}", root_predicates.join(" AND ")),
            params: root_params,
            applied_count,
            applied_indices,
        }
    }
}

fn validate_hop_chain(
    start_ds_id: &str,
    hops: &[PropagationHop<'_>],
    datasets: &HashMap<String, DatasetTableRef<'_>>,
) -> bool {
    let mut src_id = start_ds_id;
    for hop in hops {
        let (Some(src_entry), Some(dst_entry)) =
            (datasets.get(src_id), datasets.get(hop.next_dataset_id))
        else {
            return false;
        };
        if resolve_dataset_column(src_entry.summary, hop.source_key_col).is_err()
            || resolve_dataset_column(dst_entry.summary, hop.target_key_col).is_err()
        {
            return false;
        }
        src_id = hop.next_dataset_id;
    }
    true
}

fn build_forward_blank_predicate(
    start_ds_id: &str,
    filter_col: &DatasetColumn,
    hops: &[PropagationHop<'_>],
    datasets: &HashMap<String, DatasetTableRef<'_>>,
) -> Option<String> {
    let mut non_null_subquery: Option<String> = None;
    let mut src_id = start_ds_id;

    for (idx, hop) in hops.iter().enumerate() {
        let src_entry = datasets.get(src_id)?;
        let dst_entry = datasets.get(hop.next_dataset_id)?;
        let src_key = resolve_dataset_column(src_entry.summary, hop.source_key_col).ok()?;
        let dst_key = resolve_dataset_column(dst_entry.summary, hop.target_key_col).ok()?;

        let src_table = quote_ident(src_entry.duckdb_table_name);
        let src_key_ident = quote_ident(&src_key.name);
        let dst_key_ident = quote_ident(&dst_key.name);

        let subq = match non_null_subquery {
            None => {
                let col_ident = quote_ident(&filter_col.name);
                format!(
                    "SELECT {src_key_ident} FROM {src_table} WHERE {src_key_ident} IS NOT NULL AND {col_ident} IS NOT NULL"
                )
            }
            Some(prev_subq) => {
                let prev_hop = &hops[idx - 1];
                let prev_dst_key =
                    resolve_dataset_column(src_entry.summary, prev_hop.target_key_col).ok()?;
                let prev_dst_ident = quote_ident(&prev_dst_key.name);
                format!(
                    "SELECT {src_key_ident} FROM {src_table} WHERE {src_key_ident} IS NOT NULL AND {prev_dst_ident} IN ({prev_subq})"
                )
            }
        };

        if idx + 1 == hops.len() {
            return Some(format!(
                "(t0.{dst_key_ident} IS NULL OR t0.{dst_key_ident} NOT IN ({subq}))"
            ));
        }

        non_null_subquery = Some(subq);
        src_id = hop.next_dataset_id;
    }

    None
}

fn build_forward_nullable_match_predicate(
    start_ds_id: &str,
    filter_col: &DatasetColumn,
    non_null_predicate: Option<&FilterPredicate>,
    hops: &[PropagationHop<'_>],
    datasets: &HashMap<String, DatasetTableRef<'_>>,
) -> Option<(String, Vec<String>)> {
    let blank_pred = build_forward_blank_predicate(start_ds_id, filter_col, hops, datasets)?;
    match non_null_predicate {
        None => Some((blank_pred, Vec::new())),
        Some(pred) => {
            let (match_pred, params) = build_forward_match_predicate(
                start_ds_id,
                filter_col,
                pred,
                hops,
                datasets,
                false,
            )?;
            Some((format!("({match_pred} OR {blank_pred})"), params))
        }
    }
}

fn build_forward_match_predicate(
    start_ds_id: &str,
    filter_col: &DatasetColumn,
    non_null_predicate: &FilterPredicate,
    hops: &[PropagationHop<'_>],
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    negate: bool,
) -> Option<(String, Vec<String>)> {
    let mut current_subq: Option<String> = None;
    let mut params: Vec<String> = Vec::new();
    let mut src_id = start_ds_id;

    for (idx, hop) in hops.iter().enumerate() {
        let src_entry = datasets.get(src_id)?;
        let dst_entry = datasets.get(hop.next_dataset_id)?;
        let src_key = resolve_dataset_column(src_entry.summary, hop.source_key_col).ok()?;
        let dst_key = resolve_dataset_column(dst_entry.summary, hop.target_key_col).ok()?;

        let src_table = quote_ident(src_entry.duckdb_table_name);
        let src_key_ident = quote_ident(&src_key.name);
        let dst_key_ident = quote_ident(&dst_key.name);

        let subq = match current_subq {
            None => {
                let col_ident = quote_ident(&filter_col.name);
                let (pred_sql, mut bound) =
                    build_predicate_sql(&col_ident, filter_col, non_null_predicate)?;
                params.append(&mut bound);
                format!(
                    "SELECT {src_key_ident} FROM {src_table} WHERE {src_key_ident} IS NOT NULL AND {pred_sql}"
                )
            }
            Some(prev_subq) => {
                let prev_hop = &hops[idx - 1];
                let prev_dst_key =
                    resolve_dataset_column(src_entry.summary, prev_hop.target_key_col).ok()?;
                let prev_dst_ident = quote_ident(&prev_dst_key.name);
                format!(
                    "SELECT {src_key_ident} FROM {src_table} WHERE {src_key_ident} IS NOT NULL AND {prev_dst_ident} IN ({prev_subq})"
                )
            }
        };

        if idx + 1 == hops.len() {
            let final_sql = if negate {
                format!("(t0.{dst_key_ident} IS NULL OR t0.{dst_key_ident} NOT IN ({subq}))")
            } else {
                format!("t0.{dst_key_ident} IN ({subq})")
            };
            return Some((final_sql, params));
        }

        current_subq = Some(subq);
        src_id = hop.next_dataset_id;
    }

    None
}

fn compile_filter_subtree(
    child_ds_id: &str,
    hop_into_parent: PropagationHop<'_>,
    parent_is_root: bool,
    tree: &HashMap<&str, FilterTreeNode<'_>>,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
) -> Option<(String, Vec<String>)> {
    let child_entry = datasets.get(child_ds_id)?;
    let parent_entry = datasets.get(hop_into_parent.next_dataset_id)?;
    let src_key =
        resolve_dataset_column(child_entry.summary, hop_into_parent.source_key_col).ok()?;
    let dst_key =
        resolve_dataset_column(parent_entry.summary, hop_into_parent.target_key_col).ok()?;

    let mut child_preds: Vec<String> = Vec::new();
    let mut child_params: Vec<String> = Vec::new();

    if let Some(node) = tree.get(child_ds_id) {
        for (pred, bound) in &node.direct_predicates {
            child_preds.push(pred.clone());
            child_params.extend(bound.iter().cloned());
        }
        let mut grand_children: Vec<(&str, PropagationHop<'_>)> = node
            .upstream_children
            .iter()
            .map(|(&id, &h)| (id, h))
            .collect();
        grand_children.sort_by_key(|(id, _)| *id);
        for (gc_id, gc_hop) in grand_children {
            if let Some((gc_pred, mut gc_params)) =
                compile_filter_subtree(gc_id, gc_hop, false, tree, datasets)
            {
                child_preds.push(gc_pred);
                child_params.append(&mut gc_params);
            }
        }
    }

    if child_preds.is_empty() {
        return None;
    }

    let child_table = quote_ident(child_entry.duckdb_table_name);
    let src_key_ident = quote_ident(&src_key.name);
    let dst_key_expr = if parent_is_root {
        format!("t0.{}", quote_ident(&dst_key.name))
    } else {
        quote_ident(&dst_key.name)
    };

    let sql = format!(
        "{dst_key_expr} IN (SELECT {src_key_ident} FROM {child_table} WHERE {})",
        child_preds.join(" AND ")
    );
    Some((sql, child_params))
}

fn build_predicate_sql(
    col_expr: &str,
    col: &DatasetColumn,
    predicate: &FilterPredicate,
) -> Option<(String, Vec<String>)> {
    let col_type = DuckDbType::from_sql(&col.duckdb_type);
    match predicate {
        FilterPredicate::Categorical {
            values,
            include_null,
            exclude,
        } => {
            if values.is_empty() && !include_null {
                return None;
            }
            let mut params = Vec::with_capacity(values.len());
            let values_clause = if values.is_empty() {
                None
            } else {
                let (lhs, placeholder) = match col_type {
                    DuckDbType::BigInt => {
                        (col_expr.to_string(), "TRY_CAST(? AS BIGINT)".to_string())
                    }
                    DuckDbType::Double => {
                        (col_expr.to_string(), "TRY_CAST(? AS DOUBLE)".to_string())
                    }
                    DuckDbType::Decimal { precision, scale } => (
                        col_expr.to_string(),
                        format!("TRY_CAST(? AS DECIMAL({precision},{scale}))"),
                    ),
                    DuckDbType::Boolean => {
                        (col_expr.to_string(), "TRY_CAST(? AS BOOLEAN)".to_string())
                    }
                    DuckDbType::Varchar | DuckDbType::Date | DuckDbType::TimestampTz => {
                        (format!("CAST({col_expr} AS VARCHAR)"), "?".to_string())
                    }
                };
                for v in values {
                    params.push(v.clone());
                }
                if *exclude {
                    if values.len() == 1 {
                        Some(format!("{lhs} != {placeholder}"))
                    } else {
                        let placeholders = vec![placeholder; values.len()].join(", ");
                        Some(format!("{lhs} NOT IN ({placeholders})"))
                    }
                } else if values.len() == 1 {
                    Some(format!("{lhs} = {placeholder}"))
                } else {
                    let placeholders = vec![placeholder; values.len()].join(", ");
                    Some(format!("{lhs} IN ({placeholders})"))
                }
            };

            let sql = if *exclude {
                match (values_clause, *include_null) {
                    (Some(clause), true) => format!("({col_expr} IS NOT NULL AND {clause})"),
                    (Some(clause), false) => format!("({col_expr} IS NULL OR {clause})"),
                    (None, true) => format!("{col_expr} IS NOT NULL"),
                    (None, false) => return None,
                }
            } else {
                match (values_clause, *include_null) {
                    (Some(clause), true) => format!("({clause} OR {col_expr} IS NULL)"),
                    (Some(clause), false) => clause,
                    (None, true) => format!("{col_expr} IS NULL"),
                    (None, false) => return None,
                }
            };
            Some((sql, params))
        }
        FilterPredicate::NumericRange { min, max } => {
            let min_val = min.filter(|v| v.is_finite());
            let max_val = max.filter(|v| v.is_finite());
            if min_val.is_none() && max_val.is_none() {
                return None;
            }
            let mut clauses = Vec::new();
            let mut params = Vec::new();
            if let Some(lo) = min_val {
                clauses.push(format!(
                    "CAST({col_expr} AS DOUBLE) >= TRY_CAST(? AS DOUBLE)"
                ));
                params.push(lo.to_string());
            }
            if let Some(hi) = max_val {
                clauses.push(format!(
                    "CAST({col_expr} AS DOUBLE) <= TRY_CAST(? AS DOUBLE)"
                ));
                params.push(hi.to_string());
            }
            let sql = if clauses.len() == 1 {
                clauses.remove(0)
            } else {
                format!("({})", clauses.join(" AND "))
            };
            Some((sql, params))
        }
        FilterPredicate::DateRange { start, end } => {
            build_date_range_sql(col_expr, &col_type, start.as_deref(), end.as_deref())
        }
        FilterPredicate::DateRanges {
            ranges,
            include_null,
        } => {
            if ranges.is_empty() && !include_null {
                return None;
            }
            let mut branches = Vec::with_capacity(ranges.len() + usize::from(*include_null));
            let mut params = Vec::with_capacity(ranges.len() * 2);
            for (start, end) in ranges {
                if let Some((sql, mut bound)) =
                    build_date_range_sql(col_expr, &col_type, Some(start), Some(end))
                {
                    branches.push(sql);
                    params.append(&mut bound);
                }
            }
            if *include_null {
                branches.push(format!("{col_expr} IS NULL"));
            }
            if branches.is_empty() {
                return None;
            }
            let sql = if branches.len() == 1 {
                branches.remove(0)
            } else {
                format!("({})", branches.join(" OR "))
            };
            Some((sql, params))
        }
        FilterPredicate::MatchNone => Some(("1 = 0".to_string(), Vec::new())),
    }
}

fn build_date_range_sql(
    col_expr: &str,
    col_type: &DuckDbType,
    start: Option<&str>,
    end: Option<&str>,
) -> Option<(String, Vec<String>)> {
    let start_str = start.map(str::trim).filter(|s| !s.is_empty());
    let end_str = end.map(str::trim).filter(|s| !s.is_empty());
    if start_str.is_none() && end_str.is_none() {
        return None;
    }
    let mut clauses = Vec::new();
    let mut params = Vec::new();

    let push_bound =
        |clauses: &mut Vec<String>, params: &mut Vec<String>, is_start: bool, val: &str| {
            let op = if is_start { ">=" } else { "<=" };
            match col_type {
                DuckDbType::Date => {
                    clauses.push(format!("{col_expr} {op} TRY_CAST(? AS DATE)"));
                    params.push(val.to_string());
                }
                DuckDbType::TimestampTz => {
                    if is_iso_date_only(val) {
                        if is_start {
                            clauses.push(format!("{col_expr} >= TRY_CAST(? AS TIMESTAMPTZ)"));
                            params.push(format!("{val}T00:00:00Z"));
                        } else if let Some(next_day) = next_iso_day(val) {
                            clauses.push(format!("{col_expr} < TRY_CAST(? AS TIMESTAMPTZ)"));
                            params.push(format!("{next_day}T00:00:00Z"));
                        } else {
                            clauses.push(format!("{col_expr} <= TRY_CAST(? AS TIMESTAMPTZ)"));
                            params.push(format!("{val}T23:59:59.999999Z"));
                        }
                    } else {
                        clauses.push(format!("{col_expr} {op} TRY_CAST(? AS TIMESTAMPTZ)"));
                        params.push(val.to_string());
                    }
                }
                _ => {
                    clauses.push(format!("CAST({col_expr} AS VARCHAR) {op} ?"));
                    params.push(val.to_string());
                }
            }
        };

    if let Some(s) = start_str {
        push_bound(&mut clauses, &mut params, true, s);
    }
    if let Some(e) = end_str {
        push_bound(&mut clauses, &mut params, false, e);
    }

    let sql = if clauses.len() == 1 {
        clauses.remove(0)
    } else {
        format!("({})", clauses.join(" AND "))
    };
    Some((sql, params))
}

fn find_filter_propagation_path<'a>(
    start: &'a str,
    target: &'a str,
    relationships: &'a [Relationship],
) -> Option<Vec<PropagationHop<'a>>> {
    if start == target {
        return Some(vec![]);
    }

    let mut adj: HashMap<&'a str, Vec<PropagationHop<'a>>> = HashMap::new();
    for rel in relationships {
        adj.entry(rel.from_dataset_id.as_str())
            .or_default()
            .push(PropagationHop {
                relationship_id: rel.id.as_str(),
                next_dataset_id: rel.to_dataset_id.as_str(),
                source_key_col: rel.from_column.as_str(),
                target_key_col: rel.to_column.as_str(),
                is_forward: true,
            });
        if rel.filter_direction == FilterDirection::Bidirectional {
            adj.entry(rel.to_dataset_id.as_str())
                .or_default()
                .push(PropagationHop {
                    relationship_id: rel.id.as_str(),
                    next_dataset_id: rel.from_dataset_id.as_str(),
                    source_key_col: rel.to_column.as_str(),
                    target_key_col: rel.from_column.as_str(),
                    is_forward: false,
                });
        }
    }

    let mut visited: HashSet<&'a str> = HashSet::new();
    visited.insert(start);
    let mut path: Vec<PropagationHop<'a>> = Vec::new();
    if dfs_filter_path(start, target, None, &adj, &mut visited, &mut path) {
        Some(path)
    } else {
        None
    }
}

fn dfs_filter_path<'a>(
    current: &'a str,
    target: &'a str,
    last_rel_id: Option<&'a str>,
    adj: &HashMap<&'a str, Vec<PropagationHop<'a>>>,
    visited: &mut HashSet<&'a str>,
    path: &mut Vec<PropagationHop<'a>>,
) -> bool {
    let Some(hops) = adj.get(current) else {
        return false;
    };
    for hop in hops {
        if last_rel_id == Some(hop.relationship_id) {
            continue;
        }
        let next = hop.next_dataset_id;
        if next == target {
            path.push(*hop);
            return true;
        }
        if visited.insert(next) {
            path.push(*hop);
            if dfs_filter_path(next, target, Some(hop.relationship_id), adj, visited, path) {
                return true;
            }
            path.pop();
            visited.remove(next);
        }
    }
    false
}

fn are_connected_undirected(start: &str, target: &str, relationships: &[Relationship]) -> bool {
    if start == target {
        return true;
    }
    let mut adj: HashMap<&str, Vec<&str>> = HashMap::new();
    for rel in relationships {
        adj.entry(rel.from_dataset_id.as_str())
            .or_default()
            .push(rel.to_dataset_id.as_str());
        adj.entry(rel.to_dataset_id.as_str())
            .or_default()
            .push(rel.from_dataset_id.as_str());
    }
    let mut visited: HashSet<&str> = HashSet::new();
    let mut stack: Vec<&str> = vec![start];
    visited.insert(start);
    while let Some(node) = stack.pop() {
        if let Some(neighbors) = adj.get(node) {
            for &next in neighbors {
                if next == target {
                    return true;
                }
                if visited.insert(next) {
                    stack.push(next);
                }
            }
        }
    }
    false
}

fn find_many_to_one_paths<'a>(
    start: &'a str,
    target: &'a str,
    many_to_one: &HashMap<&'a str, Vec<&'a Relationship>>,
) -> Vec<Vec<&'a Relationship>> {
    let mut results = Vec::new();
    let mut visited: HashSet<&'a str> = HashSet::new();
    visited.insert(start);
    let mut current_path: Vec<&'a Relationship> = Vec::new();
    dfs_many_to_one(
        start,
        target,
        many_to_one,
        &mut visited,
        &mut current_path,
        &mut results,
    );
    results
}

fn dfs_many_to_one<'a>(
    current: &'a str,
    target: &'a str,
    many_to_one: &HashMap<&'a str, Vec<&'a Relationship>>,
    visited: &mut HashSet<&'a str>,
    path: &mut Vec<&'a Relationship>,
    results: &mut Vec<Vec<&'a Relationship>>,
) {
    if results.len() >= 2 {
        return;
    }
    let Some(rels) = many_to_one.get(current) else {
        return;
    };
    for &rel in rels {
        let next = rel.from_dataset_id.as_str();
        if next == target {
            let mut full = path.clone();
            full.push(rel);
            results.push(full);
            if results.len() >= 2 {
                return;
            }
            continue;
        }
        if visited.insert(next) {
            path.push(rel);
            dfs_many_to_one(next, target, many_to_one, visited, path, results);
            path.pop();
            visited.remove(next);
        }
    }
}
