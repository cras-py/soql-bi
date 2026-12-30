use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::calculated_columns::CalculatedColumn;
use crate::derived_tables::DerivedTableDefinition;
use crate::measures::Measure;
use crate::reporting::FiscalCalendar;
use crate::{CoreError, DatasetSummary, QueryDefinition};

pub const SOFT_QUERY_LIMIT: usize = 20;
pub const DEFAULT_REFRESH_CONCURRENCY: usize = 4;
pub const MAX_REFRESH_CONCURRENCY: usize = 8;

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
    DerivedTable,
    Measure,
    Slicer,
    CalculatedColumn,
    Page,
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

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodePosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataModelSnapshot {
    pub queries: Vec<QueryDefinition>,
    #[serde(default)]
    pub derived_tables: Vec<DerivedTableDefinition>,
    #[serde(default)]
    pub measures: Vec<Measure>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub calculated_columns: Vec<CalculatedColumn>,
    pub datasets: Vec<DatasetSummary>,
    pub relationships: Vec<Relationship>,
    pub warnings: Vec<SchemaDriftWarning>,
    pub query_limit_warning: Option<String>,
    #[serde(default)]
    pub fiscal_calendar: FiscalCalendar,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub model_layout: HashMap<String, NodePosition>,
}

struct PropagationStep<'a> {
    target_dataset_id: &'a str,
    relationship_id: &'a str,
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

    validate_dataset_column(&input.from_dataset_id, from_col, datasets)?;
    validate_dataset_column(&input.to_dataset_id, to_col, datasets)?;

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

    let candidate_id = editing_id
        .map(str::to_string)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut candidate = existing_relationships
        .iter()
        .filter(|rel| Some(rel.id.as_str()) != editing_id)
        .cloned()
        .collect::<Vec<_>>();
    candidate.push(Relationship {
        id: candidate_id,
        from_dataset_id: input.from_dataset_id.clone(),
        from_column: from_col.to_string(),
        to_dataset_id: input.to_dataset_id.clone(),
        to_column: to_col.to_string(),
        filter_direction: input.filter_direction,
    });

    validate_unambiguous_filter_graph(&candidate, datasets)
}

fn validate_dataset_column(
    dataset_id: &str,
    column_name: &str,
    datasets: &HashMap<String, DatasetSummary>,
) -> Result<(), CoreError> {
    let ds = datasets
        .get(dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(dataset_id.to_string()))?;
    if !ds.columns.is_empty()
        && !ds
            .columns
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(column_name))
    {
        return Err(CoreError::InvalidRelationship(format!(
            "column `{column_name}` does not exist on Dataset `{}`",
            ds.name
        )));
    }
    Ok(())
}

/// Validates that filter propagation across active Relationships is both acyclic and
/// unambiguous: from any Dataset, at most one active filter path may reach any other Dataset
/// (a single Bidirectional Relationship `A <-> B` is valid because propagation never bounces
/// immediately back across the same Relationship).
pub fn validate_unambiguous_filter_graph(
    relationships: &[Relationship],
    datasets: &HashMap<String, DatasetSummary>,
) -> Result<(), CoreError> {
    let mut adj: HashMap<&str, Vec<PropagationStep<'_>>> = HashMap::new();
    let mut nodes: HashSet<&str> = HashSet::new();

    for rel in relationships {
        nodes.insert(&rel.from_dataset_id);
        nodes.insert(&rel.to_dataset_id);
        adj.entry(&rel.from_dataset_id)
            .or_default()
            .push(PropagationStep {
                target_dataset_id: &rel.to_dataset_id,
                relationship_id: &rel.id,
            });
        if rel.filter_direction == FilterDirection::Bidirectional {
            adj.entry(&rel.to_dataset_id)
                .or_default()
                .push(PropagationStep {
                    target_dataset_id: &rel.from_dataset_id,
                    relationship_id: &rel.id,
                });
        }
    }

    let dataset_name = |id: &str| {
        datasets
            .get(id)
            .map(|d| d.name.clone())
            .unwrap_or_else(|| id.to_string())
    };

    for &start in &nodes {
        let mut reachable: HashSet<&str> = HashSet::new();
        reachable.insert(start);
        let mut path_nodes: HashSet<&str> = HashSet::new();
        path_nodes.insert(start);
        let mut path_order: Vec<&str> = vec![start];

        if let Some(conflict) = dfs_filter_conflict(
            start,
            None,
            &adj,
            &mut reachable,
            &mut path_nodes,
            &mut path_order,
        ) {
            let names: Vec<String> = conflict.path.into_iter().map(dataset_name).collect();
            let message = if conflict.is_cycle {
                format!(
                    "Relationship creates an ambiguous filter cycle: {}",
                    names.join(" → ")
                )
            } else {
                format!(
                    "Relationship creates an ambiguous multi-path filter propagation to {}: {}",
                    dataset_name(conflict.target),
                    names.join(" → ")
                )
            };
            return Err(CoreError::RelationshipCycle(message));
        }
    }

    Ok(())
}

struct FilterConflict<'a> {
    is_cycle: bool,
    target: &'a str,
    path: Vec<&'a str>,
}

fn dfs_filter_conflict<'a>(
    current: &'a str,
    last_rel_id: Option<&'a str>,
    adj: &HashMap<&'a str, Vec<PropagationStep<'a>>>,
    reachable: &mut HashSet<&'a str>,
    path_nodes: &mut HashSet<&'a str>,
    path_order: &mut Vec<&'a str>,
) -> Option<FilterConflict<'a>> {
    let neighbors = adj.get(current)?;

    for step in neighbors {
        // Never traverse immediately back across the same bidirectional Relationship.
        if last_rel_id == Some(step.relationship_id) {
            continue;
        }
        let next = step.target_dataset_id;
        if path_nodes.contains(next) {
            let start_idx = path_order.iter().position(|&n| n == next).unwrap_or(0);
            let mut cycle = path_order[start_idx..].to_vec();
            cycle.push(next);
            return Some(FilterConflict {
                is_cycle: true,
                target: next,
                path: cycle,
            });
        }
        if !reachable.insert(next) {
            let mut path = path_order.clone();
            path.push(next);
            return Some(FilterConflict {
                is_cycle: false,
                target: next,
                path,
            });
        }
        path_nodes.insert(next);
        path_order.push(next);
        if let Some(conflict) = dfs_filter_conflict(
            next,
            Some(step.relationship_id),
            adj,
            reachable,
            path_nodes,
            path_order,
        ) {
            return Some(conflict);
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
