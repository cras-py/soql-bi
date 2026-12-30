use std::collections::{HashMap, HashSet};

use duckdb::{params_from_iter, Connection};

use crate::data_model::{BrokenReferenceKind, Relationship, SchemaDriftWarning};
use crate::duckdb_loader::DuckDbType;
use crate::join_planner::{
    build_filter_clause_from_specs, build_join_plan, resolve_dataset_column, DatasetTableRef,
    FilterSpec,
};
use crate::{CoreError, DatasetSummary};

use super::query::sanitize_opt_f64;
use super::types::{
    CategoricalSlicerOption, DateGranularity, DrillThroughFilter, FieldRef, FiscalCalendar,
    PageSlicer, Report, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection, ValueField,
    VisualFilter, VisualFilterCondition, MAX_TOP_N_COUNT,
};

pub const DEFAULT_SLICER_OPTIONS_LIMIT: usize = 200;
const MAX_SLICER_OPTIONS_LIMIT: usize = 1000;

fn dedupe_strings(values: &[String]) -> Vec<String> {
    let mut deduped = Vec::with_capacity(values.len());
    for v in values {
        if !deduped.contains(v) {
            deduped.push(v.clone());
        }
    }
    deduped
}

fn validate_numeric_bounds(
    min: Option<f64>,
    max: Option<f64>,
    label: &str,
    make_err: impl Fn(String) -> CoreError,
) -> Result<(), CoreError> {
    if let Some(lo) = min {
        if !lo.is_finite() {
            return Err(make_err(format!("{label} minimum must be a finite number")));
        }
    }
    if let Some(hi) = max {
        if !hi.is_finite() {
            return Err(make_err(format!("{label} maximum must be a finite number")));
        }
    }
    if let (Some(lo), Some(hi)) = (min, max) {
        if lo > hi {
            return Err(make_err(format!("{label} minimum cannot exceed maximum")));
        }
    }
    Ok(())
}

fn normalize_and_validate_date_range(
    start: Option<&str>,
    end: Option<&str>,
    label: &str,
    make_err: impl Fn(String) -> CoreError,
) -> Result<(Option<String>, Option<String>), CoreError> {
    let clean_start = start
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_end = end
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref s) = clean_start {
        if !is_valid_iso_date_or_timestamp(s) {
            return Err(make_err(format!(
                "{label} start `{s}` must be an ISO date (YYYY-MM-DD) or ISO timestamp"
            )));
        }
    }
    if let Some(ref e) = clean_end {
        if !is_valid_iso_date_or_timestamp(e) {
            return Err(make_err(format!(
                "{label} end `{e}` must be an ISO date (YYYY-MM-DD) or ISO timestamp"
            )));
        }
    }
    if let (Some(ref s), Some(ref e)) = (&clean_start, &clean_end) {
        let s_day = &s[..10];
        let e_day = &e[..10];
        if s_day > e_day || (s_day == e_day && s.len() > 10 && e.len() > 10 && s > e) {
            return Err(make_err(format!(
                "{label} start date cannot be after end date"
            )));
        }
    }
    Ok((clean_start, clean_end))
}

/// Validates a `SlicerInput` against the current Data Model schemas and normalizes its
/// optional `selection` (collapsing inactive selections to `None`).
pub fn validate_slicer_input(
    input: &SlicerInput,
    datasets: &HashMap<String, DatasetSummary>,
) -> Result<(String, Option<SlicerSelection>), CoreError> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err(CoreError::InvalidSlicer(
            "Slicer title cannot be empty".into(),
        ));
    }
    if !input.field.is_non_empty() {
        return Err(CoreError::InvalidSlicer(
            "Slicer must be bound to a Dataset or Derived Table column".into(),
        ));
    }

    let ds = datasets
        .get(&input.field.dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(input.field.dataset_id.clone()))?;
    let col = resolve_dataset_column(ds, &input.field.column)?;
    let col_type = DuckDbType::from_sql(&col.duckdb_type);

    match input.mode {
        SlicerMode::Categorical => {}
        SlicerMode::NumericRange => {
            if !col_type.is_numeric() {
                return Err(CoreError::InvalidSlicer(format!(
                    "Numeric Range Slicer requires a numeric column, but `{}` has type {}",
                    col.name, col.duckdb_type
                )));
            }
        }
        SlicerMode::DateRange => {
            if !col_type.is_date() {
                return Err(CoreError::InvalidSlicer(format!(
                    "Date Range Slicer requires a DATE or TIMESTAMPTZ column, but `{}` has type {}",
                    col.name, col.duckdb_type
                )));
            }
        }
    }

    let normalized_selection = match &input.selection {
        None => None,
        Some(sel) => match (input.mode, sel) {
            (
                SlicerMode::Categorical,
                SlicerSelection::Categorical {
                    values,
                    include_null,
                },
            ) => {
                let deduped = dedupe_strings(values);
                if deduped.is_empty() && !include_null {
                    None
                } else {
                    Some(SlicerSelection::Categorical {
                        values: deduped,
                        include_null: *include_null,
                    })
                }
            }
            (SlicerMode::NumericRange, SlicerSelection::NumericRange { min, max }) => {
                validate_numeric_bounds(
                    *min,
                    *max,
                    "Numeric Range Slicer",
                    CoreError::InvalidSlicer,
                )?;
                if min.is_none() && max.is_none() {
                    None
                } else {
                    Some(SlicerSelection::NumericRange {
                        min: *min,
                        max: *max,
                    })
                }
            }
            (SlicerMode::DateRange, SlicerSelection::DateRange { start, end }) => {
                let (clean_start, clean_end) = normalize_and_validate_date_range(
                    start.as_deref(),
                    end.as_deref(),
                    "Date Range Slicer",
                    CoreError::InvalidSlicer,
                )?;
                if clean_start.is_none() && clean_end.is_none() {
                    None
                } else {
                    Some(SlicerSelection::DateRange {
                        start: clean_start,
                        end: clean_end,
                    })
                }
            }
            _ => {
                return Err(CoreError::InvalidSlicer(
                    "Slicer selection kind does not match Slicer mode".into(),
                ));
            }
        },
    };

    Ok((title, normalized_selection))
}

/// Validates and normalizes `VisualFilter` entries persisted on a `Visual`.
pub fn validate_and_normalize_visual_filters(
    filters: Vec<VisualFilter>,
) -> Result<Vec<VisualFilter>, CoreError> {
    let mut normalized = Vec::with_capacity(filters.len());
    let mut seen_top_n_targets: HashSet<(String, String, Option<DateGranularity>)> = HashSet::new();
    for mut filter in filters {
        if !filter.field.is_non_empty() {
            return Err(CoreError::InvalidVisual(
                "Visual Filter must reference a Dataset or Derived Table column".into(),
            ));
        }
        if filter.id.trim().is_empty() {
            filter.id = uuid::Uuid::new_v4().to_string();
        }
        filter.condition = match filter.condition {
            VisualFilterCondition::Categorical {
                values,
                include_null,
                exclude,
            } => VisualFilterCondition::Categorical {
                values: dedupe_strings(&values),
                include_null,
                exclude,
            },
            VisualFilterCondition::NumericRange { min, max } => {
                validate_numeric_bounds(
                    min,
                    max,
                    "Visual Filter numeric",
                    CoreError::InvalidVisual,
                )?;
                VisualFilterCondition::NumericRange { min, max }
            }
            VisualFilterCondition::DateRange { start, end } => {
                let (clean_start, clean_end) = normalize_and_validate_date_range(
                    start.as_deref(),
                    end.as_deref(),
                    "Visual Filter",
                    CoreError::InvalidVisual,
                )?;
                VisualFilterCondition::DateRange {
                    start: clean_start,
                    end: clean_end,
                }
            }
            VisualFilterCondition::TopN {
                direction,
                count,
                mut by,
            } => {
                if count == 0 || count > MAX_TOP_N_COUNT {
                    return Err(CoreError::InvalidVisual(format!(
                        "Top-N Visual Filter count must be between 1 and {MAX_TOP_N_COUNT}, got {count}"
                    )));
                }
                by = if let Some(mid) = by.measure_id_str() {
                    ValueField::new_measure(mid)
                } else {
                    by.measure_id = None;
                    by
                };
                if by.is_non_empty() {
                    let target_key = (
                        filter.field.dataset_id.clone(),
                        filter.field.column.to_ascii_lowercase(),
                        filter.field.date_granularity,
                    );
                    if !seen_top_n_targets.insert(target_key) {
                        return Err(CoreError::InvalidVisual(format!(
                            "Duplicate active Top-N Visual Filter targeting `{}` on the same Visual",
                            filter.field.column
                        )));
                    }
                }
                VisualFilterCondition::TopN {
                    direction,
                    count,
                    by,
                }
            }
        };
        normalized.push(filter);
    }
    Ok(normalized)
}

/// Request parameters for querying available option domains on a `FieldRef`.
pub struct FieldOptionsQuery<'a> {
    pub field: &'a FieldRef,
    pub mode: SlicerMode,
    pub filter_specs: &'a [FilterSpec],
    pub current_slicer_id: Option<&'a str>,
    pub search: Option<&'a str>,
    pub limit: Option<usize>,
}

/// Evaluates the available option domain (distinct categorical values with counts, or
/// numeric/date min–max bounds) for `slicer`, cascading under the active selections of
/// *sibling* Slicers on the same Page and any incoming Drill-Through filters while
/// ignoring ephemeral click CrossFilters.
#[allow(clippy::too_many_arguments)]
pub fn execute_slicer_options_query(
    conn: &Connection,
    slicer: &PageSlicer,
    page_slicers: &[PageSlicer],
    drill_through_filters: &[DrillThroughFilter],
    fiscal_calendar: &FiscalCalendar,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    search: Option<&str>,
    limit: Option<usize>,
) -> Result<SlicerOptions, CoreError> {
    let mut filter_specs: Vec<FilterSpec> = page_slicers
        .iter()
        .filter(|other| other.id != slicer.id)
        .filter_map(FilterSpec::from_page_slicer)
        .collect();
    for dt in drill_through_filters {
        if let Some(spec) = FilterSpec::from_drill_through_filter_with_calendar(dt, fiscal_calendar)
        {
            filter_specs.push(spec);
        }
    }

    execute_field_options_query(
        conn,
        datasets,
        relationships,
        &FieldOptionsQuery {
            field: &slicer.field,
            mode: slicer.mode,
            filter_specs: &filter_specs,
            current_slicer_id: Some(slicer.id.as_str()),
            search,
            limit,
        },
    )
}

/// Evaluates the option domain (distinct categorical values + counts, numeric min/max, or
/// date min/max) for any `FieldRef` under optional `filter_specs`.
pub fn execute_field_options_query(
    conn: &Connection,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    query: &FieldOptionsQuery<'_>,
) -> Result<SlicerOptions, CoreError> {
    let entry = datasets
        .get(&query.field.dataset_id)
        .ok_or_else(|| CoreError::DatasetNotFound(query.field.dataset_id.clone()))?;
    let col = resolve_dataset_column(entry.summary, &query.field.column)?;

    let plan = build_join_plan(
        datasets,
        relationships,
        &[query.field.dataset_id.as_str()],
        Some(query.field.dataset_id.as_str()),
    )?;
    let from_sql = plan.from_and_joins_sql();

    let filter_clause = build_filter_clause_from_specs(
        datasets,
        relationships,
        &plan,
        query.filter_specs,
        "",
        query.current_slicer_id,
    );

    let qualified_col = plan.qualified_column(&query.field.dataset_id, &col.name)?;
    let search = query.search;
    let limit = query.limit;

    match query.mode {
        SlicerMode::Categorical => {
            let max_opts = limit
                .unwrap_or(DEFAULT_SLICER_OPTIONS_LIMIT)
                .clamp(1, MAX_SLICER_OPTIONS_LIMIT);
            let clean_search = search.map(str::trim).filter(|s| !s.is_empty());

            // Count NULL rows under sibling Slicers (show `(Blank)` when nulls exist and match search if any).
            let null_where = append_where(
                &filter_clause.where_sql,
                &format!("{qualified_col} IS NULL"),
            );
            let null_sql = format!("SELECT COUNT(*) FROM {from_sql}{null_where}");
            let null_count_i64: i64 = conn.query_row(
                &null_sql,
                params_from_iter(filter_clause.params.iter()),
                |row| row.get(0),
            )?;
            let null_count = usize::try_from(null_count_i64).unwrap_or(0);

            let mut non_null_where = append_where(
                &filter_clause.where_sql,
                &format!("{qualified_col} IS NOT NULL"),
            );
            let mut query_params = filter_clause.params.clone();
            if let Some(q) = clean_search {
                non_null_where = append_where(
                    &non_null_where,
                    &format!("CONTAINS(LOWER(CAST({qualified_col} AS VARCHAR)), LOWER(?))"),
                );
                query_params.push(q.to_string());
            }

            let distinct_sql = format!(
                "SELECT COUNT(DISTINCT CAST({qualified_col} AS VARCHAR)) FROM {from_sql}{non_null_where}"
            );
            let total_distinct_i64: i64 = conn.query_row(
                &distinct_sql,
                params_from_iter(query_params.iter()),
                |row| row.get(0),
            )?;
            let total_distinct = usize::try_from(total_distinct_i64).unwrap_or(0);

            let opts_sql = format!(
                "SELECT CAST({qualified_col} AS VARCHAR) AS val, COUNT(*) AS cnt \
                 FROM {from_sql}{non_null_where} \
                 GROUP BY 1 \
                 ORDER BY 2 DESC, 1 ASC \
                 LIMIT {max_opts}"
            );
            let mut stmt = conn.prepare(&opts_sql)?;
            let mut cursor = stmt.query(params_from_iter(query_params.iter()))?;
            let mut options = Vec::new();
            while let Some(row) = cursor.next()? {
                let value: String = row.get(0)?;
                let cnt_i64: i64 = row.get(1)?;
                options.push(CategoricalSlicerOption {
                    value,
                    count: usize::try_from(cnt_i64).unwrap_or(0),
                });
            }

            let truncated = total_distinct > options.len();
            Ok(SlicerOptions::Categorical {
                options,
                has_null: null_count > 0,
                null_count,
                total_distinct,
                truncated,
            })
        }
        SlicerMode::NumericRange => {
            let sql = format!(
                "SELECT MIN(CAST({qualified_col} AS DOUBLE)), MAX(CAST({qualified_col} AS DOUBLE)) \
                 FROM {from_sql}{}",
                filter_clause.where_sql
            );
            let (min_val, max_val): (Option<f64>, Option<f64>) =
                conn.query_row(&sql, params_from_iter(filter_clause.params.iter()), |row| {
                    Ok((sanitize_opt_f64(row.get(0)?), sanitize_opt_f64(row.get(1)?)))
                })?;
            Ok(SlicerOptions::NumericRange {
                min: min_val,
                max: max_val,
            })
        }
        SlicerMode::DateRange => {
            let col_type = DuckDbType::from_sql(&col.duckdb_type);
            let (min_expr, max_expr) = match col_type {
                DuckDbType::Date => (
                    format!("CAST(MIN({qualified_col}) AS VARCHAR)"),
                    format!("CAST(MAX({qualified_col}) AS VARCHAR)"),
                ),
                DuckDbType::TimestampTz => (
                    format!("SUBSTR(CAST(MIN({qualified_col}) AS VARCHAR), 1, 10)"),
                    format!("SUBSTR(CAST(MAX({qualified_col}) AS VARCHAR), 1, 10)"),
                ),
                _ => (
                    format!("MIN(CAST({qualified_col} AS VARCHAR))"),
                    format!("MAX(CAST({qualified_col} AS VARCHAR))"),
                ),
            };
            let sql = format!(
                "SELECT {min_expr}, {max_expr} FROM {from_sql}{}",
                filter_clause.where_sql
            );
            let (min_val, max_val): (Option<String>, Option<String>) =
                conn.query_row(&sql, params_from_iter(filter_clause.params.iter()), |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?;
            Ok(SlicerOptions::DateRange {
                min: min_val,
                max: max_val,
            })
        }
    }
}

fn is_valid_iso_date_or_timestamp(raw: &str) -> bool {
    let b = raw.as_bytes();
    if b.len() < 10 {
        return false;
    }
    if !(b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit))
    {
        return false;
    }
    let month: u32 = match raw[5..7].parse() {
        Ok(m) if (1..=12).contains(&m) => m,
        _ => return false,
    };
    let day: u32 = match raw[8..10].parse() {
        Ok(d) => d,
        Err(_) => return false,
    };
    let year: u32 = match raw[0..4].parse() {
        Ok(y) => y,
        Err(_) => return false,
    };
    let is_leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    if day < 1 || day > max_day {
        return false;
    }
    if b.len() == 10 {
        return true;
    }
    // Accept ISO-8601 timestamps like YYYY-MM-DDTHH:MM:SS... or YYYY-MM-DD HH:MM:SS...
    (b[10] == b'T' || b[10] == b't' || b[10] == b' ')
        && b.len() >= 16
        && b[11..13].iter().all(u8::is_ascii_digit)
        && b[13] == b':'
        && b[14..16].iter().all(u8::is_ascii_digit)
}

fn append_where(existing: &str, cond: &str) -> String {
    if existing.is_empty() {
        format!(" WHERE {cond}")
    } else {
        format!("{existing} AND {cond}")
    }
}

pub fn compute_slicer_schema_drift_warnings(
    reports: &[Report],
    datasets: &HashMap<String, DatasetSummary>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();
    for report in reports {
        for page in &report.pages {
            for slicer in &page.slicers {
                match datasets.get(&slicer.field.dataset_id) {
                    None => {
                        warnings.push(SchemaDriftWarning {
                            target_kind: BrokenReferenceKind::Slicer,
                            target_id: slicer.id.clone(),
                            dataset_id: slicer.field.dataset_id.clone(),
                            dataset_name: slicer.field.dataset_id.clone(),
                            missing_column: slicer.field.column.clone(),
                            message: format!(
                                "Slicer `{}` references missing Dataset `{}`",
                                slicer.title, slicer.field.dataset_id
                            ),
                        });
                    }
                    Some(ds) => {
                        let exists = ds
                            .columns
                            .iter()
                            .any(|c| c.name.eq_ignore_ascii_case(&slicer.field.column));
                        if !exists {
                            warnings.push(SchemaDriftWarning {
                                target_kind: BrokenReferenceKind::Slicer,
                                target_id: slicer.id.clone(),
                                dataset_id: ds.id.clone(),
                                dataset_name: ds.name.clone(),
                                missing_column: slicer.field.column.clone(),
                                message: format!(
                                    "Column `{}` used by Slicer `{}` is missing on Dataset `{}` after refresh",
                                    slicer.field.column, slicer.title, ds.name
                                ),
                            });
                        }
                    }
                }
            }
        }
    }
    warnings
}
