use std::collections::{HashMap, HashSet};

use crate::data_model::{FilterDirection, Relationship};
use crate::duckdb_loader::{quote_ident, select_expr_for_qualified_column, DuckDbType};
use crate::reporting::CrossFilter;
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
    direct_predicates: Vec<(String, Option<String>)>,
    upstream_children: HashMap<&'a str, PropagationHop<'a>>,
}

/// Translates Page-scoped `CrossFilter`s into a parameterized DuckDB `WHERE` clause
/// scoped to a target Visual's `JoinPlan`.
///
/// Propagation strictly obeys each `Relationship`'s `FilterDirection`:
/// - `Single`: filters flow `from → to` (`1 → many`) only.
/// - `Bidirectional`: filters flow in both directions without bouncing back across the same Relationship.
///
/// Filters traversing shared upstream Datasets are combined inside the same subquery tree
/// so multiple filters on a many-side Dataset never produce false-positive intersections,
/// and semi-joins (`IN (SELECT ...)`) prevent row fan-out or double-counting.
pub fn build_filter_clause(
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    plan: &JoinPlan,
    filters: &[CrossFilter],
    current_visual_id: &str,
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
            let (pred, bound) =
                build_value_predicate(&col_expr, filter_col, filter.value.as_deref());
            root_predicates.push(pred);
            if let Some(val) = bound {
                root_params.push(val);
            }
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

        // Special handling for `(Blank)` / `NULL` propagating along a pure forward `1 → many` chain
        // so orphan child rows (whose parent key is NULL or unmatched) match consistently with `LEFT JOIN`.
        if filter.value.is_none() && hops.iter().all(|h| h.is_forward) {
            if let Some(pred) = build_forward_blank_predicate(
                filter.field.dataset_id.as_str(),
                filter_col,
                &hops,
                datasets,
            ) {
                root_predicates.push(pred);
                applied_count += 1;
                applied_indices.push(filter_idx);
                continue;
            }
        }

        let base_col_expr = quote_ident(&filter_col.name);
        let pred = build_value_predicate(&base_col_expr, filter_col, filter.value.as_deref());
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
            if let Some(val) = bound {
                child_params.push(val.clone());
            }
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

fn build_value_predicate(
    col_expr: &str,
    col: &DatasetColumn,
    value: Option<&str>,
) -> (String, Option<String>) {
    let Some(val) = value else {
        return (format!("{col_expr} IS NULL"), None);
    };

    let sql = match DuckDbType::from_sql(&col.duckdb_type) {
        DuckDbType::BigInt => format!("{col_expr} = TRY_CAST(? AS BIGINT)"),
        DuckDbType::Double => format!("{col_expr} = TRY_CAST(? AS DOUBLE)"),
        DuckDbType::Decimal { precision, scale } => {
            format!("{col_expr} = TRY_CAST(? AS DECIMAL({precision},{scale}))")
        }
        DuckDbType::Boolean => format!("{col_expr} = TRY_CAST(? AS BOOLEAN)"),
        DuckDbType::Varchar | DuckDbType::Date | DuckDbType::TimestampTz => {
            format!("CAST({col_expr} AS VARCHAR) = ?")
        }
    };
    (sql, Some(val.to_string()))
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
