pub(crate) mod date_bucketing;
mod kpi;
mod matrix;
mod query;
mod scatter;
mod series;
mod slicer;
mod table;
mod top_n;
mod types;

use std::collections::{HashMap, HashSet};

use duckdb::Connection;

use crate::data_model::Relationship;
use crate::join_planner::{DatasetTableRef, FilterSpec};
use crate::measures::Measure;
use crate::{BrokenReferenceKind, CoreError, DatasetSummary, SchemaDriftWarning};

pub use date_bucketing::{date_bucket_to_iso_range, date_bucket_to_iso_range_with_calendar};
pub use slicer::{
    compute_slicer_schema_drift_warnings, execute_field_options_query,
    execute_slicer_options_query, validate_and_normalize_visual_filters, validate_slicer_input,
    FieldOptionsQuery, DEFAULT_SLICER_OPTIONS_LIMIT,
};
pub use types::{
    Aggregation, CategoricalSlicerOption, ChartSeries, ChartSortBy, CrossFilter, DateGranularity,
    DrillThroughFilter, DrillThroughFilterCondition, FieldRef, FiscalCalendar, FiscalYearNaming,
    GridLayout, MatrixRow, MatrixValueSpec, NumberFormat, Page, PageSlicer, Report, ScatterPoint,
    ScatterSeries, SlicerInput, SlicerMode, SlicerOptions, SlicerSelection, SortDirection,
    TopNDirection, ValueField, Visual, VisualConfig, VisualData, VisualFilter,
    VisualFilterCondition, VisualInput, VisualTableColumn, DEFAULT_BAR_CHART_LIMIT,
    DEFAULT_MATRIX_COL_LIMIT, DEFAULT_MATRIX_ROW_LIMIT, DEFAULT_SCATTER_LIMIT,
    DEFAULT_TABLE_PAGE_SIZE, MAX_TOP_N_COUNT,
};

use query::QueryContext;
use series::{SeriesQueryParams, SeriesRenderAs};
use table::TableRowWindow;
use types::VisualConfigView;

#[derive(Debug, Clone, Copy)]
pub(crate) enum TableQueryMode {
    Paged { offset: usize },
    ExportCap { max_rows: usize },
}

#[allow(clippy::too_many_arguments)]
pub fn execute_visual_query(
    conn: &Connection,
    visual: &Visual,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    measures: &[Measure],
    slicers: &[PageSlicer],
    filters: &[CrossFilter],
    fiscal_calendar: &FiscalCalendar,
    offset: usize,
) -> Result<VisualData, CoreError> {
    execute_visual_query_with_drill_through(
        conn,
        visual,
        datasets,
        relationships,
        measures,
        slicers,
        filters,
        &[],
        fiscal_calendar,
        offset,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn execute_visual_query_with_drill_through(
    conn: &Connection,
    visual: &Visual,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    measures: &[Measure],
    slicers: &[PageSlicer],
    filters: &[CrossFilter],
    drill_through_filters: &[DrillThroughFilter],
    fiscal_calendar: &FiscalCalendar,
    offset: usize,
) -> Result<VisualData, CoreError> {
    execute_visual_query_with_mode(
        conn,
        visual,
        datasets,
        relationships,
        measures,
        slicers,
        filters,
        drill_through_filters,
        fiscal_calendar,
        TableQueryMode::Paged { offset },
    )
}

/// Executes a Visual query with explicit `TableQueryMode` so CSV / `.xlsx` exports can stream
/// unpaginated Table rows up to `MAX_EXPORT_ROWS` while interactive previews remain paged.
#[allow(clippy::too_many_arguments)]
pub(crate) fn execute_visual_query_with_mode(
    conn: &Connection,
    visual: &Visual,
    datasets: &HashMap<String, DatasetTableRef<'_>>,
    relationships: &[Relationship],
    measures: &[Measure],
    slicers: &[PageSlicer],
    filters: &[CrossFilter],
    drill_through_filters: &[DrillThroughFilter],
    fiscal_calendar: &FiscalCalendar,
    table_mode: TableQueryMode,
) -> Result<VisualData, CoreError> {
    let mut combined_filters: Vec<FilterSpec> = Vec::with_capacity(
        slicers.len() + filters.len() + drill_through_filters.len() + visual.filters.len(),
    );
    for slicer in slicers {
        if let Some(spec) = FilterSpec::from_page_slicer(slicer) {
            combined_filters.push(spec);
        }
    }
    for dt in drill_through_filters {
        if let Some(spec) = FilterSpec::from_drill_through_filter_with_calendar(dt, fiscal_calendar)
        {
            combined_filters.push(spec);
        }
    }
    for cf in filters {
        combined_filters.push(FilterSpec::from_cross_filter_with_calendar(
            cf,
            fiscal_calendar,
        ));
    }
    let mut top_n_filters: Vec<&VisualFilter> = Vec::new();
    for vf in &visual.filters {
        if matches!(vf.condition, VisualFilterCondition::TopN { .. }) {
            if vf.is_active() {
                top_n_filters.push(vf);
            }
        } else if let Some(spec) = FilterSpec::from_visual_filter(vf) {
            combined_filters.push(spec);
        }
    }

    // Evaluate active Top-N / Bottom-N Visual Filters after Page Slicers, sibling CrossFilters,
    // and row-level Visual Filters so each rule ranks over the narrowed data and combines via AND.
    if !top_n_filters.is_empty() && visual.config.has_minimal_bindings() {
        let base_ctx = QueryContext {
            conn,
            visual_id: &visual.id,
            datasets,
            relationships,
            measures,
            filters: &combined_filters,
            fiscal_calendar,
        };
        let mut resolved_top_n: Vec<FilterSpec> = Vec::with_capacity(top_n_filters.len());
        for vf in top_n_filters {
            if let Some(spec) = top_n::resolve_top_n_filter(&base_ctx, vf)? {
                resolved_top_n.push(spec);
            }
        }
        combined_filters.extend(resolved_top_n);
    }

    let ctx = QueryContext {
        conn,
        visual_id: &visual.id,
        datasets,
        relationships,
        measures,
        filters: &combined_filters,
        fiscal_calendar,
    };

    match visual.config.as_view() {
        VisualConfigView::Table {
            columns,
            sort_by,
            sort_direction,
            page_size,
            show_totals,
        } => {
            let window = match table_mode {
                TableQueryMode::Paged { offset } => TableRowWindow::Paged { page_size, offset },
                TableQueryMode::ExportCap { max_rows } => TableRowWindow::ExportCap { max_rows },
            };
            table::execute_table_visual(&ctx, columns, sort_by, sort_direction, window, show_totals)
        }
        VisualConfigView::BarChart {
            dimension,
            value_field,
            measure_id,
            aggregation,
            sort_direction,
            limit,
        } => series::execute_bar_chart_visual(
            &ctx,
            dimension,
            value_field,
            measure_id,
            aggregation,
            sort_direction,
            limit,
        ),
        VisualConfigView::Cartesian {
            dimension,
            legend,
            values,
            sort_by,
            sort_direction,
            limit,
            is_line_default,
        } => {
            let (primary_render_as, incomplete_message) = if is_line_default {
                (
                    SeriesRenderAs::Line,
                    "Bind an X-Axis field and at least one Y-Axis Value field to render this Visual.",
                )
            } else {
                (
                    SeriesRenderAs::Bar,
                    "Bind a Category (Axis) field and at least one Value field to render this Visual.",
                )
            };
            series::execute_series_chart_visual(
                &ctx,
                SeriesQueryParams {
                    dimension,
                    legend,
                    primary_values: values,
                    secondary_values: &[],
                    primary_render_as,
                    sort_by,
                    sort_direction,
                    limit,
                    incomplete_message,
                },
            )
        }
        VisualConfigView::Combo {
            dimension,
            legend,
            column_values,
            line_values,
            sort_by,
            sort_direction,
            limit,
        } => series::execute_series_chart_visual(
            &ctx,
            SeriesQueryParams {
                dimension,
                legend,
                primary_values: column_values,
                secondary_values: line_values,
                primary_render_as: SeriesRenderAs::Bar,
                sort_by,
                sort_direction,
                limit,
                incomplete_message:
                    "Bind an X-Axis field and at least one Column or Line Value field to render this Combo Visual.",
            },
        ),
        VisualConfigView::Distribution {
            dimension,
            legend,
            value_field,
            measure_id,
            aggregation,
            sort_direction,
            limit,
            is_treemap,
        } => {
            let single = if let Some(mid) = measure_id {
                vec![ValueField::new_measure(mid)]
            } else {
                value_field
                    .filter(|f| f.is_non_empty())
                    .map(|f| vec![ValueField::new(f.clone(), aggregation)])
                    .unwrap_or_default()
            };
            let incomplete_message = if is_treemap {
                "Bind a Category field and a Value field to render this Treemap Visual."
            } else {
                "Bind both a Category (Legend) field and a Value field to render this Visual."
            };
            series::execute_series_chart_visual(
                &ctx,
                SeriesQueryParams {
                    dimension,
                    legend,
                    primary_values: &single,
                    secondary_values: &[],
                    primary_render_as: SeriesRenderAs::Bar,
                    sort_by: ChartSortBy::Value,
                    sort_direction,
                    limit,
                    incomplete_message,
                },
            )
        }
        VisualConfigView::KpiCard {
            value_field,
            measure_id,
            aggregation,
            format,
            decimals,
            prefix,
            suffix,
        } => kpi::execute_kpi_card_visual(
            &ctx,
            value_field,
            measure_id,
            aggregation,
            format,
            decimals,
            prefix,
            suffix,
        ),
        VisualConfigView::Scatter {
            detail,
            legend,
            x_field,
            y_field,
            size_field,
            limit,
        } => scatter::execute_scatter_visual(
            &ctx,
            detail,
            legend,
            x_field,
            y_field,
            size_field,
            limit,
        ),
        VisualConfigView::Matrix {
            rows,
            columns,
            values,
            sort_direction,
            row_limit,
            column_limit,
            show_row_totals,
            show_column_totals,
        } => matrix::execute_matrix_visual(
            &ctx,
            rows,
            columns,
            values,
            sort_direction,
            row_limit,
            column_limit,
            show_row_totals,
            show_column_totals,
        ),
    }
}

pub fn compute_visual_schema_drift_warnings(
    reports: &[Report],
    datasets: &HashMap<String, DatasetSummary>,
    measures: &[Measure],
    broken_measure_ids: &HashSet<String>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();
    let measure_by_id: HashMap<&str, &Measure> =
        measures.iter().map(|m| (m.id.as_str(), m)).collect();

    for report in reports {
        for page in &report.pages {
            for visual in &page.visuals {
                let mut warned_missing_datasets: HashSet<&str> = HashSet::new();
                let mut warned_filter_missing_cols: HashSet<(&str, String)> = HashSet::new();
                let mut top_n_by_fields: Vec<&FieldRef> = Vec::new();
                let mut top_n_measure_ids: Vec<&str> = Vec::new();
                for vf in &visual.filters {
                    if let VisualFilterCondition::TopN { by, .. } = &vf.condition {
                        if let Some(mid) = by.measure_id_str() {
                            if !top_n_measure_ids.contains(&mid) {
                                top_n_measure_ids.push(mid);
                            }
                        } else if by.field.is_non_empty() {
                            top_n_by_fields.push(&by.field);
                        }
                    }
                }
                let visual_fields = visual
                    .config
                    .referenced_fields()
                    .into_iter()
                    .map(|field| (field, false))
                    .chain(visual.filters.iter().map(|vf| (&vf.field, true)))
                    .chain(top_n_by_fields.into_iter().map(|field| (field, true)));

                for (field, is_visual_filter) in visual_fields {
                    match datasets.get(&field.dataset_id) {
                        None => {
                            if warned_missing_datasets.insert(field.dataset_id.as_str()) {
                                let message = if is_visual_filter {
                                    format!(
                                        "Visual Filter on Visual `{}` references missing Dataset `{}`",
                                        visual.title, field.dataset_id
                                    )
                                } else {
                                    format!(
                                        "Visual `{}` references missing Dataset `{}`",
                                        visual.title, field.dataset_id
                                    )
                                };
                                warnings.push(SchemaDriftWarning {
                                    target_kind: BrokenReferenceKind::Visual,
                                    target_id: visual.id.clone(),
                                    dataset_id: field.dataset_id.clone(),
                                    dataset_name: field.dataset_id.clone(),
                                    missing_column: String::new(),
                                    message,
                                });
                            }
                        }
                        Some(ds) => {
                            let exists = ds
                                .columns
                                .iter()
                                .any(|c| c.name.eq_ignore_ascii_case(&field.column));
                            if !exists {
                                if is_visual_filter
                                    && !warned_filter_missing_cols
                                        .insert((ds.id.as_str(), field.column.to_ascii_lowercase()))
                                {
                                    continue;
                                }
                                let message = if is_visual_filter {
                                    format!(
                                        "Column `{}` used by Visual Filter on Visual `{}` is missing on Dataset `{}` after refresh",
                                        field.column, visual.title, ds.name
                                    )
                                } else {
                                    format!(
                                        "Column `{}` used by Visual `{}` is missing on Dataset `{}` after refresh",
                                        field.column, visual.title, ds.name
                                    )
                                };
                                warnings.push(SchemaDriftWarning {
                                    target_kind: BrokenReferenceKind::Visual,
                                    target_id: visual.id.clone(),
                                    dataset_id: ds.id.clone(),
                                    dataset_name: ds.name.clone(),
                                    missing_column: field.column.clone(),
                                    message,
                                });
                            }
                        }
                    }
                }

                let measure_refs = visual
                    .config
                    .referenced_measure_ids()
                    .into_iter()
                    .map(|mid| (mid, false))
                    .chain(top_n_measure_ids.into_iter().map(|mid| (mid, true)));

                for (measure_id, is_visual_filter) in measure_refs {
                    match measure_by_id.get(measure_id) {
                        None => {
                            let message = if is_visual_filter {
                                format!(
                                    "Visual Filter on Visual `{}` references missing Measure `{measure_id}`",
                                    visual.title
                                )
                            } else {
                                format!(
                                    "Visual `{}` references missing Measure `{measure_id}`",
                                    visual.title
                                )
                            };
                            warnings.push(SchemaDriftWarning {
                                target_kind: BrokenReferenceKind::Visual,
                                target_id: visual.id.clone(),
                                dataset_id: String::new(),
                                dataset_name: String::new(),
                                missing_column: String::new(),
                                message,
                            });
                        }
                        Some(measure) if broken_measure_ids.contains(measure.id.as_str()) => {
                            let ds_name = datasets
                                .get(&measure.dataset_id)
                                .map(|d| d.name.clone())
                                .unwrap_or_else(|| measure.dataset_id.clone());
                            let message = if is_visual_filter {
                                format!(
                                    "Visual Filter on Visual `{}` references broken Measure `{}`",
                                    visual.title, measure.name
                                )
                            } else {
                                format!(
                                    "Visual `{}` references broken Measure `{}`",
                                    visual.title, measure.name
                                )
                            };
                            warnings.push(SchemaDriftWarning {
                                target_kind: BrokenReferenceKind::Visual,
                                target_id: visual.id.clone(),
                                dataset_id: measure.dataset_id.clone(),
                                dataset_name: ds_name,
                                missing_column: String::new(),
                                message,
                            });
                        }
                        Some(_) => {}
                    }
                }
            }
        }
    }

    warnings
}

pub fn compute_page_drill_through_schema_drift_warnings(
    reports: &[Report],
    datasets: &HashMap<String, DatasetSummary>,
) -> Vec<SchemaDriftWarning> {
    let mut warnings = Vec::new();
    for report in reports {
        for page in &report.pages {
            for field in &page.drill_through_fields {
                match datasets.get(&field.dataset_id) {
                    None => {
                        warnings.push(SchemaDriftWarning {
                            target_kind: BrokenReferenceKind::Page,
                            target_id: page.id.clone(),
                            dataset_id: field.dataset_id.clone(),
                            dataset_name: field.dataset_id.clone(),
                            missing_column: field.column.clone(),
                            message: format!(
                                "Drill-Through field on Page `{}` references missing Dataset `{}`",
                                page.name, field.dataset_id
                            ),
                        });
                    }
                    Some(ds) => {
                        let exists = ds
                            .columns
                            .iter()
                            .any(|c| c.name.eq_ignore_ascii_case(&field.column));
                        if !exists {
                            warnings.push(SchemaDriftWarning {
                                target_kind: BrokenReferenceKind::Page,
                                target_id: page.id.clone(),
                                dataset_id: ds.id.clone(),
                                dataset_name: ds.name.clone(),
                                missing_column: field.column.clone(),
                                message: format!(
                                    "Column `{}` used by Drill-Through on Page `{}` is missing on Dataset `{}` after refresh",
                                    field.column, page.name, ds.name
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
