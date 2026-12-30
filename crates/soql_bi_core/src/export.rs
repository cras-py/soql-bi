use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use duckdb::Connection;
use rust_xlsxwriter::{Format, Workbook as XlsxWorkbook};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::data_model::Relationship;
use crate::duckdb_loader::DuckDbType;
use crate::join_planner::DatasetTableRef;
use crate::measures::Measure;
use crate::reporting::{
    execute_visual_query_with_mode, CrossFilter, DrillThroughFilter, FiscalCalendar, Page,
    PageSlicer, TableQueryMode, Visual, VisualData,
};
use crate::CoreError;

pub const MAX_EXPORT_ROWS: usize = 150_000;
const XLSX_MAX_SHEET_NAME_LEN: usize = 31;
const WIDTH_SAMPLE_ROWS: usize = 500;
const MAX_COLUMN_WIDTH_CHARS: f64 = 52.0;

#[derive(Debug, Clone, PartialEq)]
pub enum ExportCell {
    Null,
    Text(String),
    Number(f64),
    Bool(bool),
}

impl ExportCell {
    fn from_opt_f64(val: Option<f64>) -> Self {
        match val.filter(|v| v.is_finite()) {
            Some(v) => Self::Number(v),
            None => Self::Null,
        }
    }

    fn from_json_value(val: &Value, is_numeric_col: bool) -> Self {
        match val {
            Value::Null => Self::Null,
            Value::Bool(b) => Self::Bool(*b),
            Value::Number(n) => match n.as_f64().filter(|v| v.is_finite()) {
                Some(f) => Self::Number(f),
                None => Self::Text(n.to_string()),
            },
            Value::String(s) => {
                // DuckDB DECIMAL columns are serialized as strings in JSON preview; restore
                // numeric typing for spreadsheet exports when cleanly parseable.
                if is_numeric_col {
                    if let Ok(parsed) = s.trim().parse::<f64>() {
                        if parsed.is_finite() {
                            return Self::Number(parsed);
                        }
                    }
                }
                Self::Text(s.clone())
            }
            other => Self::Text(other.to_string()),
        }
    }

    fn display_str(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Text(s) => s.clone(),
            Self::Number(n) => n.to_string(),
            Self::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ExportTable {
    pub title: String,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<ExportCell>>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub rows_exported: usize,
    pub sheet_count: usize,
    pub truncated: bool,
}

#[allow(clippy::too_many_arguments)]
pub fn build_visual_export_table(
    conn: &Connection,
    visual: &Visual,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    measures: &[Measure],
    slicers: &[PageSlicer],
    filters: &[CrossFilter],
    drill_through_filters: &[DrillThroughFilter],
    fiscal_calendar: &FiscalCalendar,
) -> Result<ExportTable, CoreError> {
    let data = execute_visual_query_with_mode(
        conn,
        visual,
        datasets,
        relationships,
        measures,
        slicers,
        filters,
        drill_through_filters,
        fiscal_calendar,
        TableQueryMode::ExportCap {
            max_rows: MAX_EXPORT_ROWS,
        },
    )?;
    visual_data_to_export_table(&visual.title, data)
}

fn json_row_to_export_cells(row: &[Value], numeric_flags: &[bool]) -> Vec<ExportCell> {
    row.iter()
        .enumerate()
        .map(|(idx, val)| {
            ExportCell::from_json_value(val, numeric_flags.get(idx).copied().unwrap_or(false))
        })
        .collect()
}

pub fn visual_data_to_export_table(
    title: &str,
    data: VisualData,
) -> Result<ExportTable, CoreError> {
    match data {
        VisualData::Incomplete { message } => Err(CoreError::InvalidVisual(format!(
            "Cannot export incomplete Visual `{title}`: {message}"
        ))),
        VisualData::Table {
            columns,
            rows,
            total_rows,
            totals,
            ..
        } => {
            let headers: Vec<String> = columns.iter().map(|c| c.label.clone()).collect();
            let numeric_flags: Vec<bool> = columns
                .iter()
                .map(|c| DuckDbType::from_sql(&c.duckdb_type).is_numeric())
                .collect();
            let truncated = total_rows > rows.len();
            let mut export_rows: Vec<Vec<ExportCell>> = rows
                .iter()
                .map(|r| json_row_to_export_cells(r, &numeric_flags))
                .collect();

            if let Some(total_cells) = totals {
                let mut total_row = json_row_to_export_cells(&total_cells, &numeric_flags);
                if let Some(first_non_numeric) = numeric_flags.iter().position(|&is_num| !is_num) {
                    if matches!(total_row.get(first_non_numeric), Some(ExportCell::Null)) {
                        total_row[first_non_numeric] = ExportCell::Text("Total".into());
                    }
                }
                export_rows.push(total_row);
            }

            Ok(ExportTable {
                title: title.to_string(),
                headers,
                rows: export_rows,
                truncated,
            })
        }
        VisualData::BarChart {
            dimension_label,
            value_label,
            categories,
            values,
            ..
        } => {
            let headers = vec![dimension_label, value_label];
            let rows: Vec<Vec<ExportCell>> = categories
                .into_iter()
                .zip(values)
                .map(|(cat, val)| vec![ExportCell::Text(cat), ExportCell::from_opt_f64(val)])
                .collect();
            Ok(ExportTable {
                title: title.to_string(),
                headers,
                rows,
                truncated: false,
            })
        }
        VisualData::SeriesChart {
            dimension_label,
            categories,
            series,
            ..
        } => {
            let mut headers = Vec::with_capacity(1 + series.len());
            headers.push(dimension_label);
            for s in &series {
                headers.push(s.name.clone());
            }
            let rows: Vec<Vec<ExportCell>> = categories
                .into_iter()
                .enumerate()
                .map(|(idx, cat)| {
                    let mut row = Vec::with_capacity(1 + series.len());
                    row.push(ExportCell::Text(cat));
                    for s in &series {
                        let val = s.values.get(idx).copied().flatten();
                        row.push(ExportCell::from_opt_f64(val));
                    }
                    row
                })
                .collect();
            Ok(ExportTable {
                title: title.to_string(),
                headers,
                rows,
                truncated: false,
            })
        }
        VisualData::KpiCard {
            value_label,
            value,
            record_count,
            ..
        } => Ok(ExportTable {
            title: title.to_string(),
            headers: vec![
                "Measure / Field".into(),
                "Value".into(),
                "Record Count".into(),
            ],
            rows: vec![vec![
                ExportCell::Text(value_label),
                ExportCell::from_opt_f64(value),
                ExportCell::Number(record_count as f64),
            ]],
            truncated: false,
        }),
        VisualData::Scatter {
            x_label,
            y_label,
            size_label,
            detail_label,
            legend_label,
            series,
            ..
        } => {
            let has_detail = detail_label.is_some();
            let has_legend = legend_label.is_some();
            let has_size = size_label.is_some();

            let mut headers = Vec::new();
            if let Some(dl) = detail_label {
                headers.push(dl);
            }
            if let Some(ll) = legend_label {
                headers.push(ll);
            }
            headers.push(x_label);
            headers.push(y_label);
            if let Some(sl) = size_label {
                headers.push(sl);
            }

            let mut rows = Vec::new();
            for s in series {
                for pt in s.points {
                    let mut row = Vec::with_capacity(headers.len());
                    if has_detail {
                        row.push(match pt.label {
                            Some(lbl) => ExportCell::Text(lbl),
                            None => ExportCell::Null,
                        });
                    }
                    if has_legend {
                        row.push(match &s.legend_value {
                            Some(lv) => ExportCell::Text(lv.clone()),
                            None => ExportCell::Text(s.name.clone()),
                        });
                    }
                    row.push(ExportCell::Number(pt.x));
                    row.push(ExportCell::Number(pt.y));
                    if has_size {
                        row.push(ExportCell::from_opt_f64(pt.size));
                    }
                    rows.push(row);
                }
            }
            Ok(ExportTable {
                title: title.to_string(),
                headers,
                rows,
                truncated: false,
            })
        }
        VisualData::Matrix {
            row_labels,
            value_specs,
            column_keys,
            rows,
            column_totals,
            grand_totals,
            show_row_totals,
            show_column_totals,
            ..
        } => {
            let multi_val = value_specs.len() > 1;
            let has_col_pivot = !column_keys.is_empty();
            let mut headers: Vec<String> = row_labels.clone();

            if has_col_pivot {
                for ck in &column_keys {
                    let ck_label = ck.join(" / ");
                    for vs in &value_specs {
                        if multi_val {
                            headers.push(format!("{ck_label} — {}", vs.label));
                        } else {
                            headers.push(ck_label.clone());
                        }
                    }
                }
                if show_row_totals {
                    for vs in &value_specs {
                        if multi_val {
                            headers.push(format!("Total — {}", vs.label));
                        } else {
                            headers.push("Total".into());
                        }
                    }
                }
            } else {
                for vs in &value_specs {
                    headers.push(vs.label.clone());
                }
            }

            let mut export_rows: Vec<Vec<ExportCell>> = Vec::with_capacity(rows.len() + 1);
            for mrow in rows {
                let mut row = Vec::with_capacity(headers.len());
                for rk in mrow.row_keys {
                    row.push(ExportCell::Text(rk));
                }
                for col_slice in mrow.cells {
                    for val in col_slice {
                        row.push(ExportCell::from_opt_f64(val));
                    }
                }
                if has_col_pivot && show_row_totals {
                    for val in mrow.row_totals {
                        row.push(ExportCell::from_opt_f64(val));
                    }
                }
                export_rows.push(row);
            }

            if show_column_totals && !row_labels.is_empty() && !export_rows.is_empty() {
                let mut total_row = Vec::with_capacity(headers.len());
                total_row.push(ExportCell::Text("Total".into()));
                for _ in 1..row_labels.len() {
                    total_row.push(ExportCell::Null);
                }
                if has_col_pivot {
                    for col_tot in column_totals {
                        for val in col_tot {
                            total_row.push(ExportCell::from_opt_f64(val));
                        }
                    }
                    if show_row_totals {
                        for val in grand_totals {
                            total_row.push(ExportCell::from_opt_f64(val));
                        }
                    }
                } else {
                    for val in grand_totals {
                        total_row.push(ExportCell::from_opt_f64(val));
                    }
                }
                export_rows.push(total_row);
            }

            Ok(ExportTable {
                title: title.to_string(),
                headers,
                rows: export_rows,
                truncated: false,
            })
        }
    }
}

fn write_csv_field<W: Write>(w: &mut W, text: &str) -> std::io::Result<()> {
    let needs_quotes = text.contains([',', '"', '\r', '\n']);
    if !needs_quotes {
        w.write_all(text.as_bytes())
    } else {
        w.write_all(b"\"")?;
        for ch in text.chars() {
            if ch == '"' {
                w.write_all(b"\"\"")?;
            } else {
                let mut buf = [0u8; 4];
                w.write_all(ch.encode_utf8(&mut buf).as_bytes())?;
            }
        }
        w.write_all(b"\"")
    }
}

fn write_csv_record<W: Write, S: AsRef<str>>(
    w: &mut W,
    fields: impl IntoIterator<Item = S>,
) -> Result<(), CoreError> {
    for (idx, field) in fields.into_iter().enumerate() {
        if idx > 0 {
            w.write_all(b",")
                .map_err(|err| CoreError::Export(err.to_string()))?;
        }
        write_csv_field(w, field.as_ref()).map_err(|err| CoreError::Export(err.to_string()))?;
    }
    w.write_all(b"\r\n")
        .map_err(|err| CoreError::Export(err.to_string()))
}

pub fn write_table_to_csv(table: &ExportTable, path: &Path) -> Result<ExportResult, CoreError> {
    let file = File::create(path)
        .map_err(|err| CoreError::Export(format!("failed to create CSV file: {err}")))?;
    let mut writer = BufWriter::new(file);

    write_csv_record(&mut writer, &table.headers)?;
    for row in &table.rows {
        write_csv_record(&mut writer, row.iter().map(ExportCell::display_str))?;
    }

    writer
        .flush()
        .map_err(|err| CoreError::Export(format!("failed to flush CSV file: {err}")))?;

    Ok(ExportResult {
        path: path.to_string_lossy().into_owned(),
        rows_exported: table.rows.len(),
        sheet_count: 1,
        truncated: table.truncated,
    })
}

/// Sanitizes an arbitrary Visual title into a valid, unique Excel worksheet name
/// (<= 31 UTF-16 code units, no `: \ / ? * [ ] \0`, no leading/trailing apostrophe,
/// not reserved `"History"`, Unicode case-insensitively unique within the workbook).
pub fn sanitize_xlsx_sheet_name(raw: &str, used_lower: &mut HashSet<String>) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| c != '\0')
        .map(|c| match c {
            ':' | '\\' | '/' | '?' | '*' | '[' | ']' | '\r' | '\n' | '\t' => ' ',
            other => other,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('\'').trim();
    let base = if trimmed.is_empty() {
        "Visual"
    } else {
        trimmed
    };

    let base_truncated = truncate_utf16(base, XLSX_MAX_SHEET_NAME_LEN);
    let candidate = base_truncated.trim_end_matches('\'').trim().to_string();
    let candidate = if candidate.is_empty() {
        "Visual".to_string()
    } else {
        candidate
    };

    if !candidate.eq_ignore_ascii_case("history") && used_lower.insert(candidate.to_lowercase()) {
        return candidate;
    }

    for n in 2..=999 {
        let suffix = format!(" ({n})");
        let max_prefix = XLSX_MAX_SHEET_NAME_LEN.saturating_sub(suffix.len());
        let prefix = truncate_utf16(base, max_prefix)
            .trim_end_matches('\'')
            .trim()
            .to_string();
        let next = format!("{prefix}{suffix}");
        if !next.eq_ignore_ascii_case("history") && used_lower.insert(next.to_lowercase()) {
            return next;
        }
    }

    let fallback = format!("Visual {}", used_lower.len() + 1);
    used_lower.insert(fallback.to_lowercase());
    fallback
}

fn truncate_utf16(s: &str, max_units: usize) -> String {
    let mut out = String::new();
    let mut used = 0;
    for ch in s.chars() {
        let w = ch.len_utf16();
        if used + w > max_units {
            break;
        }
        out.push(ch);
        used += w;
    }
    out
}

pub fn write_tables_to_xlsx(
    tables: &[ExportTable],
    path: &Path,
) -> Result<ExportResult, CoreError> {
    if tables.is_empty() {
        return Err(CoreError::Export(
            "No configured Visuals to export on this Page".into(),
        ));
    }

    let mut workbook = XlsxWorkbook::new();
    let header_format = Format::new().set_bold();
    let mut used_sheet_names: HashSet<String> = HashSet::new();
    let mut total_rows_exported: usize = 0;
    let mut any_truncated = false;

    for table in tables {
        let sheet_name = sanitize_xlsx_sheet_name(&table.title, &mut used_sheet_names);
        let worksheet = workbook.add_worksheet();
        worksheet
            .set_name(&sheet_name)
            .map_err(|err| CoreError::Export(format!("Excel worksheet name error: {err}")))?;

        let mut col_widths: Vec<usize> = table
            .headers
            .iter()
            .map(|h| h.chars().count().max(8))
            .collect();

        for (col_idx, header) in table.headers.iter().enumerate() {
            let col_u16 = u16::try_from(col_idx)
                .map_err(|_| CoreError::Export("Visual exceeds Excel column limit".into()))?;
            worksheet
                .write_string_with_format(0, col_u16, header, &header_format)
                .map_err(|err| CoreError::Export(format!("Excel write error: {err}")))?;
        }

        for (row_offset, row) in table.rows.iter().enumerate() {
            let excel_row = u32::try_from(row_offset + 1)
                .map_err(|_| CoreError::Export("Visual exceeds Excel row limit".into()))?;
            for (col_idx, cell) in row.iter().enumerate() {
                let col_u16 = u16::try_from(col_idx)
                    .map_err(|_| CoreError::Export("Visual exceeds Excel column limit".into()))?;
                if row_offset < WIDTH_SAMPLE_ROWS {
                    let cell_len = cell.display_str().chars().count();
                    if let Some(slot) = col_widths.get_mut(col_idx) {
                        if cell_len > *slot {
                            *slot = cell_len;
                        }
                    }
                }
                match cell {
                    ExportCell::Null => {}
                    ExportCell::Text(s) => {
                        worksheet
                            .write_string(excel_row, col_u16, s)
                            .map_err(|err| {
                                CoreError::Export(format!("Excel write error: {err}"))
                            })?;
                    }
                    ExportCell::Number(n) => {
                        worksheet
                            .write_number(excel_row, col_u16, *n)
                            .map_err(|err| {
                                CoreError::Export(format!("Excel write error: {err}"))
                            })?;
                    }
                    ExportCell::Bool(b) => {
                        worksheet
                            .write_boolean(excel_row, col_u16, *b)
                            .map_err(|err| {
                                CoreError::Export(format!("Excel write error: {err}"))
                            })?;
                    }
                }
            }
        }

        for (col_idx, width) in col_widths.into_iter().enumerate() {
            if let Ok(col_u16) = u16::try_from(col_idx) {
                let fitted = ((width + 2) as f64).min(MAX_COLUMN_WIDTH_CHARS);
                let _ = worksheet.set_column_width(col_u16, fitted);
            }
        }

        total_rows_exported += table.rows.len();
        any_truncated |= table.truncated;
    }

    workbook
        .save(path)
        .map_err(|err| CoreError::Export(format!("failed to save Excel file: {err}")))?;

    Ok(ExportResult {
        path: path.to_string_lossy().into_owned(),
        rows_exported: total_rows_exported,
        sheet_count: tables.len(),
        truncated: any_truncated,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn export_page_to_xlsx(
    conn: &Connection,
    page: &Page,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    measures: &[Measure],
    filters: &[CrossFilter],
    drill_through_filters: &[DrillThroughFilter],
    fiscal_calendar: &FiscalCalendar,
    path: &Path,
) -> Result<ExportResult, CoreError> {
    let mut tables = Vec::new();
    for visual in &page.visuals {
        let data = execute_visual_query_with_mode(
            conn,
            visual,
            datasets,
            relationships,
            measures,
            &page.slicers,
            filters,
            drill_through_filters,
            fiscal_calendar,
            TableQueryMode::ExportCap {
                max_rows: MAX_EXPORT_ROWS,
            },
        )?;
        if matches!(data, VisualData::Incomplete { .. }) {
            continue;
        }
        tables.push(visual_data_to_export_table(&visual.title, data)?);
    }

    write_tables_to_xlsx(&tables, path)
}
