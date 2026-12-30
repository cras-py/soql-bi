use std::collections::{HashMap, HashSet, VecDeque};

use duckdb::Connection;
use serde::{Deserialize, Serialize};

use crate::data_model::{BrokenReferenceKind, SchemaDriftWarning};
use crate::duckdb_loader::{quote_ident, DuckDbType};
use crate::sql_lexer::{
    tokenize_sql, SqlTokenKind, DISALLOWED_FUNCTIONS, NON_TABLE_FROM_FUNCTIONS,
    SQL_CLAUSE_KEYWORDS, SQL_EXTRACT_PART_WORDS, SQL_LITERAL_PREFIX_WORDS,
};
use crate::{CoreError, DatasetColumn, DatasetSummary, StoredDataset};

const MAX_CALCULATED_COLUMN_NAME_LEN: usize = 128;

const DISALLOWED_CALC_COL_KEYWORDS: &[&str] = &[
    "SELECT",
    "WITH",
    "JOIN",
    "TABLE",
    "OVER",
    "WINDOW",
    "INSERT",
    "UPDATE",
    "DELETE",
    "DROP",
    "CREATE",
    "ALTER",
    "ATTACH",
    "DETACH",
    "COPY",
    "EXPORT",
    "IMPORT",
    "PRAGMA",
    "SET",
    "CALL",
    "LOAD",
    "INSTALL",
    "MERGE",
    "TRUNCATE",
    "VACUUM",
    "CHECKPOINT",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "INTO",
    "VALUES",
    "LIMIT",
    "OFFSET",
    "GROUP",
    "HAVING",
    "ORDER",
    "QUALIFY",
    "FILTER",
    "WITHIN",
];

const DISALLOWED_AGGREGATE_AND_WINDOW_FUNCTIONS: &[&str] = &[
    "sum",
    "count",
    "count_star",
    "avg",
    "mean",
    "min",
    "max",
    "median",
    "mode",
    "stddev",
    "stddev_samp",
    "stddev_pop",
    "var_samp",
    "var_pop",
    "variance",
    "covar_samp",
    "covar_pop",
    "corr",
    "string_agg",
    "group_concat",
    "list",
    "array_agg",
    "listagg",
    "bool_and",
    "bool_or",
    "bit_and",
    "bit_or",
    "bit_xor",
    "first",
    "last",
    "any_value",
    "arbitrary",
    "arg_min",
    "arg_max",
    "min_by",
    "max_by",
    "approx_count_distinct",
    "quantile",
    "quantile_cont",
    "quantile_disc",
    "percentile_cont",
    "percentile_disc",
    "mad",
    "skewness",
    "kurtosis",
    "entropy",
    "product",
    "fsum",
    "kahan_sum",
    "sumkahan",
    "favg",
    "histogram",
    "row_number",
    "rank",
    "dense_rank",
    "percent_rank",
    "cume_dist",
    "ntile",
    "lag",
    "lead",
    "first_value",
    "last_value",
    "nth_value",
    "unnest",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalculatedColumn {
    pub id: String,
    pub dataset_id: String,
    pub name: String,
    pub expression: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCalculatedColumnInput {
    #[serde(default)]
    pub id: Option<String>,
    pub dataset_id: String,
    pub name: String,
    pub expression: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalculatedColumnValidationResult {
    pub valid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duckdb_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalculatedColumnSaveResult {
    pub column: CalculatedColumn,
    pub dataset: DatasetSummary,
}

pub(crate) fn validate_calculated_column_name(raw_name: &str) -> Result<String, CoreError> {
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidCalculatedColumn(
            "Calculated Column name cannot be empty".into(),
        ));
    }
    if trimmed.chars().count() > MAX_CALCULATED_COLUMN_NAME_LEN {
        return Err(CoreError::InvalidCalculatedColumn(format!(
            "Calculated Column name cannot exceed {MAX_CALCULATED_COLUMN_NAME_LEN} characters"
        )));
    }
    if trimmed.contains('\0') {
        return Err(CoreError::InvalidCalculatedColumn(
            "Calculated Column name cannot contain NUL characters".into(),
        ));
    }
    Ok(trimmed.to_string())
}

/// Validates that a Calculated Column expression is a single read-only DuckDB scalar expression
/// over columns of its own raw Dataset (rejecting DDL/DML, subqueries/`SELECT`, file/network
/// functions, aggregate/window functions, semicolons, and table-qualified `a.b` references).
pub fn validate_calculated_column_expression(raw_expression: &str) -> Result<String, CoreError> {
    let trimmed = raw_expression.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidCalculatedColumn(
            "Calculated Column expression cannot be empty".into(),
        ));
    }

    let tokens = tokenize_sql(trimmed).map_err(CoreError::InvalidCalculatedColumn)?;
    if tokens.is_empty() {
        return Err(CoreError::InvalidCalculatedColumn(
            "Calculated Column expression cannot be empty".into(),
        ));
    }

    let mut paren_stack: Vec<bool> = Vec::new();

    for (idx, tok) in tokens.iter().enumerate() {
        match &tok.kind {
            SqlTokenKind::Semicolon => {
                return Err(CoreError::InvalidCalculatedColumn(
                    "semicolons are not allowed in Calculated Column expressions".into(),
                ));
            }
            SqlTokenKind::Dot => {
                let prev_is_ident = idx > 0
                    && matches!(
                        tokens[idx - 1].kind,
                        SqlTokenKind::Word(_) | SqlTokenKind::QuotedIdent(_)
                    );
                let next_is_ident = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::Word(_) | SqlTokenKind::QuotedIdent(_))
                );
                if prev_is_ident || next_is_ident {
                    return Err(CoreError::InvalidCalculatedColumn(
                        "table-qualified references (`a.b`) are not allowed in Calculated Column expressions; reference columns of this Dataset directly (quote flattened Salesforce columns like `\"Account.Name\"`)"
                            .into(),
                    ));
                }
            }
            SqlTokenKind::LParen => {
                let is_non_table_fn = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w)
                            if NON_TABLE_FROM_FUNCTIONS.contains(&w.to_ascii_uppercase().as_str())
                    );
                paren_stack.push(is_non_table_fn);
            }
            SqlTokenKind::RParen => {
                if paren_stack.pop().is_none() {
                    return Err(CoreError::InvalidCalculatedColumn(
                        "unmatched closing parenthesis `)` in Calculated Column expression".into(),
                    ));
                }
            }
            SqlTokenKind::Word(word) => {
                let upper = word.to_ascii_uppercase();
                if DISALLOWED_CALC_COL_KEYWORDS.contains(&upper.as_str()) {
                    return Err(CoreError::InvalidCalculatedColumn(format!(
                        "keyword `{upper}` is not allowed in Calculated Column expressions (use a Derived Table for full SQL queries or a Measure for aggregations)"
                    )));
                }
                if upper == "FROM" && !paren_stack.last().copied().unwrap_or(false) {
                    let prev_is_distinct = idx > 0
                        && matches!(
                            &tokens[idx - 1].kind,
                            SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("DISTINCT")
                        );
                    if !prev_is_distinct {
                        return Err(CoreError::InvalidCalculatedColumn(
                            "keyword `FROM` is not allowed in Calculated Column expressions (expressions are scoped to columns of this Dataset)"
                                .into(),
                        ));
                    }
                }

                let next_is_lparen = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::LParen)
                );
                if next_is_lparen {
                    let lower = word.to_ascii_lowercase();
                    if DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                        return Err(CoreError::InvalidCalculatedColumn(format!(
                            "function `{word}()` is not allowed in Calculated Column expressions"
                        )));
                    }
                    if DISALLOWED_AGGREGATE_AND_WINDOW_FUNCTIONS.contains(&lower.as_str()) {
                        return Err(CoreError::InvalidCalculatedColumn(format!(
                            "aggregate/window function `{word}()` is not allowed in per-row Calculated Columns (author a Measure or Derived Table instead)"
                        )));
                    }
                }
            }
            SqlTokenKind::QuotedIdent(ident) => {
                let next_is_lparen = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::LParen)
                );
                if next_is_lparen {
                    let lower = ident.to_ascii_lowercase();
                    if DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                        return Err(CoreError::InvalidCalculatedColumn(format!(
                            "function `\"{ident}\"()` is not allowed in Calculated Column expressions"
                        )));
                    }
                    if DISALLOWED_AGGREGATE_AND_WINDOW_FUNCTIONS.contains(&lower.as_str()) {
                        return Err(CoreError::InvalidCalculatedColumn(format!(
                            "aggregate/window function `\"{ident}\"()` is not allowed in per-row Calculated Columns (author a Measure or Derived Table instead)"
                        )));
                    }
                }
            }
            _ => {}
        }
    }

    if !paren_stack.is_empty() {
        return Err(CoreError::InvalidCalculatedColumn(
            "unclosed parenthesis `(` in Calculated Column expression".into(),
        ));
    }

    Ok(trimmed.to_string())
}

/// Extracts lowercased column identifiers referenced in a scalar expression, ignoring SQL
/// keywords, function names, type cast targets, comments, and string literals.
pub fn extract_referenced_column_names(expr: &str) -> HashSet<String> {
    let Ok(tokens) = tokenize_sql(expr) else {
        return HashSet::new();
    };
    let mut refs = HashSet::new();
    let mut paren_stack: Vec<bool> = Vec::new();

    for (idx, tok) in tokens.iter().enumerate() {
        match &tok.kind {
            SqlTokenKind::LParen => {
                let is_non_table_fn = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w)
                            if NON_TABLE_FROM_FUNCTIONS.contains(&w.to_ascii_uppercase().as_str())
                    );
                paren_stack.push(is_non_table_fn);
            }
            SqlTokenKind::RParen => {
                paren_stack.pop();
            }
            SqlTokenKind::Word(word) => {
                let upper = word.to_ascii_uppercase();
                let next_is_lparen = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::LParen)
                );
                let prev_is_as = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("AS")
                    );
                let prev_is_colon_cast = idx >= 2
                    && matches!(tokens[idx - 1].kind, SqlTokenKind::Other(':'))
                    && matches!(tokens[idx - 2].kind, SqlTokenKind::Other(':'));
                let prev_is_nulls = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("NULLS")
                    );
                let next_is_string = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::StringLiteral)
                );
                let next_is_from = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::Word(w)) if w.eq_ignore_ascii_case("FROM")
                );

                let is_contextual_keyword = SQL_CLAUSE_KEYWORDS.contains(&upper.as_str())
                    || (next_is_string && SQL_LITERAL_PREFIX_WORDS.contains(&upper.as_str()))
                    || (next_is_from
                        && paren_stack.last().copied().unwrap_or(false)
                        && SQL_EXTRACT_PART_WORDS.contains(&upper.as_str()))
                    || (prev_is_nulls && (upper == "FIRST" || upper == "LAST"));

                if !next_is_lparen && !prev_is_as && !prev_is_colon_cast && !is_contextual_keyword {
                    refs.insert(word.to_ascii_lowercase());
                }
            }
            SqlTokenKind::QuotedIdent(ident) => {
                let next_is_lparen = matches!(
                    tokens.get(idx + 1).map(|t| &t.kind),
                    Some(SqlTokenKind::LParen)
                );
                let prev_is_as = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("AS")
                    );
                if !next_is_lparen && !prev_is_as {
                    refs.insert(ident.to_ascii_lowercase());
                }
            }
            _ => {}
        }
    }

    refs
}

/// Validates that same-Dataset Calculated Column dependencies are acyclic and returns their IDs
/// in deterministic topological evaluation order (dependencies before dependents, preserving
/// declaration order for tie-breaking).
pub fn topological_sort_calculated_columns(
    cols: &[CalculatedColumn],
) -> Result<Vec<String>, CoreError> {
    let mut id_by_lower_name: HashMap<String, &str> = HashMap::new();
    let mut name_by_id: HashMap<&str, &str> = HashMap::new();
    for cc in cols {
        id_by_lower_name.insert(cc.name.to_ascii_lowercase(), cc.id.as_str());
        name_by_id.insert(cc.id.as_str(), cc.name.as_str());
    }

    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut in_degree: HashMap<&str, usize> = HashMap::new();
    for cc in cols {
        dependents.entry(cc.id.as_str()).or_default();
        in_degree.entry(cc.id.as_str()).or_insert(0);
    }

    for cc in cols {
        let refs = extract_referenced_column_names(&cc.expression);
        let mut seen_deps: HashSet<&str> = HashSet::new();
        for ref_name in refs {
            if let Some(&dep_id) = id_by_lower_name.get(&ref_name) {
                if dep_id == cc.id.as_str() {
                    return Err(CoreError::CalculatedColumnCycle(format!(
                        "Calculated Column `{}` cannot reference itself ({} → {})",
                        cc.name, cc.name, cc.name
                    )));
                }
                if seen_deps.insert(dep_id) {
                    dependents.entry(dep_id).or_default().push(cc.id.as_str());
                    *in_degree.entry(cc.id.as_str()).or_insert(0) += 1;
                }
            }
        }
    }

    let mut queue: VecDeque<&str> = VecDeque::new();
    for cc in cols {
        if in_degree[cc.id.as_str()] == 0 {
            queue.push_back(cc.id.as_str());
        }
    }

    let mut ordered = Vec::with_capacity(cols.len());
    while let Some(id) = queue.pop_front() {
        ordered.push(id.to_string());
        if let Some(children) = dependents.get(id) {
            for &child in children {
                let deg = in_degree.get_mut(child).unwrap();
                *deg -= 1;
                if *deg == 0 {
                    queue.push_back(child);
                }
            }
        }
    }

    if ordered.len() != cols.len() {
        let remaining: HashSet<&str> = cols
            .iter()
            .filter(|cc| in_degree[cc.id.as_str()] > 0)
            .map(|cc| cc.id.as_str())
            .collect();
        let cycle_names = find_cycle_path(&remaining, &dependents, &name_by_id);
        return Err(CoreError::CalculatedColumnCycle(format!(
            "Calculated Column creates a dependency cycle: {}",
            cycle_names.join(" → ")
        )));
    }

    Ok(ordered)
}

fn find_cycle_path(
    nodes: &HashSet<&str>,
    dependents: &HashMap<&str, Vec<&str>>,
    name_by_id: &HashMap<&str, &str>,
) -> Vec<String> {
    let mut visited = HashSet::new();
    for &start in nodes {
        if visited.contains(start) {
            continue;
        }
        let mut stack: Vec<&str> = Vec::new();
        let mut on_stack: HashSet<&str> = HashSet::new();
        if let Some(cycle) = dfs_cycle(
            start,
            nodes,
            dependents,
            &mut visited,
            &mut stack,
            &mut on_stack,
        ) {
            return cycle
                .into_iter()
                .map(|id| name_by_id.get(id).copied().unwrap_or(id).to_string())
                .collect();
        }
    }
    nodes
        .iter()
        .map(|id| name_by_id.get(id).copied().unwrap_or(id).to_string())
        .collect()
}

fn dfs_cycle<'a>(
    node: &'a str,
    allowed: &HashSet<&'a str>,
    dependents: &HashMap<&'a str, Vec<&'a str>>,
    visited: &mut HashSet<&'a str>,
    stack: &mut Vec<&'a str>,
    on_stack: &mut HashSet<&'a str>,
) -> Option<Vec<&'a str>> {
    visited.insert(node);
    stack.push(node);
    on_stack.insert(node);

    if let Some(nexts) = dependents.get(node) {
        for &next in nexts {
            if !allowed.contains(next) {
                continue;
            }
            if on_stack.contains(next) {
                let start_idx = stack.iter().position(|&n| n == next).unwrap_or(0);
                let mut cycle = stack[start_idx..].to_vec();
                cycle.push(next);
                return Some(cycle);
            }
            if !visited.contains(next) {
                if let Some(found) = dfs_cycle(next, allowed, dependents, visited, stack, on_stack)
                {
                    return Some(found);
                }
            }
        }
    }

    stack.pop();
    on_stack.remove(node);
    None
}

#[derive(Clone)]
struct CompiledCalcStep {
    id: String,
    name: String,
    expr_sql: String,
    duckdb_type: String,
}

fn build_raw_select_list(raw_cols: &[DatasetColumn]) -> String {
    raw_cols
        .iter()
        .map(|c| quote_ident(&c.name))
        .collect::<Vec<_>>()
        .join(", ")
}

fn build_cte_chain_sql(
    duckdb_table_name: &str,
    raw_cols: &[DatasetColumn],
    steps: &[CompiledCalcStep],
    zero_rows: bool,
) -> (String, String) {
    let raw_select = build_raw_select_list(raw_cols);
    let quoted_table = quote_ident(duckdb_table_name);
    let limit_clause = if zero_rows { " LIMIT 0" } else { "" };

    let mut ctes = Vec::with_capacity(1 + steps.len());
    ctes.push(format!(
        "_cc_s0 AS (SELECT {raw_select} FROM main.{quoted_table}{limit_clause})"
    ));

    let mut prev_cte = "_cc_s0".to_string();
    for (idx, step) in steps.iter().enumerate() {
        let next_cte = format!("_cc_s{}", idx + 1);
        ctes.push(format!(
            "{next_cte} AS (SELECT *, {} AS {} FROM {prev_cte})",
            step.expr_sql,
            quote_ident(&step.name)
        ));
        prev_cte = next_cte;
    }

    (ctes.join(", "), prev_cte)
}

/// Validates a single scalar expression against DuckDB's binder in zero-row mode (`LIMIT 0`),
/// using a `WHERE ((expr) IS NULL OR (expr) IS NOT NULL)` guard so DuckDB itself rejects any
/// aggregate, window, or set-returning function while inferring the exact scalar return type.
fn probe_scalar_expression(
    conn: &Connection,
    duckdb_table_name: &str,
    raw_cols: &[DatasetColumn],
    prior_steps: &[CompiledCalcStep],
    normalized_expr: &str,
) -> Result<(String, String), CoreError> {
    let (cte_sql, last_cte) = build_cte_chain_sql(duckdb_table_name, raw_cols, prior_steps, true);
    let describe_sql = format!(
        "DESCRIBE WITH {cte_sql} \
         SELECT (\n{normalized_expr}\n) AS __calc_val \
         FROM {last_cte} \
         WHERE ((\n{normalized_expr}\n) IS NULL OR (\n{normalized_expr}\n) IS NOT NULL)"
    );
    let raw_type: String = conn
        .query_row(&describe_sql, [], |row| row.get(1))
        .map_err(|err| {
            CoreError::InvalidCalculatedColumn(format!(
                "DuckDB rejected Calculated Column expression: {err}"
            ))
        })?;
    let is_sql_null = raw_type.trim().eq_ignore_ascii_case("SQLNULL");
    let normalized_type = DuckDbType::from_sql(&raw_type).to_sql();
    let wrapped_expr = if is_sql_null {
        format!("CAST((\n{normalized_expr}\n) AS VARCHAR)")
    } else {
        format!("(\n{normalized_expr}\n)")
    };
    Ok((wrapped_expr, normalized_type))
}

/// Validates a candidate Calculated Column (create or edit) against its raw Dataset schema,
/// sibling Calculated Columns (including cycle detection), lexical rules, and DuckDB's zero-row
/// scalar binder. Returns the inferred normalized DuckDB column type on success.
pub(crate) fn validate_calculated_column_candidate(
    conn: &Connection,
    dataset: &StoredDataset,
    candidate: &CalculatedColumn,
    sibling_cols: &[CalculatedColumn],
    allow_empty_name: bool,
) -> Result<String, CoreError> {
    if dataset.summary.is_derived {
        return Err(CoreError::InvalidCalculatedColumn(
            "Calculated Columns can only be added to raw Datasets; edit the Derived Table SQL directly instead"
                .into(),
        ));
    }

    let raw_cols: Vec<DatasetColumn> = dataset
        .summary
        .columns
        .iter()
        .filter(|c| !c.is_calculated)
        .cloned()
        .collect();
    if raw_cols.is_empty() {
        return Err(CoreError::InvalidCalculatedColumn(format!(
            "Dataset `{}` has no columns yet; run its Query first",
            dataset.summary.name
        )));
    }

    let clean_name = if allow_empty_name && candidate.name.trim().is_empty() {
        "__draft_calc_col__".to_string()
    } else {
        validate_calculated_column_name(&candidate.name)?
    };

    if !allow_empty_name || !candidate.name.trim().is_empty() {
        if raw_cols
            .iter()
            .any(|c| c.name.eq_ignore_ascii_case(&clean_name))
        {
            return Err(CoreError::InvalidCalculatedColumn(format!(
                "column `{clean_name}` already exists on raw Dataset `{}`",
                dataset.summary.name
            )));
        }
        if sibling_cols
            .iter()
            .any(|c| c.id != candidate.id && c.name.eq_ignore_ascii_case(&clean_name))
        {
            return Err(CoreError::InvalidCalculatedColumn(format!(
                "a Calculated Column named `{clean_name}` already exists on Dataset `{}`",
                dataset.summary.name
            )));
        }
    }

    let normalized_expr = validate_calculated_column_expression(&candidate.expression)?;

    let mut all_cols: Vec<CalculatedColumn> = sibling_cols
        .iter()
        .filter(|c| c.id != candidate.id)
        .cloned()
        .collect();
    let mut normalized_candidate = candidate.clone();
    normalized_candidate.name = clean_name;
    normalized_candidate.expression = normalized_expr.clone();
    all_cols.push(normalized_candidate);

    // Reject self-cycles and multi-column dependency cycles across the whole Dataset.
    let ordered_ids = topological_sort_calculated_columns(&all_cols)?;
    let by_id: HashMap<&str, &CalculatedColumn> =
        all_cols.iter().map(|c| (c.id.as_str(), c)).collect();

    let raw_names_lower: HashSet<String> = raw_cols
        .iter()
        .map(|c| c.name.to_ascii_lowercase())
        .collect();
    let mut prior_steps: Vec<CompiledCalcStep> = Vec::new();
    let mut materialized_names: HashSet<String> = raw_names_lower;

    for col_id in ordered_ids {
        if col_id == candidate.id {
            let (_wrapped, duckdb_type) = probe_scalar_expression(
                conn,
                &dataset.duckdb_table_name,
                &raw_cols,
                &prior_steps,
                &normalized_expr,
            )?;
            return Ok(duckdb_type);
        }
        let Some(&sibling) = by_id.get(col_id.as_str()) else {
            continue;
        };
        let sibling_lower = sibling.name.to_ascii_lowercase();
        if materialized_names.contains(&sibling_lower) {
            continue;
        }
        let Ok(sib_expr) = validate_calculated_column_expression(&sibling.expression) else {
            continue;
        };
        if let Ok((wrapped, sib_type)) = probe_scalar_expression(
            conn,
            &dataset.duckdb_table_name,
            &raw_cols,
            &prior_steps,
            &sib_expr,
        ) {
            materialized_names.insert(sibling_lower);
            prior_steps.push(CompiledCalcStep {
                id: sibling.id.clone(),
                name: sibling.name.clone(),
                expr_sql: wrapped,
                duckdb_type: sib_type,
            });
        }
    }

    Err(CoreError::InvalidCalculatedColumn(
        "failed to resolve Calculated Column in dependency order".into(),
    ))
}

pub(crate) struct MaterializeCalculatedColumnsOutcome {
    pub columns: Vec<DatasetColumn>,
    /// Map of `calculated_column_id -> Option<String>` (`None` = materialized cleanly, `Some(err)` = failed).
    pub errors_by_id: HashMap<String, Option<String>>,
}

/// Deterministically re-materializes all Calculated Columns for a single raw Dataset onto its
/// DuckDB table via an atomic swap table. Always projects from raw SOQL columns first so raw
/// data is preserved across edits, deletes, and SOQL refreshes.
///
/// When `required_column_id` is `Some(id)` (during `save_calculated_column`), any runtime error
/// caused by that column aborts without swapping the table and returns `Err(InvalidCalculatedColumn)`.
/// Otherwise (during Query refresh or Workbook open), invalid/colliding columns record `last_error`
/// while raw data and healthy Calculated Columns materialize intact.
pub(crate) fn materialize_dataset_calculated_columns(
    conn: &Connection,
    dataset: &StoredDataset,
    dataset_calc_cols: &[CalculatedColumn],
    required_column_id: Option<&str>,
) -> Result<MaterializeCalculatedColumnsOutcome, CoreError> {
    let raw_cols: Vec<DatasetColumn> = dataset
        .summary
        .columns
        .iter()
        .filter(|c| !c.is_calculated)
        .cloned()
        .collect();

    let mut errors_by_id: HashMap<String, Option<String>> = dataset_calc_cols
        .iter()
        .map(|c| (c.id.clone(), None))
        .collect();

    if dataset.summary.is_derived || raw_cols.is_empty() {
        for c in dataset_calc_cols {
            errors_by_id.insert(
                c.id.clone(),
                Some(format!(
                    "Dataset `{}` has no raw columns to materialize Calculated Column `{}`",
                    dataset.summary.name, c.name
                )),
            );
        }
        return Ok(MaterializeCalculatedColumnsOutcome {
            columns: raw_cols,
            errors_by_id,
        });
    }

    if dataset_calc_cols.is_empty() {
        // Re-project to raw columns only when calculated columns were deleted.
        let has_stale_calc = dataset.summary.columns.iter().any(|c| c.is_calculated);
        if has_stale_calc {
            execute_atomic_cte_swap(conn, &dataset.duckdb_table_name, &raw_cols, &[])?;
        }
        return Ok(MaterializeCalculatedColumnsOutcome {
            columns: raw_cols,
            errors_by_id,
        });
    }

    let ordered_ids = match topological_sort_calculated_columns(dataset_calc_cols) {
        Ok(ids) => ids,
        Err(err) => {
            if required_column_id.is_some() {
                return Err(err);
            }
            for c in dataset_calc_cols {
                errors_by_id.insert(c.id.clone(), Some(err.to_string()));
            }
            return Ok(MaterializeCalculatedColumnsOutcome {
                columns: raw_cols,
                errors_by_id,
            });
        }
    };

    let by_id: HashMap<&str, &CalculatedColumn> = dataset_calc_cols
        .iter()
        .map(|c| (c.id.as_str(), c))
        .collect();
    let raw_names_lower: HashSet<String> = raw_cols
        .iter()
        .map(|c| c.name.to_ascii_lowercase())
        .collect();

    let mut valid_steps: Vec<CompiledCalcStep> = Vec::new();
    let mut materialized_names: HashSet<String> = raw_names_lower.clone();
    let mut failed_names: HashMap<String, String> = HashMap::new();

    for col_id in ordered_ids {
        let Some(&cc) = by_id.get(col_id.as_str()) else {
            continue;
        };
        let lower_name = cc.name.to_ascii_lowercase();

        if raw_names_lower.contains(&lower_name) {
            let msg = format!(
                "Calculated Column `{}` collides with a raw column on Dataset `{}`",
                cc.name, dataset.summary.name
            );
            if required_column_id == Some(cc.id.as_str()) {
                return Err(CoreError::InvalidCalculatedColumn(msg));
            }
            // Record drift on the colliding Calculated Column without poisoning `failed_names`,
            // because the preserved raw Salesforce column of that name remains valid and usable.
            errors_by_id.insert(cc.id.clone(), Some(msg));
            continue;
        }
        if materialized_names.contains(&lower_name) {
            let msg = format!(
                "duplicate Calculated Column name `{}` on Dataset `{}`",
                cc.name, dataset.summary.name
            );
            if required_column_id == Some(cc.id.as_str()) {
                return Err(CoreError::InvalidCalculatedColumn(msg));
            }
            errors_by_id.insert(cc.id.clone(), Some(msg));
            continue;
        }

        let failed_dep = extract_referenced_column_names(&cc.expression)
            .into_iter()
            .find_map(|dep| failed_names.get(&dep).cloned());
        if let Some(upstream_name) = failed_dep {
            let msg = format!(
                "depends on Calculated Column `{upstream_name}` which failed to materialize"
            );
            if required_column_id == Some(cc.id.as_str()) {
                return Err(CoreError::InvalidCalculatedColumn(msg));
            }
            errors_by_id.insert(cc.id.clone(), Some(msg));
            failed_names.insert(lower_name, cc.name.clone());
            continue;
        }

        let normalized_expr = match validate_calculated_column_expression(&cc.expression) {
            Ok(expr) => expr,
            Err(err) => {
                if required_column_id == Some(cc.id.as_str()) {
                    return Err(err);
                }
                errors_by_id.insert(cc.id.clone(), Some(err.to_string()));
                failed_names.insert(lower_name, cc.name.clone());
                continue;
            }
        };

        match probe_scalar_expression(
            conn,
            &dataset.duckdb_table_name,
            &raw_cols,
            &valid_steps,
            &normalized_expr,
        ) {
            Ok((wrapped, duckdb_type)) => {
                materialized_names.insert(lower_name);
                valid_steps.push(CompiledCalcStep {
                    id: cc.id.clone(),
                    name: cc.name.clone(),
                    expr_sql: wrapped,
                    duckdb_type,
                });
                errors_by_id.insert(cc.id.clone(), None);
            }
            Err(err) => {
                if required_column_id == Some(cc.id.as_str()) {
                    return Err(err);
                }
                errors_by_id.insert(cc.id.clone(), Some(err.to_string()));
                failed_names.insert(lower_name, cc.name.clone());
            }
        }
    }

    // Fast path: materialize all valid Calculated Columns in one vectorized DuckDB pass.
    let final_steps =
        match execute_atomic_cte_swap(conn, &dataset.duckdb_table_name, &raw_cols, &valid_steps) {
            Ok(()) => valid_steps,
            Err(_batch_err) => {
                // Slow fallback: isolate runtime evaluation failures (e.g., invalid CAST on a
                // real row) per column so healthy columns still materialize cleanly.
                let mut accepted: Vec<CompiledCalcStep> = Vec::new();
                let mut runtime_failed_names: HashMap<String, String> = HashMap::new();
                for step in valid_steps {
                    let cc = by_id[step.id.as_str()];
                    let failed_dep = extract_referenced_column_names(&cc.expression)
                        .into_iter()
                        .find_map(|dep| runtime_failed_names.get(&dep).cloned());
                    if let Some(upstream_name) = failed_dep {
                        let msg = format!(
                        "depends on Calculated Column `{upstream_name}` which failed to evaluate"
                    );
                        if required_column_id == Some(step.id.as_str()) {
                            return Err(CoreError::InvalidCalculatedColumn(msg));
                        }
                        errors_by_id.insert(step.id.clone(), Some(msg));
                        runtime_failed_names
                            .insert(step.name.to_ascii_lowercase(), step.name.clone());
                        continue;
                    }

                    let mut trial = accepted.clone();
                    trial.push(step.clone());
                    if let Err(step_err) =
                        test_materialize_cte(conn, &dataset.duckdb_table_name, &raw_cols, &trial)
                    {
                        if required_column_id == Some(step.id.as_str()) {
                            return Err(CoreError::InvalidCalculatedColumn(format!(
                            "Calculated Column `{}` failed to evaluate on Dataset rows: {step_err}",
                            step.name
                        )));
                        }
                        errors_by_id.insert(
                            step.id.clone(),
                            Some(format!("failed to evaluate on Dataset rows: {step_err}")),
                        );
                        runtime_failed_names
                            .insert(step.name.to_ascii_lowercase(), step.name.clone());
                    } else {
                        accepted.push(step);
                    }
                }
                execute_atomic_cte_swap(conn, &dataset.duckdb_table_name, &raw_cols, &accepted)?;
                accepted
            }
        };

    let mut out_cols = raw_cols;
    for step in final_steps {
        out_cols.push(DatasetColumn {
            name: step.name,
            duckdb_type: step.duckdb_type,
            salesforce_type: None,
            is_calculated: true,
        });
    }

    Ok(MaterializeCalculatedColumnsOutcome {
        columns: out_cols,
        errors_by_id,
    })
}

fn test_materialize_cte(
    conn: &Connection,
    duckdb_table_name: &str,
    raw_cols: &[DatasetColumn],
    steps: &[CompiledCalcStep],
) -> Result<(), CoreError> {
    let swap_name = format!("cc_probe_{}", uuid::Uuid::new_v4().simple());
    let quoted_swap = quote_ident(&swap_name);
    let (cte_sql, last_cte) = build_cte_chain_sql(duckdb_table_name, raw_cols, steps, false);
    let create_sql =
        format!("CREATE TEMP TABLE {quoted_swap} AS WITH {cte_sql} SELECT * FROM {last_cte}");
    let res = conn.execute(&create_sql, []);
    let _ = conn.execute(&format!("DROP TABLE IF EXISTS temp.main.{quoted_swap}"), []);
    res.map(|_| ())
        .map_err(|err| CoreError::InvalidCalculatedColumn(err.to_string()))
}

fn execute_atomic_cte_swap(
    conn: &Connection,
    duckdb_table_name: &str,
    raw_cols: &[DatasetColumn],
    steps: &[CompiledCalcStep],
) -> Result<(), CoreError> {
    let swap_name = format!("cc_tmp_{}", uuid::Uuid::new_v4().simple());
    let quoted_swap = quote_ident(&swap_name);
    let (cte_sql, last_cte) = build_cte_chain_sql(duckdb_table_name, raw_cols, steps, false);
    let create_swap =
        format!("CREATE TABLE main.{quoted_swap} AS WITH {cte_sql} SELECT * FROM {last_cte}");
    if let Err(err) = conn.execute(&create_swap, []) {
        let _ = conn.execute(&format!("DROP TABLE IF EXISTS main.{quoted_swap}"), []);
        return Err(CoreError::InvalidCalculatedColumn(err.to_string()));
    }

    let quoted_target = quote_ident(duckdb_table_name);
    conn.execute_batch(&format!(
        "BEGIN TRANSACTION; \
         DROP TABLE IF EXISTS main.{quoted_target}; \
         ALTER TABLE main.{quoted_swap} RENAME TO {quoted_target}; \
         COMMIT;"
    ))
    .map_err(|err| {
        let _ = conn.execute_batch("ROLLBACK;");
        let _ = conn.execute(&format!("DROP TABLE IF EXISTS main.{quoted_swap}"), []);
        CoreError::Engine(err)
    })?;
    Ok(())
}

pub fn compute_calculated_column_drift_warnings(
    calculated_columns: &[CalculatedColumn],
    datasets: &HashMap<String, DatasetSummary>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();
    for cc in calculated_columns {
        match datasets.get(&cc.dataset_id) {
            None => {
                warnings.push(SchemaDriftWarning {
                    target_kind: BrokenReferenceKind::CalculatedColumn,
                    target_id: cc.id.clone(),
                    dataset_id: cc.dataset_id.clone(),
                    dataset_name: cc.dataset_id.clone(),
                    missing_column: String::new(),
                    message: format!(
                        "Calculated Column `{}` references missing Dataset `{}`",
                        cc.name, cc.dataset_id
                    ),
                });
            }
            Some(ds) => {
                if let Some(ref err) = cc.last_error {
                    warnings.push(SchemaDriftWarning {
                        target_kind: BrokenReferenceKind::CalculatedColumn,
                        target_id: cc.id.clone(),
                        dataset_id: ds.id.clone(),
                        dataset_name: ds.name.clone(),
                        missing_column: String::new(),
                        message: format!(
                            "Calculated Column `{}` on Dataset `{}` failed to materialize: {err}",
                            cc.name, ds.name
                        ),
                    });
                }
            }
        }
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(id: &str, name: &str, expr: &str) -> CalculatedColumn {
        CalculatedColumn {
            id: id.into(),
            dataset_id: "ds-1".into(),
            name: name.into(),
            expression: expr.into(),
            last_error: None,
        }
    }

    #[test]
    fn lexical_validator_accepts_scalar_sql_and_rejects_aggregates_windows_and_dml() {
        assert!(validate_calculated_column_expression(
            "CASE WHEN Amount > 100 THEN \"Account.Name\" ELSE 'Small' END"
        )
        .is_ok());
        assert!(validate_calculated_column_expression("EXTRACT(YEAR FROM CloseDate)").is_ok());
        assert!(validate_calculated_column_expression("GREATEST(Amount, 0)").is_ok());

        for bad in [
            "",
            "SUM(Amount)",
            "\"sum\"(Amount)",
            "COUNT(*)",
            "ROW_NUMBER() OVER (ORDER BY Id)",
            "SELECT Amount",
            "Amount; DROP TABLE x",
            "read_csv('a.csv')",
            "Opportunities.Amount",
            "(Amount + 1",
        ] {
            assert!(
                validate_calculated_column_expression(bad).is_err(),
                "expected `{bad}` to fail lexical validation"
            );
        }
    }

    #[test]
    fn topological_sort_orders_dependencies_deterministically_and_detects_cycles() {
        let cols = vec![
            mk("c2", "Label", "Tier || ' deal'"),
            mk(
                "c1",
                "Tier",
                "CASE WHEN Amount > 500 THEN 'Big' ELSE 'Small' END",
            ),
            mk("c3", "Independent", "UPPER(Name)"),
        ];
        let order = topological_sort_calculated_columns(&cols).expect("acyclic sort");
        assert_eq!(order, vec!["c1", "c3", "c2"]);

        let cyclic = vec![mk("a", "ColA", "ColB + 1"), mk("b", "ColB", "ColA + 1")];
        assert!(matches!(
            topological_sort_calculated_columns(&cyclic),
            Err(CoreError::CalculatedColumnCycle(_))
        ));
    }
}
