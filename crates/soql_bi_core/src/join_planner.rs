use std::collections::{HashMap, HashSet};

use crate::data_model::Relationship;
use crate::duckdb_loader::{quote_ident, select_expr_for_qualified_column};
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
    base_duckdb_table: String,
    aliases: HashMap<String, String>,
    joins: Vec<JoinStep>,
}

impl JoinPlan {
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
        base_duckdb_table: base_entry.duckdb_table_name.to_string(),
        aliases,
        joins,
    })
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
