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
pub struct FlattenedDataset {
    pub columns: Vec<String>,
    pub rows: Vec<HashMap<String, Value>>,
}

pub fn parse_and_validate_soql(raw: &str) -> Result<ParsedSoql, CoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CoreError::InvalidSoql("SOQL query cannot be empty".into()));
    }

    let tokens = tokenize_soql(trimmed);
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
    if tokens.len() == 1 {
        return Some(tokens[0].clone());
    }
    if let Some(last) = tokens.last() {
        if last != ")" && !last.starts_with('\'') {
            return Some(last.clone());
        }
    }
    None
}

fn tokenize_soql(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_whitespace() {
            i += 1;
            continue;
        }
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
            tokens.push(chars[start..i].iter().collect());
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

    tokens
}

#[derive(Default)]
struct ColumnTracker {
    order: Vec<String>,
    canonical_by_lower: HashMap<String, String>,
    object_prefixes_lower: HashSet<String>,
}

impl ColumnTracker {
    fn seed_select_fields(&mut self, select_fields: &[String]) {
        for field in select_fields {
            if field.contains('(') || field.contains(')') {
                continue;
            }
            // Register ancestor segments of dot-paths (e.g. "Account", "Account.Owner")
            // so all-null parent relationships never emit a bare parent column.
            let parts: Vec<&str> = field.split('.').collect();
            for depth in 1..parts.len() {
                let prefix = parts[..depth].join(".");
                self.object_prefixes_lower
                    .insert(prefix.to_ascii_lowercase());
            }
            self.record_scalar(field);
        }
    }

    fn record_object_prefix(&mut self, prefix: &str) {
        self.object_prefixes_lower
            .insert(prefix.to_ascii_lowercase());
    }

    fn record_scalar(&mut self, name: &str) -> String {
        let lower = name.to_ascii_lowercase();
        if let Some(existing) = self.canonical_by_lower.get(&lower) {
            return existing.clone();
        }
        self.canonical_by_lower.insert(lower, name.to_string());
        self.order.push(name.to_string());
        name.to_string()
    }

    fn into_columns(self) -> Vec<String> {
        self.order
            .into_iter()
            .filter(|col| {
                !self
                    .object_prefixes_lower
                    .contains(&col.to_ascii_lowercase())
            })
            .collect()
    }
}

pub fn flatten_records(
    records: &[Value],
    select_fields: &[String],
) -> Result<FlattenedDataset, CoreError> {
    let mut tracker = ColumnTracker::default();
    tracker.seed_select_fields(select_fields);

    let mut rows = Vec::with_capacity(records.len());

    for record in records {
        let Some(map) = record.as_object() else {
            return Err(CoreError::InvalidSoql(
                "unexpected non-object record in Salesforce query response".into(),
            ));
        };
        let mut flat_row = HashMap::new();
        flatten_object(map, "", &mut flat_row, &mut tracker)?;
        rows.push(flat_row);
    }

    let prefixes_lower = tracker.object_prefixes_lower.clone();
    let columns = tracker.into_columns();

    for row in &mut rows {
        row.retain(|k, _| !prefixes_lower.contains(&k.to_ascii_lowercase()));
    }

    Ok(FlattenedDataset { columns, rows })
}

fn flatten_object(
    map: &serde_json::Map<String, Value>,
    prefix: &str,
    out: &mut HashMap<String, Value>,
    tracker: &mut ColumnTracker,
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
                tracker.record_object_prefix(&full_key);
                flatten_object(nested, &full_key, out, tracker)?;
            }
            scalar => {
                if !tracker
                    .object_prefixes_lower
                    .contains(&full_key.to_ascii_lowercase())
                {
                    let canonical = tracker.record_scalar(&full_key);
                    out.insert(canonical, scalar.clone());
                }
            }
        }
    }
    Ok(())
}
