use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::{CoreError, DatasetSummary, QueryDefinition};

pub const SOFT_QUERY_LIMIT: usize = 20;
pub const DEFAULT_REFRESH_CONCURRENCY: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilterDirection {
    #[default]
    Single,
    Bidirectional,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relationship {
    pub id: String,
    pub from_dataset_id: String,
    pub from_column: String,
    pub to_dataset_id: String,
    pub to_column: String,
    pub filter_direction: FilterDirection,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipInput {
    pub from_dataset_id: String,
    pub from_column: String,
    pub to_dataset_id: String,
    pub to_column: String,
    #[serde(default)]
    pub filter_direction: FilterDirection,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokenReferenceKind {
    Relationship,
    Visual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaDriftWarning {
    pub target_kind: BrokenReferenceKind,
    pub target_id: String,
    pub dataset_id: String,
    pub dataset_name: String,
    pub missing_column: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshFailure {
    pub query_id: String,
    pub dataset_name: String,
    pub error: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshAllOutcome {
    pub refreshed: Vec<DatasetSummary>,
    pub failures: Vec<RefreshFailure>,
    pub warnings: Vec<SchemaDriftWarning>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataModelSnapshot {
    pub queries: Vec<QueryDefinition>,
    pub datasets: Vec<DatasetSummary>,
    pub relationships: Vec<Relationship>,
    pub warnings: Vec<SchemaDriftWarning>,
    pub query_limit_warning: Option<String>,
}

pub fn query_limit_warning(query_count: usize) -> Option<String> {
    if query_count > SOFT_QUERY_LIMIT {
        Some(format!(
            "This Workbook has {query_count} Queries (recommended soft limit is {SOFT_QUERY_LIMIT} to keep refreshes and Salesforce API usage predictable)."
        ))
    } else {
        None
    }
}

pub fn validate_relationship_input(
    input: &RelationshipInput,
    datasets: &HashMap<String, DatasetSummary>,
    existing_relationships: &[Relationship],
    editing_id: Option<&str>,
) -> Result<(), CoreError> {
    if input.from_dataset_id == input.to_dataset_id {
        return Err(CoreError::InvalidRelationship(
            "a Relationship cannot link a Dataset to itself".into(),
        ));
    }

    let from_col = input.from_column.trim();
    let to_col = input.to_column.trim();
    if from_col.is_empty() || to_col.is_empty() {
        return Err(CoreError::InvalidRelationship(
            "Relationship columns cannot be empty".into(),
        ));
    }

    let from_ds = datasets
        .get(&input.from_dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(input.from_dataset_id.clone()))?;
    let to_ds = datasets
        .get(&input.to_dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(input.to_dataset_id.clone()))?;

    if !from_ds.columns.is_empty()
        && !from_ds
            .columns
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(from_col))
    {
        return Err(CoreError::InvalidRelationship(format!(
            "column `{from_col}` does not exist on Dataset `{}`",
            from_ds.name
        )));
    }

    if !to_ds.columns.is_empty()
        && !to_ds
            .columns
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(to_col))
    {
        return Err(CoreError::InvalidRelationship(format!(
            "column `{to_col}` does not exist on Dataset `{}`",
            to_ds.name
        )));
    }

    let duplicate = existing_relationships.iter().any(|rel| {
        Some(rel.id.as_str()) != editing_id
            && rel.from_dataset_id == input.from_dataset_id
            && rel.to_dataset_id == input.to_dataset_id
            && rel.from_column.eq_ignore_ascii_case(from_col)
            && rel.to_column.eq_ignore_ascii_case(to_col)
    });
    if duplicate {
        return Err(CoreError::InvalidRelationship(
            "an identical Relationship already exists between these columns".into(),
        ));
    }

    let mut candidate = existing_relationships
        .iter()
        .filter(|rel| Some(rel.id.as_str()) != editing_id)
        .cloned()
        .collect::<Vec<_>>();
    candidate.push(Relationship {
        id: editing_id.unwrap_or("__candidate__").to_string(),
        from_dataset_id: input.from_dataset_id.clone(),
        from_column: from_col.to_string(),
        to_dataset_id: input.to_dataset_id.clone(),
        to_column: to_col.to_string(),
        filter_direction: input.filter_direction,
    });

    validate_acyclic_filter_graph(&candidate, datasets)
}

/// Validates that filter propagation along active Relationships contains no directed cycle
/// of distinct Relationships (a single Bidirectional Relationship `A <-> B` is valid because
/// filter propagation never immediately bounces back across the same Relationship edge).
pub fn validate_acyclic_filter_graph(
    relationships: &[Relationship],
    datasets: &HashMap<String, DatasetSummary>,
) -> Result<(), CoreError> {
    let mut adj: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
    let mut nodes: HashSet<&str> = HashSet::new();

    for rel in relationships {
        nodes.insert(&rel.from_dataset_id);
        nodes.insert(&rel.to_dataset_id);
        adj.entry(&rel.from_dataset_id)
            .or_default()
            .push((&rel.to_dataset_id, &rel.id));
        if rel.filter_direction == FilterDirection::Bidirectional {
            adj.entry(&rel.to_dataset_id)
                .or_default()
                .push((&rel.from_dataset_id, &rel.id));
        }
    }

    for start in &nodes {
        let mut path_nodes: HashSet<&str> = HashSet::new();
        let mut path_order: Vec<&str> = Vec::new();
        path_nodes.insert(start);
        path_order.push(start);

        if let Some(cycle) = dfs_cycle(start, None, &adj, &mut path_nodes, &mut path_order) {
            let names: Vec<String> = cycle
                .into_iter()
                .map(|id| {
                    datasets
                        .get(id)
                        .map(|d| d.name.clone())
                        .unwrap_or_else(|| id.to_string())
                })
                .collect();
            return Err(CoreError::RelationshipCycle(format!(
                "Relationship creates an ambiguous filter cycle: {}",
                names.join(" → ")
            )));
        }
    }

    Ok(())
}

fn dfs_cycle<'a>(
    current: &'a str,
    last_rel_id: Option<&'a str>,
    adj: &HashMap<&'a str, Vec<(&'a str, &'a str)>>,
    path_nodes: &mut HashSet<&'a str>,
    path_order: &mut Vec<&'a str>,
) -> Option<Vec<&'a str>> {
    let neighbors = adj.get(current)?;

    for &(next, rel_id) in neighbors {
        // Never traverse immediately back across the same bidirectional Relationship edge.
        if last_rel_id == Some(rel_id) {
            continue;
        }
        if path_nodes.contains(next) {
            let start_idx = path_order.iter().position(|&n| n == next).unwrap_or(0);
            let mut cycle = path_order[start_idx..].to_vec();
            cycle.push(next);
            return Some(cycle);
        }
        path_nodes.insert(next);
        path_order.push(next);
        if let Some(cycle) = dfs_cycle(next, Some(rel_id), adj, path_nodes, path_order) {
            return Some(cycle);
        }
        path_order.pop();
        path_nodes.remove(next);
    }

    None
}

pub fn compute_schema_drift_warnings(
    relationships: &[Relationship],
    datasets: &HashMap<String, DatasetSummary>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();

    for rel in relationships {
        check_relationship_endpoint(
            rel,
            &rel.from_dataset_id,
            &rel.from_column,
            datasets,
            &mut warnings,
        );
        check_relationship_endpoint(
            rel,
            &rel.to_dataset_id,
            &rel.to_column,
            datasets,
            &mut warnings,
        );
    }

    warnings
}

fn check_relationship_endpoint(
    rel: &Relationship,
    dataset_id: &str,
    column_name: &str,
    datasets: &HashMap<String, DatasetSummary>,
    warnings: &mut Vec<SchemaDriftWarning>,
) {
    match datasets.get(dataset_id) {
        None => {
            warnings.push(SchemaDriftWarning {
                target_kind: BrokenReferenceKind::Relationship,
                target_id: rel.id.clone(),
                dataset_id: dataset_id.to_string(),
                dataset_name: dataset_id.to_string(),
                missing_column: column_name.to_string(),
                message: format!(
                    "Relationship references missing Dataset `{dataset_id}` (column `{column_name}`)"
                ),
            });
        }
        Some(ds) => {
            let exists = ds
                .columns
                .iter()
                .any(|c| c.name.eq_ignore_ascii_case(column_name));
            if !exists {
                warnings.push(SchemaDriftWarning {
                    target_kind: BrokenReferenceKind::Relationship,
                    target_id: rel.id.clone(),
                    dataset_id: ds.id.clone(),
                    dataset_name: ds.name.clone(),
                    missing_column: column_name.to_string(),
                    message: format!(
                        "Column `{column_name}` is missing on Dataset `{}` after refresh; update the Query or Relationship",
                        ds.name
                    ),
                });
            }
        }
    }
}
