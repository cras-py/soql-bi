use std::collections::HashMap;

use duckdb::types::ValueRef;
use duckdb::{params_from_iter, Connection};
use serde_json::{Number, Value};

use crate::salesforce::DescribeField;
use crate::soql::FlattenedTable;
use crate::{CoreError, DatasetColumn};

#[derive(Debug, Clone)]
pub struct LoadedTableMetadata {
    pub table_name: String,
    pub row_count: usize,
    pub columns: Vec<DatasetColumn>,
}

pub fn load_table_into_duckdb(
    conn: &Connection,
    table_name: &str,
    table: &FlattenedTable,
    describes: &HashMap<String, DescribeField>,
    fallback_columns: &[String],
) -> Result<LoadedTableMetadata, CoreError> {
    let col_names: Vec<String> = if table.columns.is_empty() {
        fallback_columns.to_vec()
    } else {
        table.columns.clone()
    };

    if col_names.is_empty() {
        return Ok(LoadedTableMetadata {
            table_name: table_name.to_string(),
            row_count: 0,
            columns: vec![],
        });
    }

    let mut columns = Vec::with_capacity(col_names.len());
    for name in &col_names {
        let describe = describes.get(name);
        let sample_values: Vec<&Value> = table
            .rows
            .iter()
            .filter_map(|r| r.get(name))
            .filter(|v| !v.is_null())
            .collect();
        let (duckdb_type, salesforce_type) = map_column_type(describe, &sample_values);
        columns.push(DatasetColumn {
            name: name.clone(),
            duckdb_type,
            salesforce_type,
        });
    }

    let quoted_table = quote_ident(table_name);
    let col_defs: Vec<String> = columns
        .iter()
        .map(|c| format!("{} {}", quote_ident(&c.name), c.duckdb_type))
        .collect();
    let create_sql = format!(
        "CREATE OR REPLACE TABLE {quoted_table} ({})",
        col_defs.join(", ")
    );

    conn.execute_batch("BEGIN TRANSACTION")?;
    let load_res = (|| -> Result<(), CoreError> {
        conn.execute(&create_sql, [])?;

        if !table.rows.is_empty() {
            let placeholders: Vec<String> = columns
                .iter()
                .map(|c| format!("CAST(? AS {})", c.duckdb_type))
                .collect();
            let insert_sql = format!(
                "INSERT INTO {quoted_table} VALUES ({})",
                placeholders.join(", ")
            );
            let mut stmt = conn.prepare(&insert_sql)?;

            for row in &table.rows {
                let mut params: Vec<Option<String>> = Vec::with_capacity(columns.len());
                for col in &columns {
                    let cell = row.get(&col.name).unwrap_or(&Value::Null);
                    params.push(format_param_for_duckdb(cell, &col.duckdb_type));
                }
                stmt.execute(params_from_iter(params.iter()))?;
            }
        }
        Ok(())
    })();

    match load_res {
        Ok(()) => {
            conn.execute_batch("COMMIT")?;
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            return Err(err);
        }
    }

    Ok(LoadedTableMetadata {
        table_name: table_name.to_string(),
        row_count: table.rows.len(),
        columns,
    })
}

pub fn query_table_preview(
    conn: &Connection,
    table_name: &str,
    columns: &[DatasetColumn],
    offset: usize,
    limit: usize,
) -> Result<Vec<Vec<Value>>, CoreError> {
    if columns.is_empty() || limit == 0 {
        return Ok(vec![]);
    }

    let quoted_table = quote_ident(table_name);
    let select_exprs: Vec<String> = columns
        .iter()
        .map(|col| {
            let ident = quote_ident(&col.name);
            if col.duckdb_type.starts_with("DECIMAL")
                || col.duckdb_type == "DATE"
                || col.duckdb_type == "TIMESTAMPTZ"
            {
                format!("CAST({ident} AS VARCHAR)")
            } else {
                ident
            }
        })
        .collect();

    let sql = format!(
        "SELECT {} FROM {quoted_table} LIMIT {limit} OFFSET {offset}",
        select_exprs.join(", ")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows_cursor = stmt.query([])?;
    let mut out = Vec::new();

    while let Some(row) = rows_cursor.next()? {
        let mut cells = Vec::with_capacity(columns.len());
        for idx in 0..columns.len() {
            let val = match row.get_ref(idx)? {
                ValueRef::Null => Value::Null,
                ValueRef::Boolean(b) => Value::Bool(b),
                ValueRef::TinyInt(n) => Value::Number(Number::from(n)),
                ValueRef::SmallInt(n) => Value::Number(Number::from(n)),
                ValueRef::Int(n) => Value::Number(Number::from(n)),
                ValueRef::BigInt(n) => Value::Number(Number::from(n)),
                ValueRef::UTinyInt(n) => Value::Number(Number::from(n)),
                ValueRef::USmallInt(n) => Value::Number(Number::from(n)),
                ValueRef::UInt(n) => Value::Number(Number::from(n)),
                ValueRef::UBigInt(n) => Value::Number(Number::from(n)),
                ValueRef::Float(f) => Number::from_f64(f64::from(f))
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                ValueRef::Double(f) => Number::from_f64(f)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
                other => Value::String(format!("{other:?}")),
            };
            cells.push(val);
        }
        out.push(cells);
    }

    Ok(out)
}

fn map_column_type(
    describe: Option<&DescribeField>,
    samples: &[&Value],
) -> (String, Option<String>) {
    if let Some(field) = describe {
        let sf_type = field.field_type.to_ascii_lowercase();
        let duck_type = match sf_type.as_str() {
            "currency" => {
                let precision = field.precision.unwrap_or(18).clamp(1, 38);
                let scale = field.scale.unwrap_or(2).min(precision);
                format!("DECIMAL({precision},{scale})")
            }
            "double" | "percent" => "DOUBLE".to_string(),
            "int" | "long" => "BIGINT".to_string(),
            "boolean" => "BOOLEAN".to_string(),
            "date" => "DATE".to_string(),
            "datetime" => "TIMESTAMPTZ".to_string(),
            _ => "VARCHAR".to_string(),
        };
        return (duck_type, Some(field.field_type.clone()));
    }

    (infer_duckdb_type(samples).to_string(), None)
}

fn infer_duckdb_type(samples: &[&Value]) -> &'static str {
    if samples.is_empty() {
        return "VARCHAR";
    }
    if samples.iter().all(|v| v.is_boolean()) {
        return "BOOLEAN";
    }
    if samples.iter().all(|v| v.is_i64() || v.is_u64()) {
        return "BIGINT";
    }
    if samples.iter().all(|v| v.is_number()) {
        return "DOUBLE";
    }
    if samples
        .iter()
        .all(|v| v.as_str().is_some_and(looks_like_iso_date))
    {
        return "DATE";
    }
    if samples
        .iter()
        .all(|v| v.as_str().is_some_and(looks_like_iso_datetime))
    {
        return "TIMESTAMPTZ";
    }
    "VARCHAR"
}

fn looks_like_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

fn looks_like_iso_datetime(s: &str) -> bool {
    s.len() >= 19
        && looks_like_iso_date(&s[..10])
        && (s.as_bytes()[10] == b'T' || s.as_bytes()[10] == b' ')
}

fn format_param_for_duckdb(value: &Value, duckdb_type: &str) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => {
            if duckdb_type == "TIMESTAMPTZ" {
                Some(normalize_sf_timestamp(s))
            } else {
                Some(s.clone())
            }
        }
        other => Some(other.to_string()),
    }
}

fn normalize_sf_timestamp(s: &str) -> String {
    // Convert Salesforce's `+0000` / `-0500` timezone offset suffix to `+00:00` / `-05:00`
    // so DuckDB's TIMESTAMPTZ parser accepts it uniformly.
    let bytes = s.as_bytes();
    if bytes.len() >= 5 {
        let sign_idx = bytes.len() - 5;
        let sign = bytes[sign_idx];
        if (sign == b'+' || sign == b'-') && bytes[sign_idx + 1..].iter().all(u8::is_ascii_digit) {
            return format!("{}:{}", &s[..bytes.len() - 2], &s[bytes.len() - 2..]);
        }
    }
    s.to_string()
}

pub fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}
