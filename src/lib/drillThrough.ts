import type {
  CrossFilter,
  DatasetSummary,
  DrillThroughFilter,
  FieldRef,
  Page,
  PageSlicer,
  Report,
} from "./ipc";
import {
  formatSlicerSelectionSummary,
  isSlicerSelectionActive,
} from "./slicerPresets";
import {
  fieldRefMatches,
  resolvedDateGranularityLabel,
  resolveFieldMeta,
} from "./visualFields";

export interface DatumContext {
  sourceVisualId: string;
  field: FieldRef;
  value: string | null;
}

export interface DrillThroughFilterEntry {
  id: string;
  filter: DrillThroughFilter;
  label: string;
  isPrimary: boolean;
}

export interface DrillThroughStackEntry {
  sourceReportId: string;
  sourcePageId: string;
  sourcePageName: string;
  targetPageId: string;
  targetPageName: string;
  filters: DrillThroughFilterEntry[];
}

export interface BuildDrillThroughFiltersInput {
  datum: DatumContext;
  targetPage: Page;
  sourcePageSlicers: PageSlicer[];
  sourceCrossFilters: CrossFilter[];
  sourceDrillThroughFilters: DrillThroughFilter[];
  datasets: DatasetSummary[];
}

/**
 * Returns all target Pages within `report` (excluding `currentPageId`) whose
 * `drillThroughFields` match `datumField` on `(datasetId, column)` (case-insensitive,
 * matching across any calendar or fiscal `dateGranularity`).
 */
export function findEligibleDrillThroughTargets(
  report: Report | null | undefined,
  currentPageId: string,
  datumField: FieldRef | null | undefined,
): Page[] {
  if (!report || !datumField || !datumField.datasetId || !datumField.column) {
    return [];
  }
  return report.pages.filter((page) => {
    if (page.id === currentPageId) return false;
    const fields = page.drillThroughFields ?? [];
    return fields.some((targetField) => fieldRefMatches(targetField, datumField));
  });
}

export function formatDrillThroughFilterLabel(
  filter: DrillThroughFilter,
  datasets: DatasetSummary[],
): string {
  const meta = resolveFieldMeta(datasets, filter.field);
  const granLabel = resolvedDateGranularityLabel(meta, filter.field);
  const fieldDisplay = granLabel
    ? `${meta.columnName} (${granLabel})`
    : meta.columnName;
  const prefix = `${meta.datasetName}.${fieldDisplay}`;

  if (filter.condition.kind === "datum") {
    return `${prefix} = ${filter.condition.value ?? "(Blank)"}`;
  }
  return `${prefix}: ${formatSlicerSelectionSummary(filter.condition.selection, { maxCategoricalItems: 3 })}`;
}

function drillThroughFilterKey(filter: DrillThroughFilter): string {
  const fieldKey = `${filter.field.datasetId}|${filter.field.column.toLowerCase()}|${filter.field.dateGranularity ?? ""}`;
  if (filter.condition.kind === "datum") {
    return filter.condition.value === null
      ? `datum-null|${fieldKey}`
      : `datum-val|${fieldKey}|${filter.condition.value}`;
  }
  return `slicer|${fieldKey}|${JSON.stringify(filter.condition.selection)}`;
}

/**
 * Builds the deduplicated list of Drill-Through filter entries carried into `targetPage`.
 * Always includes the clicked `datum` as the primary filter; carries source Page Slicers,
 * cross-filters, and prior drill-through filters when `targetPage.drillThroughKeepFilters`
 * is `true` (the default).
 */
export function buildDrillThroughFilters(
  input: BuildDrillThroughFiltersInput,
): DrillThroughFilterEntry[] {
  const entries: DrillThroughFilterEntry[] = [];
  const seenKeys = new Set<string>();

  const pushFilter = (
    filter: DrillThroughFilter,
    isPrimary: boolean,
    suffix: string,
  ) => {
    const key = drillThroughFilterKey(filter);
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    entries.push({
      id: `dt-${entries.length}-${suffix}`,
      filter,
      label: formatDrillThroughFilterLabel(filter, input.datasets),
      isPrimary,
    });
  };

  // Primary datum filter always carries through.
  pushFilter(
    {
      field: input.datum.field,
      condition: { kind: "datum", value: input.datum.value },
    },
    true,
    "primary",
  );

  const keepAllFilters = input.targetPage.drillThroughKeepFilters ?? true;
  if (!keepAllFilters) {
    return entries;
  }

  for (let idx = 0; idx < input.sourceDrillThroughFilters.length; idx++) {
    pushFilter(input.sourceDrillThroughFilters[idx], false, `carried-${idx}`);
  }

  for (const slicer of input.sourcePageSlicers) {
    if (!slicer.selection || !isSlicerSelectionActive(slicer.selection)) {
      continue;
    }
    pushFilter(
      {
        field: slicer.field,
        condition: { kind: "slicer", selection: slicer.selection },
      },
      false,
      `slicer-${slicer.id}`,
    );
  }

  for (const cf of input.sourceCrossFilters) {
    // A Visual never filters itself: skip any cross-filter originating from the same
    // Visual so right-clicking a different datum on that Visual never emits a
    // contradictory AND filter alongside the drilled datum.
    if (cf.sourceVisualId === input.datum.sourceVisualId) {
      continue;
    }
    pushFilter(
      {
        field: cf.field,
        condition: { kind: "datum", value: cf.value },
      },
      false,
      `cf-${cf.sourceVisualId}`,
    );
  }

  return entries;
}

export function pushDrillThroughStack(
  stack: DrillThroughStackEntry[],
  entry: DrillThroughStackEntry,
): DrillThroughStackEntry[] {
  return [...stack, entry];
}

export function popDrillThroughStack(stack: DrillThroughStackEntry[]): {
  nextStack: DrillThroughStackEntry[];
  returnPageId: string | null;
} {
  if (stack.length === 0) {
    return { nextStack: stack, returnPageId: null };
  }
  const top = stack[stack.length - 1];
  return {
    nextStack: stack.slice(0, -1),
    returnPageId: top.sourcePageId,
  };
}

export function removeDrillThroughFilter(
  stack: DrillThroughStackEntry[],
  filterEntryId: string,
): DrillThroughStackEntry[] {
  if (stack.length === 0) return stack;
  const top = stack[stack.length - 1];
  const nextFilters = top.filters.filter((f) => f.id !== filterEntryId);
  if (nextFilters.length === top.filters.length) return stack;
  return [...stack.slice(0, -1), { ...top, filters: nextFilters }];
}

/**
 * Reconciles the session-only drill-through stack against the current `Report` and `activePageId`:
 * clears the stack if the user switched Reports, manually switched Pages, or deleted a referenced
 * Page, and refreshes Page names if a Page was renamed.
 */
export function reconcileDrillThroughStack(
  stack: DrillThroughStackEntry[],
  activeReport: Report | null,
  activePageId: string,
): DrillThroughStackEntry[] {
  if (stack.length === 0 || !activeReport) return [];
  const top = stack[stack.length - 1];
  if (
    top.sourceReportId !== activeReport.id ||
    top.targetPageId !== activePageId
  ) {
    return [];
  }
  const pagesById = new Map(activeReport.pages.map((p) => [p.id, p]));
  const updated: DrillThroughStackEntry[] = [];
  for (const entry of stack) {
    if (entry.sourceReportId !== activeReport.id) return [];
    const src = pagesById.get(entry.sourcePageId);
    const dst = pagesById.get(entry.targetPageId);
    if (!src || !dst) return [];
    updated.push({
      ...entry,
      sourcePageName: src.name,
      targetPageName: dst.name,
    });
  }
  return updated;
}
