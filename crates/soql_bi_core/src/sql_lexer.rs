pub(crate) const DISALLOWED_FUNCTIONS: &[&str] = &[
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

pub(crate) const NON_TABLE_FROM_FUNCTIONS: &[&str] =
    &["EXTRACT", "TRIM", "SUBSTRING", "OVERLAY", "POSITION"];

/// Genuine SQL clause / boolean keywords that should never be treated as unquoted column names.
/// Contextual words like `DATE`, `YEAR`, `MONTH`, `DAY`, `TEXT`, `FIRST`, `LAST` are handled
/// contextually so unquoted columns with those names still resolve cleanly.
pub(crate) const SQL_CLAUSE_KEYWORDS: &[&str] = &[
    "TRUE", "FALSE", "NULL", "CASE", "WHEN", "THEN", "ELSE", "END", "AND", "OR", "NOT", "IS", "IN",
    "LIKE", "ILIKE", "SIMILAR", "TO", "BETWEEN", "CAST", "TRY_CAST", "AS", "DISTINCT", "ALL",
    "FILTER", "WHERE", "FROM", "FOR", "LEADING", "TRAILING", "BOTH", "ASC", "DESC", "NULLS", "INF",
    "NAN",
];

pub(crate) const SQL_LITERAL_PREFIX_WORDS: &[&str] =
    &["DATE", "TIME", "TIMESTAMP", "TIMESTAMPTZ", "INTERVAL"];

pub(crate) const SQL_EXTRACT_PART_WORDS: &[&str] = &[
    "YEAR", "YEARS", "QUARTER", "MONTH", "MONTHS", "WEEK", "DAY", "DAYS", "HOUR", "MINUTE",
    "SECOND", "EPOCH",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SqlTokenKind {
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
pub(crate) struct SqlToken {
    pub kind: SqlTokenKind,
    pub byte_start: usize,
    pub byte_end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SkippedSpan {
    Comment { end: usize },
    StringLiteral { end: usize },
    QuotedIdent { end: usize, ident: String },
}

/// Attempts to scan a SQL comment (`--`, nested `/* ... */`), string literal (`'...'`, `E'...'`,
/// `$$...$$`, `$tag$...$tag$`), or double-quoted identifier (`"..."`) starting at byte offset `start`.
/// Returns `Ok(None)` if `sql[start..]` does not begin with any of those constructs.
pub(crate) fn scan_sql_comment_or_literal(
    sql: &str,
    start: usize,
) -> Result<Option<SkippedSpan>, String> {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    if start >= len {
        return Ok(None);
    }

    // Line comment `-- ...`
    if bytes[start] == b'-' && start + 1 < len && bytes[start + 1] == b'-' {
        let mut i = start + 2;
        while i < len && bytes[i] != b'\n' {
            i += 1;
        }
        return Ok(Some(SkippedSpan::Comment { end: i }));
    }

    // Nested block comment `/* ... /* ... */ ... */` (DuckDB / PostgreSQL syntax)
    if bytes[start] == b'/' && start + 1 < len && bytes[start + 1] == b'*' {
        let mut i = start + 2;
        let mut depth = 1usize;
        while i + 1 < len && depth > 0 {
            if bytes[i] == b'/' && bytes[i + 1] == b'*' {
                depth += 1;
                i += 2;
            } else if bytes[i] == b'*' && bytes[i + 1] == b'/' {
                depth -= 1;
                i += 2;
            } else {
                i += 1;
            }
        }
        if depth != 0 {
            return Err("unterminated block comment in SQL".into());
        }
        return Ok(Some(SkippedSpan::Comment { end: i }));
    }

    // Dollar-quoted strings (`$$...$$` or `$tag$...$tag$`)
    if bytes[start] == b'$' {
        let mut j = start + 1;
        while j < len && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
            j += 1;
        }
        if j < len && bytes[j] == b'$' {
            let tag = &sql[start..=j];
            let search_from = j + 1;
            if let Some(rel_close) = sql[search_from..].find(tag) {
                let end = search_from + rel_close + tag.len();
                return Ok(Some(SkippedSpan::StringLiteral { end }));
            } else {
                return Err("unterminated dollar-quoted string in SQL".into());
            }
        }
    }

    // C-style escape string `E'...'` / `e'...'` (backslash escapes `\'`)
    if (bytes[start] == b'E' || bytes[start] == b'e')
        && start + 1 < len
        && bytes[start + 1] == b'\''
    {
        let mut i = start + 2;
        while i < len {
            if bytes[i] == b'\\' && i + 1 < len {
                let next_ch = sql[i + 1..].chars().next().unwrap();
                i += 1 + next_ch.len_utf8();
                continue;
            }
            if bytes[i] == b'\'' {
                if i + 1 < len && bytes[i + 1] == b'\'' {
                    i += 2;
                    continue;
                }
                return Ok(Some(SkippedSpan::StringLiteral { end: i + 1 }));
            }
            let ch = sql[i..].chars().next().unwrap();
            i += ch.len_utf8();
        }
        return Err("unterminated escape string literal in SQL".into());
    }

    // Standard single-quoted string literal `'...'`
    if bytes[start] == b'\'' {
        let mut i = start + 1;
        while i < len {
            if bytes[i] == b'\'' {
                if i + 1 < len && bytes[i + 1] == b'\'' {
                    i += 2;
                    continue;
                }
                return Ok(Some(SkippedSpan::StringLiteral { end: i + 1 }));
            }
            let ch = sql[i..].chars().next().unwrap();
            i += ch.len_utf8();
        }
        return Err("unterminated string literal in SQL".into());
    }

    // Double-quoted identifier `"..."`
    if bytes[start] == b'"' {
        let mut i = start + 1;
        let mut ident = String::new();
        while i < len {
            if bytes[i] == b'"' {
                if i + 1 < len && bytes[i + 1] == b'"' {
                    ident.push('"');
                    i += 2;
                    continue;
                }
                return Ok(Some(SkippedSpan::QuotedIdent { end: i + 1, ident }));
            }
            let ch = sql[i..].chars().next().unwrap();
            ident.push(ch);
            i += ch.len_utf8();
        }
        return Err("unterminated double-quoted identifier in SQL".into());
    }

    Ok(None)
}

/// Tokenizes DuckDB SQL while strictly handling line comments (`--`), nested block comments
/// (`/* /* */ */`), single-quoted strings (`'...'`), C-style escape strings (`E'...'`),
/// dollar-quoted strings (`$$...$$` / `$tag$...$tag$`), and double-quoted identifiers (`"..."`).
pub(crate) fn tokenize_sql(sql: &str) -> Result<Vec<SqlToken>, String> {
    let mut tokens = Vec::new();
    let len = sql.len();
    let mut i = 0;

    while i < len {
        let ch = sql[i..].chars().next().unwrap();
        if ch.is_whitespace() {
            i += ch.len_utf8();
            continue;
        }

        if let Some(span) = scan_sql_comment_or_literal(sql, i)? {
            match span {
                SkippedSpan::Comment { end } => {
                    i = end;
                }
                SkippedSpan::StringLiteral { end } => {
                    tokens.push(SqlToken {
                        kind: SqlTokenKind::StringLiteral,
                        byte_start: i,
                        byte_end: end,
                    });
                    i = end;
                }
                SkippedSpan::QuotedIdent { end, ident } => {
                    tokens.push(SqlToken {
                        kind: SqlTokenKind::QuotedIdent(ident),
                        byte_start: i,
                        byte_end: end,
                    });
                    i = end;
                }
            }
            continue;
        }

        if ch.is_ascii_alphabetic() || ch == '_' {
            let byte_start = i;
            i += ch.len_utf8();
            while i < len {
                let next = sql[i..].chars().next().unwrap();
                if next.is_ascii_alphanumeric() || next == '_' {
                    i += next.len_utf8();
                } else {
                    break;
                }
            }
            tokens.push(SqlToken {
                kind: SqlTokenKind::Word(sql[byte_start..i].to_string()),
                byte_start,
                byte_end: i,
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
        let byte_end = i + ch.len_utf8();
        tokens.push(SqlToken {
            kind,
            byte_start: i,
            byte_end,
        });
        i = byte_end;
    }

    Ok(tokens)
}
