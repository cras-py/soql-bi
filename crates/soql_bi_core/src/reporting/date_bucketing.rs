use crate::duckdb_loader::DuckDbType;

use super::types::{DateGranularity, FiscalCalendar, FiscalYearNaming};

/// Builds an ICU-free DuckDB SQL expression bucketing a `DATE` or `TIMESTAMPTZ` column into
/// chronologically sortable calendar (`2026`, `2026-Q1`, `2026-03`, `2026-W12`, `2026-03-15`) or
/// fiscal (`FY2027`, `FY2027-Q1`) labels while preserving `NULL` for null input dates.
/// Returns `None` when `col_type` is not a date/timestamp type.
pub(crate) fn sql_date_bucket_raw_expr(
    qualified: &str,
    col_type: &DuckDbType,
    granularity: DateGranularity,
    fiscal_calendar: &FiscalCalendar,
) -> Option<String> {
    let date_expr = match col_type {
        DuckDbType::Date => qualified.to_string(),
        // Embedded DuckDB ships without the ICU extension, so `CAST(TIMESTAMPTZ AS DATE)` and
        // `strftime(TIMESTAMPTZ, ...)` fail; extract the UTC ISO YYYY-MM-DD prefix first.
        DuckDbType::TimestampTz => {
            format!("TRY_CAST(SUBSTR(CAST({qualified} AS VARCHAR), 1, 10) AS DATE)")
        }
        _ => return None,
    };

    let start_month = fiscal_calendar.start_month.clamp(1, 12);
    let fiscal_year_sql = || -> String {
        if start_month == 1 {
            format!("year({date_expr})")
        } else {
            match fiscal_calendar.year_naming {
                FiscalYearNaming::EndingYear => format!(
                    "(year({date_expr}) + CASE WHEN month({date_expr}) >= {start_month} THEN 1 ELSE 0 END)"
                ),
                FiscalYearNaming::StartingYear => format!(
                    "(year({date_expr}) - CASE WHEN month({date_expr}) < {start_month} THEN 1 ELSE 0 END)"
                ),
            }
        }
    };

    let bucket_expr = match granularity {
        DateGranularity::Year => format!("strftime({date_expr}, '%Y')"),
        DateGranularity::Quarter => {
            format!("strftime({date_expr}, '%Y') || '-Q' || CAST(quarter({date_expr}) AS VARCHAR)")
        }
        DateGranularity::Month => format!("strftime({date_expr}, '%Y-%m')"),
        DateGranularity::Week => format!(
            "CAST(isoyear({date_expr}) AS VARCHAR) || '-W' || LPAD(CAST(week({date_expr}) AS VARCHAR), 2, '0')"
        ),
        DateGranularity::Day => format!("strftime({date_expr}, '%Y-%m-%d')"),
        DateGranularity::FiscalYear => {
            let fy = fiscal_year_sql();
            format!("'FY' || LPAD(CAST({fy} AS VARCHAR), 4, '0')")
        }
        DateGranularity::FiscalQuarter => {
            let fy = fiscal_year_sql();
            let fq = format!("(((month({date_expr}) - {start_month} + 12) % 12) // 3 + 1)");
            format!("'FY' || LPAD(CAST({fy} AS VARCHAR), 4, '0') || '-Q' || CAST({fq} AS VARCHAR)")
        }
    };

    Some(bucket_expr)
}

/// Builds an ICU-free DuckDB SQL expression bucketing a `DATE` or `TIMESTAMPTZ` column into
/// chronologically sortable calendar or fiscal labels with `NULL` coalesced to `'(Blank)'`.
pub(crate) fn sql_date_bucket_expr(
    qualified: &str,
    col_type: &DuckDbType,
    granularity: DateGranularity,
    fiscal_calendar: &FiscalCalendar,
) -> Option<String> {
    sql_date_bucket_raw_expr(qualified, col_type, granularity, fiscal_calendar)
        .map(|raw| format!("COALESCE({raw}, '(Blank)')"))
}

pub(crate) fn is_iso_date_only(raw: &str) -> bool {
    let b = raw.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

fn parse_ascii_u32(s: &str) -> Option<u32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn parse_ascii_i32(s: &str) -> Option<i32> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn days_in_month(year: i32, month: u32) -> Option<u32> {
    let is_leap =
        (year.rem_euclid(4) == 0 && year.rem_euclid(100) != 0) || year.rem_euclid(400) == 0;
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => Some(31),
        4 | 6 | 9 | 11 => Some(30),
        2 => Some(if is_leap { 29 } else { 28 }),
        _ => None,
    }
}

fn parse_iso_date(iso_date: &str) -> Option<(i32, u32, u32)> {
    if !is_iso_date_only(iso_date) {
        return None;
    }
    let year = parse_ascii_i32(&iso_date[0..4])?;
    let month = parse_ascii_u32(&iso_date[5..7])?;
    let day = parse_ascii_u32(&iso_date[8..10])?;
    let max_day = days_in_month(year, month)?;
    if !(1..=9999).contains(&year) || day < 1 || day > max_day {
        return None;
    }
    Some((year, month, day))
}

/// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let y = i64::from(year) - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = u64::from(month);
    let d = u64::from(day);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Inverse of `days_from_civil`: returns `(year, month, day)`.
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + i64::from(m <= 2)) as i32;
    (year, m as u32, d as u32)
}

/// Returns the next ISO calendar date (`YYYY-MM-DD`) after `iso_date`.
pub(crate) fn next_iso_day(iso_date: &str) -> Option<String> {
    let (mut year, mut month, mut day) = parse_iso_date(iso_date)?;
    let max_day = days_in_month(year, month)?;
    if day < max_day {
        day += 1;
    } else {
        day = 1;
        if month < 12 {
            month += 1;
        } else {
            month = 1;
            year += 1;
        }
    }
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

fn add_months(year: i32, month: u32, delta_months: u32) -> (i32, u32) {
    let zero_based = (month - 1) + delta_months;
    (year + (zero_based / 12) as i32, (zero_based % 12) + 1)
}

fn fiscal_year_start_calendar_year(fiscal_year: i32, calendar: &FiscalCalendar) -> Option<i32> {
    let start_month = calendar.start_month;
    if !(1..=12).contains(&start_month) {
        return None;
    }
    let start_year = if start_month == 1 {
        fiscal_year
    } else {
        match calendar.year_naming {
            FiscalYearNaming::EndingYear => fiscal_year - 1,
            FiscalYearNaming::StartingYear => fiscal_year,
        }
    };
    if !(1..=9999).contains(&start_year) {
        return None;
    }
    Some(start_year)
}

fn fiscal_month_span_to_iso_range(
    fiscal_year: i32,
    fiscal_calendar: &FiscalCalendar,
    start_offset_months: u32,
    span_months: u32,
) -> Option<(String, String)> {
    if !(1..=9999).contains(&fiscal_year) || span_months == 0 {
        return None;
    }
    let start_year = fiscal_year_start_calendar_year(fiscal_year, fiscal_calendar)?;
    let start_month = u32::from(fiscal_calendar.start_month);
    let (sy, sm) = add_months(start_year, start_month, start_offset_months);
    let (ey, em) = add_months(
        start_year,
        start_month,
        start_offset_months + span_months - 1,
    );
    if !(1..=9999).contains(&sy) || !(1..=9999).contains(&ey) {
        return None;
    }
    let end_day = days_in_month(ey, em)?;
    Some((
        format!("{sy:04}-{sm:02}-01"),
        format!("{ey:04}-{em:02}-{end_day:02}"),
    ))
}

/// Converts a calendar or fiscal date-hierarchy bucket label using the default January calendar.
pub fn date_bucket_to_iso_range(
    granularity: DateGranularity,
    raw_bucket: &str,
) -> Option<(String, String)> {
    date_bucket_to_iso_range_with_calendar(granularity, raw_bucket, &FiscalCalendar::default())
}

/// Converts a calendar (`2026`, `2026-Q1`, `2026-03`, `2026-W12`, `2026-03-15`) or fiscal
/// (`FY2027`, `FY2027-Q1`) date-hierarchy bucket label into an inclusive `(start_iso_date, end_iso_date)`
/// calendar range according to `fiscal_calendar`.
pub fn date_bucket_to_iso_range_with_calendar(
    granularity: DateGranularity,
    raw_bucket: &str,
    fiscal_calendar: &FiscalCalendar,
) -> Option<(String, String)> {
    let bucket = raw_bucket.trim();
    match granularity {
        DateGranularity::Year => {
            if bucket.len() != 4 {
                return None;
            }
            let year = parse_ascii_i32(bucket)?;
            if !(1..=9999).contains(&year) {
                return None;
            }
            Some((format!("{year:04}-01-01"), format!("{year:04}-12-31")))
        }
        DateGranularity::Quarter => {
            let b = bucket.as_bytes();
            if b.len() != 7 || b[4] != b'-' || b[5] != b'Q' {
                return None;
            }
            let year = parse_ascii_i32(&bucket[0..4])?;
            let quarter = parse_ascii_u32(&bucket[6..7])?;
            if !(1..=9999).contains(&year) {
                return None;
            }
            let (start_month, end_month) = match quarter {
                1 => (1, 3),
                2 => (4, 6),
                3 => (7, 9),
                4 => (10, 12),
                _ => return None,
            };
            let end_day = days_in_month(year, end_month)?;
            Some((
                format!("{year:04}-{start_month:02}-01"),
                format!("{year:04}-{end_month:02}-{end_day:02}"),
            ))
        }
        DateGranularity::Month => {
            let b = bucket.as_bytes();
            if b.len() != 7 || b[4] != b'-' {
                return None;
            }
            let year = parse_ascii_i32(&bucket[0..4])?;
            let month = parse_ascii_u32(&bucket[5..7])?;
            if !(1..=9999).contains(&year) {
                return None;
            }
            let end_day = days_in_month(year, month)?;
            Some((
                format!("{year:04}-{month:02}-01"),
                format!("{year:04}-{month:02}-{end_day:02}"),
            ))
        }
        DateGranularity::Week => {
            let b = bucket.as_bytes();
            if b.len() != 8 || b[4] != b'-' || b[5] != b'W' {
                return None;
            }
            let iso_year = parse_ascii_i32(&bucket[0..4])?;
            let iso_week = i64::from(parse_ascii_u32(&bucket[6..8])?);
            if !(1..=9999).contains(&iso_year) || !(1..=53).contains(&iso_week) {
                return None;
            }
            // ISO week 1 always contains Jan 4; 1970-01-01 (day 0) was Thursday (wd=3 for Mon=0).
            let jan4_days = days_from_civil(iso_year, 1, 4);
            let jan4_wd = (jan4_days + 3).rem_euclid(7);
            let week1_monday = jan4_days - jan4_wd;
            let monday = week1_monday + (iso_week - 1) * 7;
            // Validate week 53 actually belongs to `iso_year` (Thursday determines the ISO year).
            let (thurs_year, _, _) = civil_from_days(monday + 3);
            if thurs_year != iso_year {
                return None;
            }
            let (sy, sm, sd) = civil_from_days(monday);
            let (ey, em, ed) = civil_from_days(monday + 6);
            Some((
                format!("{sy:04}-{sm:02}-{sd:02}"),
                format!("{ey:04}-{em:02}-{ed:02}"),
            ))
        }
        DateGranularity::Day => {
            let (year, month, day) = parse_iso_date(bucket)?;
            let iso = format!("{year:04}-{month:02}-{day:02}");
            Some((iso.clone(), iso))
        }
        DateGranularity::FiscalYear => {
            let b = bucket.as_bytes();
            if b.len() != 6 || b[0] != b'F' || b[1] != b'Y' {
                return None;
            }
            let fiscal_year = parse_ascii_i32(&bucket[2..6])?;
            fiscal_month_span_to_iso_range(fiscal_year, fiscal_calendar, 0, 12)
        }
        DateGranularity::FiscalQuarter => {
            let b = bucket.as_bytes();
            if b.len() != 9 || b[0] != b'F' || b[1] != b'Y' || b[6] != b'-' || b[7] != b'Q' {
                return None;
            }
            let fiscal_year = parse_ascii_i32(&bucket[2..6])?;
            let quarter = parse_ascii_u32(&bucket[8..9])?;
            if !(1..=4).contains(&quarter) {
                return None;
            }
            fiscal_month_span_to_iso_range(fiscal_year, fiscal_calendar, (quarter - 1) * 3, 3)
        }
    }
}
