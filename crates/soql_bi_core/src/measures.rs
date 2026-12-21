use std::collections::{HashMap, HashSet};

use duckdb::Connection;
use serde::{Deserialize, Serialize};

use crate::data_model::{BrokenReferenceKind, SchemaDriftWarning};
use crate::duckdb_loader::{quote_ident, DuckDbType};
use crate::reporting::NumberFormat;
use crate::sql_lexer::{
    scan_sql_comment_or_literal, tokenize_sql, SkippedSpan, SqlTokenKind, DISALLOWED_FUNCTIONS,
    NON_TABLE_FROM_FUNCTIONS,
};
use crate::{CoreError, DatasetColumn, StoredDataset};

const MAX_MEASURE_EXPANSION_DEPTH: usize = 32;
const MAX_EXPANDED_MEASURE_BYTES: usize = 65_536;

const DISALLOWED_MEASURE_KEYWORDS: &[&str] = &[
    "SELECT",
    "WITH",
    "JOIN",
    "TABLE",
    "OVER",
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
    "WINDOW",
];

/// Genuine SQL clause / boolean keywords that should never be rewritten as unquoted columns.
/// Contextual words like `DATE`, `YEAR`, `MONTH`, `DAY`, `TEXT`, `FIRST`, `LAST` are handled
/// contextually so unquoted columns with those names still get alias-qualified.
const SQL_CLAUSE_KEYWORDS: &[&str] = &[
    "TRUE",
    "FALSE",
    "NULL",
    "CASE",
    "WHEN",
    "THEN",
    "ELSE",
    "END",
    "AND",
    "OR",
    "NOT",
    "IS",
    "IN",
    "LIKE",
    "ILIKE",
    "SIMILAR",
    "TO",
    "BETWEEN",
    "CAST",
    "TRY_CAST",
    "AS",
    "DISTINCT",
    "ALL",
    "FILTER",
    "WHERE",
    "FROM",
    "FOR",
    "LEADING",
    "TRAILING",
    "BOTH",
    "ASC",
    "DESC",
    "NULLS",
    "INF",
    "NAN",
];

const SQL_LITERAL_PREFIX_WORDS: &[&str] = &["DATE", "TIME", "TIMESTAMP", "TIMESTAMPTZ", "INTERVAL"];

const SQL_EXTRACT_PART_WORDS: &[&str] = &[
    "YEAR", "YEARS", "QUARTER", "MONTH", "MONTHS", "WEEK", "DAY", "DAYS", "HOUR", "MINUTE",
    "SECOND", "EPOCH",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Measure {
    pub id: String,
    pub name: String,
    pub dataset_id: String,
    pub expression: String,
    #[serde(default)]
    pub number_format: NumberFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decimals: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMeasureInput {
    pub name: String,
    pub dataset_id: String,
    pub expression: String,
    #[serde(default)]
    pub number_format: NumberFormat,
    #[serde(default)]
    pub decimals: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasureValidationResult {
    pub valid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_sql: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Expands `{{Measure Name}}` references recursively for a Measure anchored to `home_dataset_id`.
/// References inside SQL comments or string/identifier literals are left untouched.
pub fn expand_measure_references(
    raw_expression: &str,
    home_dataset_id: &str,
    all_measures: &[Measure],
    initial_visiting: Option<(&str, &str)>,
) -> Result<String, CoreError> {
    let mut visiting_ids: Vec<String> = Vec::new();
    let mut visiting_names: Vec<String> = Vec::new();
    if let Some((id, name)) = initial_visiting {
        visiting_ids.push(id.to_string());
        visiting_names.push(name.to_string());
    }
    let mut total_bytes = 0usize;
    expand_inner(
        raw_expression,
        home_dataset_id,
        all_measures,
        &mut visiting_ids,
        &mut visiting_names,
        0,
        &mut total_bytes,
    )
}

fn expand_inner(
    expr: &str,
    home_dataset_id: &str,
    all_measures: &[Measure],
    visiting_ids: &mut Vec<String>,
    visiting_names: &mut Vec<String>,
    depth: usize,
    total_bytes: &mut usize,
) -> Result<String, CoreError> {
    if depth > MAX_MEASURE_EXPANSION_DEPTH {
        return Err(CoreError::MeasureCycle(
            "Measure composition exceeded maximum nesting depth".into(),
        ));
    }

    let bytes = expr.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;

    while i < len {
        if let Some(span) = scan_sql_comment_or_literal(expr, i).map_err(CoreError::InvalidMeasure)?
        {
            let end = match span {
                SkippedSpan::Comment { end }
                | SkippedSpan::StringLiteral { end }
                | SkippedSpan::QuotedIdent { end, .. } => end,
            };
            push_checked(&mut out, &expr[i..end], total_bytes)?;
            i = end;
            continue;
        }

        // Measure composition token `{{Measure Name}}`
        if bytes[i] == b'{' && i + 1 < len && bytes[i + 1] == b'{' {
            let inner_start = i + 2;
            let Some(rel_end) = expr[inner_start..].find("}}") else {
                return Err(CoreError::InvalidMeasure(
                    "unclosed `{{` Measure reference in expression".into(),
                ));
            };
            let ref_name = expr[inner_start..inner_start + rel_end].trim();
            if ref_name.is_empty() {
                return Err(CoreError::InvalidMeasure(
                    "empty `{{}}` Measure reference in expression".into(),
                ));
            }

            if let Some(pos) = visiting_names
                .iter()
                .position(|n| n.eq_ignore_ascii_case(ref_name))
            {
                let mut cycle: Vec<String> = visiting_names[pos..].to_vec();
                cycle.push(ref_name.to_string());
                return Err(CoreError::MeasureCycle(format!(
                    "Measure dependency cycle detected: {}",
                    cycle.join(" → ")
                )));
            }

            let target = all_measures
                .iter()
                .find(|m| m.dataset_id == home_dataset_id && m.name.eq_ignore_ascii_case(ref_name));

            let Some(target) = target else {
                if all_measures
                    .iter()
                    .any(|m| m.name.eq_ignore_ascii_case(ref_name))
                {
                    return Err(CoreError::InvalidMeasure(format!(
                        "Measure `{ref_name}` belongs to a different home Dataset / Derived Table; Measures can only compose Measures on the same Dataset or Derived Table"
                    )));
                }
                return Err(CoreError::InvalidMeasure(format!(
                    "unknown Measure reference `{{{{{ref_name}}}}}`"
                )));
            };

            if let Some(pos) = visiting_ids.iter().position(|id| id == &target.id) {
                let mut cycle: Vec<String> = visiting_names[pos..].to_vec();
                cycle.push(target.name.clone());
                return Err(CoreError::MeasureCycle(format!(
                    "Measure dependency cycle detected: {}",
                    cycle.join(" → ")
                )));
            }

            visiting_ids.push(target.id.clone());
            visiting_names.push(target.name.clone());
            let expanded = expand_inner(
                &target.expression,
                home_dataset_id,
                all_measures,
                visiting_ids,
                visiting_names,
                depth + 1,
                total_bytes,
            )?;
            visiting_ids.pop();
            visiting_names.pop();

            // Wrap with newlines so a trailing `-- comment` inside a composed Measure
            // can never comment out the closing `)`.
            push_checked(&mut out, "(\n", total_bytes)?;
            push_checked(&mut out, &expanded, total_bytes)?;
            push_checked(&mut out, "\n)", total_bytes)?;
            i = inner_start + rel_end + 2;
            continue;
        }

        let ch = expr[i..].chars().next().unwrap();
        let next_i = i + ch.len_utf8();
        push_checked(&mut out, &expr[i..next_i], total_bytes)?;
        i = next_i;
    }

    Ok(out)
}

fn push_checked(out: &mut String, piece: &str, total_bytes: &mut usize) -> Result<(), CoreError> {
    *total_bytes = total_bytes.saturating_add(piece.len());
    if *total_bytes > MAX_EXPANDED_MEASURE_BYTES {
        return Err(CoreError::InvalidMeasure(
            "expanded Measure expression exceeded maximum allowed size (64 KiB)".into(),
        ));
    }
    out.push_str(piece);
    Ok(())
}

/// Rewrites `{{old_name}}` references (case-insensitively) to `{{new_name}}` outside SQL comments
/// and string/identifier literals so renaming a Measure keeps dependent same-table Measures intact.
pub(crate) fn rewrite_measure_reference_name(expr: &str, old_name: &str, new_name: &str) -> String {
    let bytes = expr.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut i = 0;

    while i < len {
        if let Ok(Some(span)) = scan_sql_comment_or_literal(expr, i) {
            let end = match span {
                SkippedSpan::Comment { end }
                | SkippedSpan::StringLiteral { end }
                | SkippedSpan::QuotedIdent { end, .. } => end,
            };
            out.push_str(&expr[i..end]);
            i = end;
            continue;
        }
        if bytes[i] == b'{' && i + 1 < len && bytes[i + 1] == b'{' {
            let inner_start = i + 2;
            if let Some(rel_end) = expr[inner_start..].find("}}") {
                let ref_name = expr[inner_start..inner_start + rel_end].trim();
                if ref_name.eq_ignore_ascii_case(old_name) {
                    out.push_str("{{");
                    out.push_str(new_name);
                    out.push_str("}}");
                } else {
                    out.push_str(&expr[i..inner_start + rel_end + 2]);
                }
                i = inner_start + rel_end + 2;
                continue;
            }
        }
        let ch = expr[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// Validates and compiles a Measure expression into a table-alias-qualified DuckDB SQL
/// aggregate expression safe to inject into a Visual's `SELECT` list.
pub fn compile_measure_expression(
    raw_expression: &str,
    home_dataset_id: &str,
    home_alias: &str,
    home_columns: &[DatasetColumn],
    all_measures: &[Measure],
    initial_visiting: Option<(&str, &str)>,
) -> Result<String, CoreError> {
    let trimmed = raw_expression.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidMeasure(
            "Measure expression cannot be empty".into(),
        ));
    }

    let expanded =
        expand_measure_references(trimmed, home_dataset_id, all_measures, initial_visiting)?;
    let tokens = tokenize_sql(&expanded).map_err(CoreError::InvalidMeasure)?;
    if tokens.is_empty() {
        return Err(CoreError::InvalidMeasure(
            "Measure expression cannot be empty".into(),
        ));
    }

    let col_lookup: HashMap<String, &str> = home_columns
        .iter()
        .map(|c| (c.name.to_lowercase(), c.name.as_str()))
        .collect();

    let mut paren_stack: Vec<bool> = Vec::new();
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();

    for (idx, tok) in tokens.iter().enumerate() {
        match &tok.kind {
            SqlTokenKind::Semicolon => {
                return Err(CoreError::InvalidMeasure(
                    "semicolons are not allowed in Measure expressions".into(),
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
                    return Err(CoreError::InvalidMeasure(
                        "table-qualified references (`a.b`) are not allowed in Measure expressions; reference home columns directly (quote flattened Salesforce columns like `\"Account.Name\"`)"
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
                    return Err(CoreError::InvalidMeasure(
                        "unmatched closing parenthesis `)` in Measure expression".into(),
                    ));
                }
            }
            SqlTokenKind::Word(word) => {
                let upper = word.to_ascii_uppercase();
                if DISALLOWED_MEASURE_KEYWORDS.contains(&upper.as_str()) {
                    return Err(CoreError::InvalidMeasure(format!(
                        "keyword `{upper}` is not allowed in Measure expressions (author a Derived Table for full SQL queries)"
                    )));
                }
                if upper == "FROM" && !paren_stack.last().copied().unwrap_or(false) {
                    return Err(CoreError::InvalidMeasure(
                        "keyword `FROM` is not allowed in Measure expressions (Measures are scoped to their home Dataset or Derived Table)"
                            .into(),
                    ));
                }

                let next_is_lparen =
                    matches!(tokens.get(idx + 1).map(|t| &t.kind), Some(SqlTokenKind::LParen));
                let lower = word.to_lowercase();
                if next_is_lparen && DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                    return Err(CoreError::InvalidMeasure(format!(
                        "function `{word}()` is not allowed in Measure expressions"
                    )));
                }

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
                    if let Some(&canonical_col) = col_lookup.get(&lower) {
                        replacements.push((
                            tok.byte_start,
                            tok.byte_end,
                            format!("{home_alias}.{}", quote_ident(canonical_col)),
                        ));
                    }
                }
            }
            SqlTokenKind::QuotedIdent(ident) => {
                let lower = ident.to_lowercase();
                let next_is_lparen =
                    matches!(tokens.get(idx + 1).map(|t| &t.kind), Some(SqlTokenKind::LParen));
                if next_is_lparen && DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                    return Err(CoreError::InvalidMeasure(format!(
                        "function `\"{ident}\"()` is not allowed in Measure expressions"
                    )));
                }

                let prev_is_as = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("AS")
                    );

                if !next_is_lparen && !prev_is_as {
                    if let Some(&canonical_col) = col_lookup.get(&lower) {
                        replacements.push((
                            tok.byte_start,
                            tok.byte_end,
                            format!("{home_alias}.{}", quote_ident(canonical_col)),
                        ));
                    }
                }
            }
            _ => {}
        }
    }

    if !paren_stack.is_empty() {
        return Err(CoreError::InvalidMeasure(
            "unclosed parenthesis `(` in Measure expression".into(),
        ));
    }

    if replacements.is_empty() {
        return Ok(expanded);
    }

    let mut out = String::with_capacity(expanded.len() + replacements.len() * 6);
    let mut cursor = 0;
    for (start, end, replacement) in replacements {
        out.push_str(&expanded[cursor..start]);
        out.push_str(&replacement);
        cursor = end;
    }
    out.push_str(&expanded[cursor..]);
    Ok(out)
}

/// Validates a Measure expression end-to-end against DuckDB's binder using a zero-row
/// `DESCRIBE SELECT (...) FROM (SELECT * FROM <table> LIMIT 0) AS t0 GROUP BY TRUE` probe.
/// Rejects syntax errors, missing columns, bare non-aggregated column references, and
/// non-numeric return types without scanning table data.
pub(crate) fn validate_measure_against_duckdb(
    conn: &Connection,
    raw_expression: &str,
    home_dataset: &StoredDataset,
    all_measures: &[Measure],
    initial_visiting: Option<(&str, &str)>,
) -> Result<String, CoreError> {
    if home_dataset.summary.columns.is_empty() {
        return Err(CoreError::InvalidMeasure(format!(
            "home Dataset / Derived Table `{}` has no columns yet; load or materialize it first",
            home_dataset.summary.name
        )));
    }

    let compiled = compile_measure_expression(
        raw_expression,
        &home_dataset.summary.id,
        "t0",
        &home_dataset.summary.columns,
        all_measures,
        initial_visiting,
    )?;

    let quoted_table = quote_ident(&home_dataset.duckdb_table_name);
    let describe_sql = format!(
        "DESCRIBE SELECT (\n{compiled}\n) AS __measure_val \
         FROM (SELECT * FROM {quoted_table} LIMIT 0) AS t0 \
         GROUP BY TRUE"
    );

    let col_type: String = conn
        .query_row(&describe_sql, [], |row| row.get(1))
        .map_err(|err| {
            CoreError::InvalidMeasure(format!("DuckDB rejected Measure expression: {err}"))
        })?;

    if !is_numeric_return_type(&col_type) {
        return Err(CoreError::InvalidMeasure(format!(
            "Measure expression must return a numeric value, got {col_type}"
        )));
    }

    Ok(compiled)
}

fn is_numeric_return_type(duckdb_type: &str) -> bool {
    let upper = duckdb_type.trim().to_ascii_uppercase();
    upper == "SQLNULL" || DuckDbType::from_sql(&upper).is_numeric()
}

/// Checks every Measure in the Workbook against the current DuckDB schemas and returns
/// non-destructive `BrokenReferenceKind::Measure` drift warnings along with the set of
/// broken Measure IDs (so Visuals bound to them can also be flagged).
pub(crate) fn compute_measure_drift_warnings(
    conn: &Connection,
    measures: &[Measure],
    datasets: &HashMap<String, StoredDataset>,
) -> (Vec<SchemaDriftWarning>, HashSet<String>) {
    let mut warnings = Vec::new();
    let mut broken_ids = HashSet::new();

    for measure in measures {
        match datasets.get(&measure.dataset_id) {
            None => {
                broken_ids.insert(measure.id.clone());
                warnings.push(SchemaDriftWarning {
                    target_kind: BrokenReferenceKind::Measure,
                    target_id: measure.id.clone(),
                    dataset_id: measure.dataset_id.clone(),
                    dataset_name: measure.dataset_id.clone(),
                    missing_column: String::new(),
                    message: format!(
                        "Measure `{}` references missing Dataset `{}`",
                        measure.name, measure.dataset_id
                    ),
                });
            }
            Some(stored) => {
                if let Err(err) = validate_measure_against_duckdb(
                    conn,
                    &measure.expression,
                    stored,
                    measures,
                    Some((&measure.id, &measure.name)),
                ) {
                    broken_ids.insert(measure.id.clone());
                    warnings.push(SchemaDriftWarning {
                        target_kind: BrokenReferenceKind::Measure,
                        target_id: measure.id.clone(),
                        dataset_id: stored.summary.id.clone(),
                        dataset_name: stored.summary.name.clone(),
                        missing_column: String::new(),
                        message: format!(
                            "Measure `{}` on `{}` is invalid after refresh: {err}",
                            measure.name, stored.summary.name
                        ),
                    });
                }
            }
        }
    }

    (warnings, broken_ids)
}
