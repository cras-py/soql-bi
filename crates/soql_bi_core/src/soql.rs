use std::collections::{HashMap, HashSet};

use serde_json::Value;

use crate::CoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSoql {
    pub normalized: String,
    pub primary_sobject: String,
    pub select_fields: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct FlattenedTable {
    pub columns: Vec<String>,
    pub rows: Vec<HashMap<String, Value>>,
}

pub fn parse_and_validate_soql(raw: &str) -> Result<ParsedSoql, CoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidSoql("SOQL query cannot be empty".into()));
    }

    let tokens = tokenize_soql(trimmed)?;
    let Some(first) = tokens.first() else {
        return Err(CoreError::InvalidSoql("SOQL query cannot be empty".into()));
    };

    if !first.eq_ignore_ascii_case("SELECT") {
        return Err(CoreError::InvalidSoql(
            "only read-only SELECT queries are supported".into(),
        ));
    }

    let mut depth: usize = 0;
    let mut from_idx: Option<usize> = None;

    for (idx, tok) in tokens.iter().enumerate().skip(1) {
        match tok.as_str() {
            "(" => depth += 1,
            ")" => depth = depth.saturating_sub(1),
            _ if depth > 0 && tok.eq_ignore_ascii_case("SELECT") && from_idx.is_none() => {
                return Err(CoreError::ChildSubqueryNotSupported);
            }
            _ if depth == 0 && tok.eq_ignore_ascii_case("FROM") => {
                from_idx = Some(idx);
                break;
            }
            _ => {}
        }
    }

    let Some(from_pos) = from_idx else {
        return Err(CoreError::InvalidSoql(
            "SOQL query must include a FROM <SObject> clause".into(),
        ));
    };

    let primary_sobject = tokens
        .get(from_pos + 1)
        .filter(|t| !matches!(t.as_str(), "(" | ")" | ","))
        .cloned()
        .ok_or_else(|| CoreError::InvalidSoql("expected an SObject name after FROM".into()))?;

    // Extract simple select field identifiers for empty-result schema fallback.
    let select_fields = extract_select_fields(&tokens[1..from_pos]);

    Ok(ParsedSoql {
        normalized: trimmed.to_string(),
        primary_sobject,
        select_fields,
    })
}

fn extract_select_fields(select_tokens: &[String]) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = Vec::new();
    let mut depth = 0usize;

    for tok in select_tokens {
        match tok.as_str() {
            "(" => {
                depth += 1;
                current.push(tok.clone());
            }
            ")" => {
                depth = depth.saturating_sub(1);
                current.push(tok.clone());
            }
            "," if depth == 0 => {
                if let Some(name) = finalize_field_expr(&current) {
                    fields.push(name);
                }
                current.clear();
            }
            _ => current.push(tok.clone()),
        }
    }
    if let Some(name) = finalize_field_expr(&current) {
        fields.push(name);
    }
    fields
}

fn finalize_field_expr(tokens: &[String]) -> Option<String> {
    if tokens.is_empty() {
        return None;
    }
    // If an alias is present at the end (e.g. `COUNT(Id) total`), use the alias;
    // for a simple path (`Account.Name`), use it directly.
    if tokens.len() == 1 {
        return Some(tokens[0].clone());
    }
    if let Some(last) = tokens.last() {
        if last != ")" && !last.starts_with('\'') {
            return Some(last.clone());
        }
    }
    Some(tokens.join(""))
}

fn tokenize_soql(input: &str) -> Result<Vec<String>, CoreError> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
        // Single-quoted string literal
        if ch == '\'' {
            let start = i;
            i += 1;
            while i < chars.len() {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    i += 2;
                    continue;
                }
                if chars[i] == '\'' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            let literal: String = chars[start..i].iter().collect();
            tokens.push(literal);
            continue;
        }
        if matches!(ch, '(' | ')' | ',') {
            tokens.push(ch.to_string());
            i += 1;
            continue;
        }

        let start = i;
        while i < chars.len()
            && !chars[i].is_whitespace()
            && !matches!(chars[i], '(' | ')' | ',' | '\'')
        {
            i += 1;
        }
        tokens.push(chars[start..i].iter().collect());
    }

    Ok(tokens)
}

pub fn flatten_records(records: &[Value]) -> Result<FlattenedTable, CoreError> {
    let mut rows = Vec::with_capacity(records.len());
    let mut column_order: Vec<String> = Vec::new();
    let mut seen_columns: HashSet<String> = HashSet::new();
    let mut object_prefixes: HashSet<String> = HashSet::new();

    for record in records {
        let Some(map) = record.as_object() else {
            return Err(CoreError::InvalidSoql(
                "unexpected non-object record in Salesforce query response".into(),
            ));
        };
        let mut flat_row = HashMap::new();
        flatten_object(
            map,
            "",
            &mut flat_row,
            &mut column_order,
            &mut seen_columns,
            &mut object_prefixes,
        )?;
        rows.push(flat_row);
    }

    // Remove bare parent relationship keys (e.g. "Account") when nested leaf columns
    // (e.g. "Account.Name") were seen on other rows.
    let columns: Vec<String> = column_order
        .into_iter()
        .filter(|col| !object_prefixes.contains(col))
        .collect();

    for row in &mut rows {
        for prefix in &object_prefixes {
            row.remove(prefix);
        }
    }

    Ok(FlattenedTable { columns, rows })
}

fn flatten_object(
    map: &serde_json::Map<String, Value>,
    prefix: &str,
    out: &mut HashMap<String, Value>,
    column_order: &mut Vec<String>,
    seen_columns: &mut HashSet<String>,
    object_prefixes: &mut HashSet<String>,
) -> Result<(), CoreError> {
    for (key, value) in map {
        if key == "attributes" {
            continue;
        }

        let full_key = if prefix.is_empty() {
            key.clone()
        } else {
            format!("{prefix}.{key}")
        };

        match value {
            Value::Object(nested) => {
                if nested.get("records").is_some_and(Value::is_array) {
                    return Err(CoreError::ChildSubqueryNotSupported);
                }
                object_prefixes.insert(full_key.clone());
                flatten_object(
                    nested,
                    &full_key,
                    out,
                    column_order,
                    seen_columns,
                    object_prefixes,
                )?;
            }
            scalar => {
                if seen_columns.insert(full_key.clone()) {
                    column_order.push(full_key.clone());
                }
                out.insert(full_key, scalar.clone());
            }
        }
    }
    Ok(())
}
