use std::collections::{HashMap, HashSet, VecDeque};

use duckdb::Connection;
use serde::{Deserialize, Serialize};

use crate::data_model::{BrokenReferenceKind, SchemaDriftWarning};
use crate::duckdb_loader::{quote_ident, DuckDbType};
use crate::{CoreError, DatasetColumn, DatasetSummary};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedTableDefinition {
    pub id: String,
    pub name: String,
    pub sql: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDerivedTableInput {
    pub name: String,
    pub sql: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivedTableSaveResult {
    pub definition: DerivedTableDefinition,
    pub summary: DatasetSummary,
}

const DISALLOWED_KEYWORDS: &[&str] = &[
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
];

const DISALLOWED_FUNCTIONS: &[&str] = &[
    "read_csv",
    "read_csv_auto",
    "read_parquet",
    "read_json",
    "read_json_auto",
    "read_ndjson",
    "read_ndjson_auto",
    "read_text",
    "read_blob",
    "read_xlsx",
    "read_avro",
    "sniff_csv",
    "parquet_scan",
    "parquet_metadata",
    "parquet_schema",
    "parquet_file_metadata",
    "parquet_kv_metadata",
    "csv_scan",
    "iceberg_scan",
    "delta_scan",
    "glob",
    "http_get",
    "sqlite_scan",
    "sqlite_attach",
    "postgres_scan",
    "postgres_attach",
    "mysql_scan",
    "mysql_attach",
    "duckdb_secrets",
    "duckdb_settings",
    "duckdb_databases",
    "duckdb_tables",
    "duckdb_extensions",
    "pragma_database_list",
    "getenv",
    "current_setting",
];

const FROM_CLAUSE_TERMINATORS: &[&str] = &[
    "WHERE",
    "GROUP",
    "ORDER",
    "HAVING",
    "LIMIT",
    "OFFSET",
    "QUALIFY",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "WINDOW",
    "SET",
    "SELECT",
    "VALUES",
];

const JOIN_MODIFIERS: &[&str] = &[
    "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "NATURAL", "SEMI", "ANTI", "ASOF",
    "POSITIONAL", "LATERAL",
];

const NON_TABLE_FROM_FUNCTIONS: &[&str] = &["EXTRACT", "TRIM", "SUBSTRING", "OVERLAY", "POSITION"];

#[derive(Debug, Clone, PartialEq, Eq)]
enum SqlTokenKind {
    Word(String),
    QuotedIdent(String),
    StringLiteral,
    LParen,
    RParen,
    Comma,
    Semicolon,
    Dot,
    Other(char),
}

#[derive(Debug, Clone)]
struct SqlToken {
    kind: SqlTokenKind,
    byte_start: usize,
}

fn tokenize_sql(sql: &str) -> Result<Vec<SqlToken>, CoreError> {
    let mut tokens = Vec::new();
    let chars: Vec<(usize, char)> = sql.char_indices().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        let (byte_start, ch) = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        // Line comment `-- ...`
        if ch == '-' && i + 1 < len && chars[i + 1].1 == '-' {
            i += 2;
            while i < len && chars[i].1 != '\n' {
                i += 1;
            }
            continue;
        }
        // Block comment `/* ... */`
        if ch == '/' && i + 1 < len && chars[i + 1].1 == '*' {
            i += 2;
            let mut closed = false;
            while i + 1 < len {
                if chars[i].1 == '*' && chars[i + 1].1 == '/' {
                    i += 2;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(CoreError::InvalidDerivedTable(
                    "unterminated block comment in Derived Table SQL".into(),
                ));
            }
            continue;
        }
        // Dollar-quoted strings (`$$...$$` or `$tag$...$tag$`) — parse strictly so they never desync
        if ch == '$' {
            let mut j = i + 1;
            while j < len && (chars[j].1.is_ascii_alphanumeric() || chars[j].1 == '_') {
                j += 1;
            }
            if j < len && chars[j].1 == '$' {
                let tag_end_byte = chars[j].0 + 1;
                let tag = &sql[byte_start..tag_end_byte];
                let search_from = tag_end_byte;
                if let Some(rel_close) = sql[search_from..].find(tag) {
                    let close_end = search_from + rel_close + tag.len();
                    while i < len && chars[i].0 < close_end {
                        i += 1;
                    }
                    tokens.push(SqlToken {
                        kind: SqlTokenKind::StringLiteral,
                        byte_start,
                    });
                    continue;
                } else {
                    return Err(CoreError::InvalidDerivedTable(
                        "unterminated dollar-quoted string in Derived Table SQL".into(),
                    ));
                }
            }
        }
        // C-style escape string `E'...'` / `e'...'` (backslash escapes `\'`)
        if (ch == 'E' || ch == 'e') && i + 1 < len && chars[i + 1].1 == '\'' {
            i += 2;
            let mut closed = false;
            while i < len {
                if chars[i].1 == '\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if chars[i].1 == '\'' {
                    if i + 1 < len && chars[i + 1].1 == '\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(CoreError::InvalidDerivedTable(
                    "unterminated escape string literal in Derived Table SQL".into(),
                ));
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::StringLiteral,
                byte_start,
            });
            continue;
        }
        // Standard single-quoted string literal `'...'`
        if ch == '\'' {
            i += 1;
            let mut closed = false;
            while i < len {
                if chars[i].1 == '\'' {
                    if i + 1 < len && chars[i + 1].1 == '\'' {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                i += 1;
            }
            if !closed {
                return Err(CoreError::InvalidDerivedTable(
                    "unterminated string literal in Derived Table SQL".into(),
                ));
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::StringLiteral,
                byte_start,
            });
            continue;
        }
        // Double-quoted identifier `"..."`
        if ch == '"' {
            i += 1;
            let mut ident = String::new();
            let mut closed = false;
            while i < len {
                if chars[i].1 == '"' {
                    if i + 1 < len && chars[i + 1].1 == '"' {
                        ident.push('"');
                        i += 2;
                        continue;
                    }
                    i += 1;
                    closed = true;
                    break;
                }
                ident.push(chars[i].1);
                i += 1;
            }
            if !closed {
                return Err(CoreError::InvalidDerivedTable(
                    "unterminated double-quoted identifier in Derived Table SQL".into(),
                ));
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::QuotedIdent(ident),
                byte_start,
            });
            continue;
        }
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            i += 1;
            while i < len && (chars[i].1.is_ascii_alphanumeric() || chars[i].1 == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().map(|(_, c)| *c).collect();
            tokens.push(SqlToken {
                kind: SqlTokenKind::Word(word),
                byte_start,
            });
            continue;
        }
        let kind = match ch {
            '(' => SqlTokenKind::LParen,
            ')' => SqlTokenKind::RParen,
            ',' => SqlTokenKind::Comma,
            ';' => SqlTokenKind::Semicolon,
            '.' => SqlTokenKind::Dot,
            other => SqlTokenKind::Other(other),
        };
        tokens.push(SqlToken { kind, byte_start });
        i += 1;
    }

    Ok(tokens)
}

fn token_ident_str(kind: &SqlTokenKind) -> Option<&str> {
    match kind {
        SqlTokenKind::Word(w) | SqlTokenKind::QuotedIdent(w) => Some(w.as_str()),
        _ => None,
    }
}

/// Validates that Derived Table SQL is a single read-only `SELECT` or `WITH ... SELECT`
/// statement without DDL/DML keywords, external file/network table functions, or
/// DuckDB file replacement scans (`FROM 'file.parquet'`).
pub fn validate_derived_table_sql(raw_sql: &str) -> Result<String, CoreError> {
    let trimmed = raw_sql.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidDerivedTable(
            "Derived Table SQL cannot be empty".into(),
        ));
    }

    let tokens = tokenize_sql(trimmed)?;
    if tokens.is_empty() {
        return Err(CoreError::InvalidDerivedTable(
            "Derived Table SQL cannot be empty".into(),
        ));
    }

    // Reject multiple statements; if the final token is a semicolon, strip it by exact byte offset
    // so trailing comments after `;` (e.g. `SELECT 1; -- done`) also work cleanly.
    let mut slice_end = trimmed.len();
    for (idx, tok) in tokens.iter().enumerate() {
        if matches!(tok.kind, SqlTokenKind::Semicolon) {
            if idx + 1 < tokens.len() {
                return Err(CoreError::InvalidDerivedTable(
                    "Derived Table SQL must be a single SELECT statement (multiple statements are not allowed)".into(),
                ));
            }
            slice_end = tok.byte_start;
        }
    }

    let first_word = match &tokens[0].kind {
        SqlTokenKind::Word(w) => w.to_ascii_uppercase(),
        _ => {
            return Err(CoreError::InvalidDerivedTable(
                "Derived Table SQL must start with SELECT or WITH".into(),
            ))
        }
    };
    if first_word != "SELECT" && first_word != "WITH" {
        return Err(CoreError::InvalidDerivedTable(format!(
            "Derived Table SQL must be read-only (SELECT or WITH), found `{first_word}`"
        )));
    }

    let mut paren_stack: Vec<bool> = Vec::new();
    let mut in_from_clause = false;

    for (idx, tok) in tokens.iter().enumerate() {
        match &tok.kind {
            SqlTokenKind::Word(word) => {
                let upper = word.to_ascii_uppercase();
                if DISALLOWED_KEYWORDS.contains(&upper.as_str()) {
                    return Err(CoreError::InvalidDerivedTable(format!(
                        "Derived Table SQL must be read-only; `{upper}` statements are not allowed"
                    )));
                }
                let lower = word.to_ascii_lowercase();
                let next_is_lparen =
                    matches!(tokens.get(idx + 1).map(|t| &t.kind), Some(SqlTokenKind::LParen));
                if next_is_lparen && DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                    return Err(CoreError::InvalidDerivedTable(format!(
                        "function `{word}()` is not allowed in Derived Table SQL (query local Datasets and Derived Tables instead)"
                    )));
                }

                let inside_non_table_fn = paren_stack.last().copied().unwrap_or(false);
                if upper == "FROM" && !inside_non_table_fn {
                    in_from_clause = true;
                } else if FROM_CLAUSE_TERMINATORS.contains(&upper.as_str()) {
                    in_from_clause = false;
                }
            }
            SqlTokenKind::QuotedIdent(ident) => {
                let lower = ident.to_ascii_lowercase();
                let next_is_lparen =
                    matches!(tokens.get(idx + 1).map(|t| &t.kind), Some(SqlTokenKind::LParen));
                if next_is_lparen && DISALLOWED_FUNCTIONS.contains(&lower.as_str()) {
                    return Err(CoreError::InvalidDerivedTable(format!(
                        "function `\"{ident}\"()` is not allowed in Derived Table SQL (query local Datasets and Derived Tables instead)"
                    )));
                }
            }
            SqlTokenKind::LParen => {
                let prev_is_non_table_fn = idx > 0
                    && matches!(
                        &tokens[idx - 1].kind,
                        SqlTokenKind::Word(w) if NON_TABLE_FROM_FUNCTIONS.contains(&w.to_ascii_uppercase().as_str())
                    );
                paren_stack.push(prev_is_non_table_fn);
            }
            SqlTokenKind::RParen => {
                paren_stack.pop();
            }
            SqlTokenKind::StringLiteral => {
                // Block DuckDB file replacement scans (`FROM '/etc/passwd'`, `JOIN 'a.parquet'`,
                // or comma-join `FROM "Accounts", 'a.csv'`)
                let prev_is_source_intro = idx > 0
                    && match &tokens[idx - 1].kind {
                        SqlTokenKind::Word(w) => {
                            let u = w.to_ascii_uppercase();
                            (u == "FROM" && !paren_stack.last().copied().unwrap_or(false))
                                || u == "JOIN"
                        }
                        SqlTokenKind::Comma => in_from_clause,
                        _ => false,
                    };
                if prev_is_source_intro {
                    return Err(CoreError::InvalidDerivedTable(
                        "reading external files via string literals in FROM/JOIN is not allowed (query local Datasets and Derived Tables instead)".into(),
                    ));
                }
            }
            _ => {}
        }
    }

    let normalized = trimmed[..slice_end].trim().to_string();
    Ok(normalized)
}

/// Extracts lowercased table identifiers referenced in `FROM` (including comma-joins) and `JOIN`
/// clauses, excluding CTE names declared in `WITH <cte> [(cols...)] AS (...)` and excluding
/// `FROM` inside scalar functions like `EXTRACT(YEAR FROM "Date")`.
pub fn extract_referenced_table_names(sql: &str) -> HashSet<String> {
    let Ok(tokens) = tokenize_sql(sql) else {
        return HashSet::new();
    };

    // 1. Collect CTE names declared in top-level `WITH [RECURSIVE] name [(col1, col2)] AS (...)`
    let mut cte_names: HashSet<String> = HashSet::new();
    let mut idx = 0;
    while idx < tokens.len() {
        if matches!(&tokens[idx].kind, SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("WITH")) {
            idx += 1;
            if matches!(tokens.get(idx).map(|t| &t.kind), Some(SqlTokenKind::Word(w)) if w.eq_ignore_ascii_case("RECURSIVE"))
            {
                idx += 1;
            }
            loop {
                let Some(cte_name) = tokens.get(idx).and_then(|t| token_ident_str(&t.kind)) else {
                    break;
                };
                if cte_name.eq_ignore_ascii_case("SELECT") {
                    break;
                }
                cte_names.insert(cte_name.to_ascii_lowercase());
                idx += 1;

                // Optional CTE column list: `(col1, col2)`
                if matches!(tokens.get(idx).map(|t| &t.kind), Some(SqlTokenKind::LParen)) {
                    idx = skip_balanced_parens(&tokens, idx);
                }
                // `AS` [NOT] [MATERIALIZED] `(...)`
                if matches!(tokens.get(idx).map(|t| &t.kind), Some(SqlTokenKind::Word(w)) if w.eq_ignore_ascii_case("AS"))
                {
                    idx += 1;
                    while matches!(
                        tokens.get(idx).map(|t| &t.kind),
                        Some(SqlTokenKind::Word(w))
                            if w.eq_ignore_ascii_case("NOT") || w.eq_ignore_ascii_case("MATERIALIZED")
                    ) {
                        idx += 1;
                    }
                    if matches!(tokens.get(idx).map(|t| &t.kind), Some(SqlTokenKind::LParen)) {
                        idx = skip_balanced_parens(&tokens, idx);
                    }
                }
                if matches!(tokens.get(idx).map(|t| &t.kind), Some(SqlTokenKind::Comma)) {
                    idx += 1;
                } else {
                    break;
                }
            }
        } else {
            idx += 1;
        }
    }

    // 2. Scan `FROM` (including comma-joins) and `JOIN` targets, ignoring `EXTRACT/TRIM/SUBSTRING(... FROM ...)`
    let mut referenced: HashSet<String> = HashSet::new();
    let mut paren_stack: Vec<bool> = Vec::new();
    let mut i = 0;

    while i < tokens.len() {
        match &tokens[i].kind {
            SqlTokenKind::LParen => {
                let prev_is_non_table_fn = i > 0
                    && matches!(
                        &tokens[i - 1].kind,
                        SqlTokenKind::Word(w)
                            if NON_TABLE_FROM_FUNCTIONS.contains(&w.to_ascii_uppercase().as_str())
                    );
                paren_stack.push(prev_is_non_table_fn);
                i += 1;
            }
            SqlTokenKind::RParen => {
                paren_stack.pop();
                i += 1;
            }
            SqlTokenKind::Word(w)
                if w.eq_ignore_ascii_case("FROM")
                    && !paren_stack.last().copied().unwrap_or(false) =>
            {
                i += 1;
                // Consume comma-separated table references at this paren depth until clause ends.
                i = consume_from_sources(&tokens, i, &cte_names, &mut referenced);
            }
            SqlTokenKind::Word(w) if w.eq_ignore_ascii_case("JOIN") => {
                i += 1;
                if let Some((name, next_i)) = parse_table_source(&tokens, i) {
                    let lower = name.to_ascii_lowercase();
                    if !cte_names.contains(&lower) {
                        referenced.insert(lower);
                    }
                    i = next_i;
                }
            }
            _ => {
                i += 1;
            }
        }
    }

    referenced
}

fn skip_balanced_parens(tokens: &[SqlToken], lparen_idx: usize) -> usize {
    let mut depth = 0usize;
    let mut i = lparen_idx;
    while i < tokens.len() {
        match tokens[i].kind {
            SqlTokenKind::LParen => depth += 1,
            SqlTokenKind::RParen => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    i
}

fn parse_table_source(tokens: &[SqlToken], start: usize) -> Option<(String, usize)> {
    let mut i = start;
    // Skip optional `LATERAL`
    if matches!(tokens.get(i).map(|t| &t.kind), Some(SqlTokenKind::Word(w)) if w.eq_ignore_ascii_case("LATERAL"))
    {
        i += 1;
    }
    let first = token_ident_str(&tokens.get(i)?.kind)?;
    // Skip table-valued functions like `range(10)`
    if matches!(tokens.get(i + 1).map(|t| &t.kind), Some(SqlTokenKind::LParen)) {
        return None;
    }
    // Optional schema qualifier `main."Table"`
    if matches!(tokens.get(i + 1).map(|t| &t.kind), Some(SqlTokenKind::Dot)) {
        if let Some(second) = tokens.get(i + 2).and_then(|t| token_ident_str(&t.kind)) {
            return Some((second.to_string(), i + 3));
        }
    }
    Some((first.to_string(), i + 1))
}

fn consume_from_sources(
    tokens: &[SqlToken],
    start: usize,
    cte_names: &HashSet<String>,
    referenced: &mut HashSet<String>,
) -> usize {
    let mut i = start;
    let mut expect_source = true;

    while i < tokens.len() {
        match &tokens[i].kind {
            SqlTokenKind::RParen | SqlTokenKind::Semicolon => break,
            SqlTokenKind::LParen => {
                // Subquery inside FROM: let outer loop recurse into it
                break;
            }
            SqlTokenKind::Comma => {
                expect_source = true;
                i += 1;
            }
            SqlTokenKind::Word(w) => {
                let upper = w.to_ascii_uppercase();
                if FROM_CLAUSE_TERMINATORS.contains(&upper.as_str())
                    || upper == "JOIN"
                    || JOIN_MODIFIERS.contains(&upper.as_str())
                    || upper == "ON"
                    || upper == "USING"
                {
                    break;
                }
                if expect_source {
                    if let Some((name, next_i)) = parse_table_source(tokens, i) {
                        let lower = name.to_ascii_lowercase();
                        if !cte_names.contains(&lower) {
                            referenced.insert(lower);
                        }
                        i = next_i;
                        expect_source = false;
                        continue;
                    }
                }
                i += 1;
            }
            SqlTokenKind::QuotedIdent(_) => {
                if expect_source {
                    if let Some((name, next_i)) = parse_table_source(tokens, i) {
                        let lower = name.to_ascii_lowercase();
                        if !cte_names.contains(&lower) {
                            referenced.insert(lower);
                        }
                        i = next_i;
                        expect_source = false;
                        continue;
                    }
                }
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }

    i
}

/// Validates that Derived Table dependencies are acyclic and returns their IDs in
/// deterministic topological evaluation order (dependencies before dependents).
pub fn topological_sort_derived_tables(
    derived_tables: &[DerivedTableDefinition],
) -> Result<Vec<String>, CoreError> {
    let mut id_by_lower_name: HashMap<String, &str> = HashMap::new();
    let mut name_by_id: HashMap<&str, &str> = HashMap::new();
    for dt in derived_tables {
        id_by_lower_name.insert(dt.name.to_ascii_lowercase(), dt.id.as_str());
        name_by_id.insert(dt.id.as_str(), dt.name.as_str());
    }

    // Adjacency list: dep_id -> Vec<dependent_id>
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::new();
    let mut in_degree: HashMap<&str, usize> = HashMap::new();
    for dt in derived_tables {
        dependents.entry(dt.id.as_str()).or_default();
        in_degree.entry(dt.id.as_str()).or_insert(0);
    }

    for dt in derived_tables {
        let refs = extract_referenced_table_names(&dt.sql);
        let mut seen_deps: HashSet<&str> = HashSet::new();
        for ref_name in refs {
            if let Some(&dep_id) = id_by_lower_name.get(&ref_name) {
                if dep_id == dt.id.as_str() {
                    return Err(CoreError::DerivedTableCycle(format!(
                        "Derived Table `{}` cannot reference itself ({} → {})",
                        dt.name, dt.name, dt.name
                    )));
                }
                if seen_deps.insert(dep_id) {
                    dependents.entry(dep_id).or_default().push(dt.id.as_str());
                    *in_degree.entry(dt.id.as_str()).or_insert(0) += 1;
                }
            }
        }
    }

    // Kahn's algorithm preserving input declaration order for zero-in-degree nodes
    let mut queue: VecDeque<&str> = VecDeque::new();
    for dt in derived_tables {
        if in_degree[dt.id.as_str()] == 0 {
            queue.push_back(dt.id.as_str());
        }
    }

    let mut ordered = Vec::with_capacity(derived_tables.len());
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

    if ordered.len() != derived_tables.len() {
        let remaining: HashSet<&str> = derived_tables
            .iter()
            .filter(|dt| in_degree[dt.id.as_str()] > 0)
            .map(|dt| dt.id.as_str())
            .collect();
        let cycle_names = find_cycle_path(&remaining, &dependents, &name_by_id);
        return Err(CoreError::DerivedTableCycle(format!(
            "Derived Table creates a dependency cycle: {}",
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

struct TempViewsGuard<'a> {
    conn: &'a Connection,
    view_names: Vec<String>,
}

impl Drop for TempViewsGuard<'_> {
    fn drop(&mut self) {
        for name in &self.view_names {
            let sql = format!("DROP VIEW IF EXISTS temp.main.{}", quote_ident(name));
            let _ = self.conn.execute(&sql, []);
        }
    }
}

/// Materializes a Derived Table safely via an atomic temporary swap table so any SQL failure
/// leaves previously materialized rows intact. Upstream Datasets and Derived Tables are exposed
/// via scoped `TEMP VIEW`s matching their exact user-facing names, and the user SQL executes via
/// single-statement `conn.execute(...)` (defense-in-depth against multi-statement injection).
pub fn materialize_derived_table(
    conn: &Connection,
    target_table_name: &str,
    sql: &str,
    visible_tables: &[(&str, &str)],
) -> Result<(usize, Vec<DatasetColumn>), CoreError> {
    let normalized_sql = validate_derived_table_sql(sql)?;

    let mut guard = TempViewsGuard {
        conn,
        view_names: Vec::with_capacity(visible_tables.len()),
    };

    for &(user_name, physical_table) in visible_tables {
        let create_view = format!(
            "CREATE OR REPLACE TEMP VIEW {} AS SELECT * FROM main.{}",
            quote_ident(user_name),
            quote_ident(physical_table)
        );
        conn.execute(&create_view, []).map_err(|err| {
            CoreError::InvalidDerivedTable(format!("bind `{user_name}`: {err}"))
        })?;
        guard.view_names.push(user_name.to_string());
    }

    let swap_name = format!("dt_tmp_{}", uuid::Uuid::new_v4().simple());
    let quoted_swap = quote_ident(&swap_name);
    let create_swap = format!(
        "CREATE TABLE main.{quoted_swap} AS SELECT * FROM (\n{normalized_sql}\n) AS _derived"
    );
    if let Err(err) = conn.execute(&create_swap, []) {
        let _ = conn.execute(&format!("DROP TABLE IF EXISTS main.{quoted_swap}"), []);
        return Err(CoreError::InvalidDerivedTable(err.to_string()));
    }

    // Inspect schema and row count on swap table before moving into place.
    let mut describe_stmt = conn.prepare(&format!("DESCRIBE main.{quoted_swap}"))?;
    let mut describe_rows = describe_stmt.query([])?;
    let mut columns = Vec::new();
    while let Some(row) = describe_rows.next()? {
        let col_name: String = row.get(0)?;
        let raw_type: String = row.get(1)?;
        let normalized_type = DuckDbType::from_sql(&raw_type).to_sql();
        columns.push(DatasetColumn {
            name: col_name,
            duckdb_type: normalized_type,
            salesforce_type: None,
        });
    }
    drop(describe_rows);
    drop(describe_stmt);

    let row_count_i64: i64 =
        conn.query_row(&format!("SELECT COUNT(*) FROM main.{quoted_swap}"), [], |r| {
            r.get(0)
        })?;
    let row_count = usize::try_from(row_count_i64).unwrap_or(0);

    let quoted_target = quote_ident(target_table_name);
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

    Ok((row_count, columns))
}

pub fn compute_derived_table_drift_warnings(
    derived_tables: &[DerivedTableDefinition],
) -> Vec<SchemaDriftWarning> {
    derived_tables
        .iter()
        .filter_map(|dt| {
            dt.last_error.as_ref().map(|err| SchemaDriftWarning {
                target_kind: BrokenReferenceKind::DerivedTable,
                target_id: dt.id.clone(),
                dataset_id: dt.id.clone(),
                dataset_name: dt.name.clone(),
                missing_column: String::new(),
                message: format!("Derived Table `{}` failed to materialize: {err}", dt.name),
            })
        })
        .collect()
}
