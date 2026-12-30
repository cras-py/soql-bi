use std::collections::HashMap;

use duckdb::types::ValueRef;
use duckdb::{appender_params_from_iter, Connection};
use serde_json::{Number, Value};

use crate::salesforce::DescribeField;
use crate::soql::FlattenedDataset;
use crate::{CoreError, DatasetColumn};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DuckDbType {
    Varchar,
    Boolean,
    BigInt,
    Double,
    Decimal { precision: u8, scale: u8 },
    Date,
    TimestampTz,
}

impl DuckDbType {
    pub fn to_sql(&self) -> String {
        match self {
            Self::Varchar => "VARCHAR".to_string(),
            Self::Boolean => "BOOLEAN".to_string(),
            Self::BigInt => "BIGINT".to_string(),
            Self::Double => "DOUBLE".to_string(),
            Self::Decimal { precision, scale } => format!("DECIMAL({precision},{scale})"),
            Self::Date => "DATE".to_string(),
            Self::TimestampTz => "TIMESTAMPTZ".to_string(),
        }
    }

    pub fn from_sql(sql: &str) -> Self {
        let upper = sql.trim().to_ascii_uppercase();
        if let Some(inner) = upper
            .strip_prefix("DECIMAL(")
            .and_then(|s| s.strip_suffix(')'))
        {
            let mut parts = inner.split(',');
            if let (Some(p), Some(s)) = (parts.next(), parts.next()) {
                if let (Ok(precision), Ok(scale)) = (p.trim().parse::<u8>(), s.trim().parse::<u8>())
                {
                    return Self::Decimal { precision, scale };
                }
            }
        }
        match upper.as_str() {
            "BOOLEAN" | "BOOL" => Self::Boolean,
            "TINYINT" | "SMALLINT" | "INTEGER" | "INT" | "INT4" | "BIGINT" | "INT8" | "HUGEINT"
            | "UHUGEINT" | "UTINYINT" | "USMALLINT" | "UINTEGER" | "UBIGINT" => Self::BigInt,
            "FLOAT" | "FLOAT4" | "REAL" | "DOUBLE" | "FLOAT8" => Self::Double,
            "DATE" => Self::Date,
            "TIMESTAMPTZ"
            | "TIMESTAMP"
            | "TIMESTAMP_S"
            | "TIMESTAMP_MS"
            | "TIMESTAMP_NS"
            | "TIMESTAMP WITH TIME ZONE" => Self::TimestampTz,
            _ => Self::Varchar,
        }
    }

    fn preview_as_varchar(&self) -> bool {
        matches!(
            self,
            Self::Varchar | Self::Decimal { .. } | Self::Date | Self::TimestampTz
        )
    }

    pub fn is_numeric(&self) -> bool {
        matches!(self, Self::BigInt | Self::Double | Self::Decimal { .. })
    }

    pub fn is_date(&self) -> bool {
        matches!(self, Self::Date | Self::TimestampTz)
    }
}

#[derive(Debug, Clone)]
pub struct LoadedDatasetMetadata {
    pub duckdb_table_name: String,
    pub row_count: usize,
    pub columns: Vec<DatasetColumn>,
}

pub fn create_empty_table(
    conn: &Connection,
    duckdb_table_name: &str,
    columns: &[DatasetColumn],
) -> Result<(), CoreError> {
    if columns.is_empty() {
        return Ok(());
    }
    let quoted_table = quote_ident(duckdb_table_name);
    let col_defs: Vec<String> = columns
        .iter()
        .map(|col| {
            let safe_type = DuckDbType::from_sql(&col.duckdb_type).to_sql();
            format!("{} {safe_type}", quote_ident(&col.name))
        })
        .collect();
    conn.execute_batch(&format!(
        "CREATE OR REPLACE TABLE {quoted_table} ({});",
        col_defs.join(", ")
    ))
    .map_err(CoreError::Engine)
}

pub fn load_dataset_into_duckdb(
    conn: &Connection,
    duckdb_table_name: &str,
    dataset: &FlattenedDataset,
    describes: &HashMap<String, DescribeField>,
) -> Result<LoadedDatasetMetadata, CoreError> {
    if dataset.columns.is_empty() {
        return Ok(LoadedDatasetMetadata {
            duckdb_table_name: duckdb_table_name.to_string(),
            row_count: 0,
            columns: vec![],
        });
    }

    let mut typed_cols: Vec<(DatasetColumn, DuckDbType)> =
        Vec::with_capacity(dataset.columns.len());
    for name in &dataset.columns {
        let describe = describes.get(name);
        let sample_values: Vec<&Value> = dataset
            .rows
            .iter()
            .filter_map(|r| r.get(name))
            .filter(|v| !v.is_null())
            .collect();
        let (duck_type, salesforce_type) = map_column_type(describe, &sample_values);
        typed_cols.push((
            DatasetColumn {
                name: name.clone(),
                duckdb_type: duck_type.to_sql(),
                salesforce_type,
                is_calculated: false,
            },
            duck_type,
        ));
    }

    let quoted_table = quote_ident(duckdb_table_name);
    let col_defs: Vec<String> = typed_cols
        .iter()
        .map(|(c, _)| format!("{} {}", quote_ident(&c.name), c.duckdb_type))
        .collect();
    let create_sql = format!(
        "CREATE OR REPLACE TABLE {quoted_table} ({})",
        col_defs.join(", ")
    );

    conn.execute_batch("BEGIN TRANSACTION")?;
    let load_res = (|| -> Result<(), CoreError> {
        conn.execute(&create_sql, [])?;

        if !dataset.rows.is_empty() {
            let load_buffer_name = format!("__soql_bi_load_buf_{}", uuid::Uuid::new_v4().simple());
            let quoted_buffer = quote_ident(&load_buffer_name);
            let buffer_col_defs: Vec<String> = (0..typed_cols.len())
                .map(|i| format!("c{i} VARCHAR"))
                .collect();
            let create_buffer_sql = format!(
                "CREATE TABLE {quoted_buffer} ({})",
                buffer_col_defs.join(", ")
            );
            conn.execute(&create_buffer_sql, [])?;

            {
                let mut appender = conn.appender(&load_buffer_name)?;
                let mut params: Vec<Option<String>> = Vec::with_capacity(typed_cols.len());
                for row in &dataset.rows {
                    params.clear();
                    for (col, duck_type) in &typed_cols {
                        let cell = row.get(&col.name).unwrap_or(&Value::Null);
                        params.push(format_param_for_duckdb(cell, duck_type));
                    }
                    appender.append_row(appender_params_from_iter(params.iter()))?;
                }
                appender.flush()?;
            }

            let cast_exprs: Vec<String> = typed_cols
                .iter()
                .enumerate()
                .map(|(i, (c, _))| format!("CAST(c{i} AS {})", c.duckdb_type))
                .collect();
            let bulk_insert_sql = format!(
                "INSERT INTO {quoted_table} SELECT {} FROM {quoted_buffer}",
                cast_exprs.join(", ")
            );
            conn.execute(&bulk_insert_sql, [])?;
            conn.execute(&format!("DROP TABLE {quoted_buffer}"), [])?;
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

    Ok(LoadedDatasetMetadata {
        duckdb_table_name: duckdb_table_name.to_string(),
        row_count: dataset.rows.len(),
        columns: typed_cols.into_iter().map(|(c, _)| c).collect(),
    })
}

pub fn select_expr_for_column(col: &DatasetColumn) -> String {
    select_expr_for_qualified_column(None, col)
}

pub fn select_expr_for_qualified_column(alias: Option<&str>, col: &DatasetColumn) -> String {
    let ident = match alias {
        Some(a) => format!("{a}.{}", quote_ident(&col.name)),
        None => quote_ident(&col.name),
    };
    if DuckDbType::from_sql(&col.duckdb_type).preview_as_varchar() {
        format!("CAST({ident} AS VARCHAR)")
    } else {
        ident
    }
}

pub fn value_ref_to_json(val: ValueRef<'_>) -> Value {
    match val {
        ValueRef::Null => Value::Null,
        ValueRef::Boolean(b) => Value::Bool(b),
        ValueRef::TinyInt(n) => Value::Number(Number::from(n)),
        ValueRef::SmallInt(n) => Value::Number(Number::from(n)),
        ValueRef::Int(n) => Value::Number(Number::from(n)),
        ValueRef::BigInt(n) => Value::Number(Number::from(n)),
        ValueRef::HugeInt(n) => i64::try_from(n)
            .map(|v| Value::Number(Number::from(v)))
            .unwrap_or_else(|_| Value::String(n.to_string())),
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
    }
}

pub fn query_dataset_preview(
    conn: &Connection,
    duckdb_table_name: &str,
    columns: &[DatasetColumn],
    offset: usize,
    limit: usize,
) -> Result<Vec<Vec<Value>>, CoreError> {
    if columns.is_empty() || limit == 0 {
        return Ok(vec![]);
    }

    let quoted_table = quote_ident(duckdb_table_name);
    let select_exprs: Vec<String> = columns.iter().map(select_expr_for_column).collect();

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
            cells.push(value_ref_to_json(row.get_ref(idx)?));
        }
        out.push(cells);
    }

    Ok(out)
}

fn map_column_type(
    describe: Option<&DescribeField>,
    samples: &[&Value],
) -> (DuckDbType, Option<String>) {
    if let Some(field) = describe {
        let sf_type = field.field_type.to_ascii_lowercase();
        let duck_type = match sf_type.as_str() {
            "currency" => {
                let precision = field
                    .precision
                    .filter(|&p| p > 0)
                    .unwrap_or(18)
                    .clamp(1, 38);
                let scale = field.scale.unwrap_or(2).min(precision);
                DuckDbType::Decimal { precision, scale }
            }
            "double" | "percent" => DuckDbType::Double,
            "int" | "long" => DuckDbType::BigInt,
            "boolean" => DuckDbType::Boolean,
            "date" => DuckDbType::Date,
            "datetime" => DuckDbType::TimestampTz,
            _ => DuckDbType::Varchar,
        };
        return (duck_type, Some(field.field_type.clone()));
    }

    (infer_duckdb_type(samples), None)
}

fn infer_duckdb_type(samples: &[&Value]) -> DuckDbType {
    if samples.is_empty() {
        return DuckDbType::Varchar;
    }
    if samples.iter().all(|v| v.is_boolean()) {
        return DuckDbType::Boolean;
    }
    if samples.iter().all(|v| v.is_i64() || v.is_u64()) {
        return DuckDbType::BigInt;
    }
    if samples.iter().all(|v| v.is_number()) {
        return DuckDbType::Double;
    }
    if samples
        .iter()
        .all(|v| v.as_str().is_some_and(looks_like_iso_date))
    {
        return DuckDbType::Date;
    }
    if samples
        .iter()
        .all(|v| v.as_str().is_some_and(looks_like_iso_datetime))
    {
        return DuckDbType::TimestampTz;
    }
    DuckDbType::Varchar
}

fn looks_like_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Ok(_year), Ok(month), Ok(day)) = (
        s[0..4].parse::<u16>(),
        s[5..7].parse::<u8>(),
        s[8..10].parse::<u8>(),
    ) else {
        return false;
    };
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

fn looks_like_iso_datetime(s: &str) -> bool {
    if s.len() < 19 || !looks_like_iso_date(&s[..10]) {
        return false;
    }
    let b = s.as_bytes();
    if b[10] != b'T' && b[10] != b' ' {
        return false;
    }
    if b[13] != b':' || b[16] != b':' {
        return false;
    }
    let (Ok(hour), Ok(min), Ok(sec)) = (
        s[11..13].parse::<u8>(),
        s[14..16].parse::<u8>(),
        s[17..19].parse::<u8>(),
    ) else {
        return false;
    };
    if hour > 23 || min > 59 || sec > 59 {
        return false;
    }
    // Validate remaining suffix (optional fractional seconds and timezone offset/Z)
    let rest = &s[19..];
    let rest = if let Some(after_dot) = rest.strip_prefix('.') {
        let digits = after_dot.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return false;
        }
        &after_dot[digits..]
    } else {
        rest
    };

    rest.is_empty() || rest == "Z" || rest == "z" || is_valid_tz_offset(rest)
}

fn is_valid_tz_offset(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() == 5 && (b[0] == b'+' || b[0] == b'-') {
        return b[1..].iter().all(u8::is_ascii_digit);
    }
    if b.len() == 6 && (b[0] == b'+' || b[0] == b'-') && b[3] == b':' {
        return b[1..3].iter().all(u8::is_ascii_digit) && b[4..6].iter().all(u8::is_ascii_digit);
    }
    false
}

fn format_param_for_duckdb(value: &Value, duckdb_type: &DuckDbType) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => {
            if matches!(duckdb_type, DuckDbType::TimestampTz) {
                Some(normalize_sf_timestamp(s))
            } else {
                Some(s.clone())
            }
        }
        other => Some(other.to_string()),
    }
}

fn normalize_sf_timestamp(s: &str) -> String {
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
