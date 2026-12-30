import {
  DEFAULT_FISCAL_CALENDAR,
  type FiscalCalendar,
  type PageSlicer,
  type SlicerMode,
  type SlicerSelection,
} from "./ipc";
import {
  computeFiscalDatePreset,
  FISCAL_DATE_PRESETS,
  formatFiscalCalendarBadge,
  formatFiscalYearPreview,
  formatLocalIsoDate,
  type FiscalDatePreset,
} from "./fiscalCalendar";
import { isNumericDuckDbType } from "./visualFields";

export {
  FISCAL_DATE_PRESETS,
  formatFiscalCalendarBadge,
  formatFiscalYearPreview,
  formatLocalIsoDate,
};

export type RelativeDatePreset =
  | "last30Days"
  | "last90Days"
  | "thisQuarter"
  | "ytd"
  | FiscalDatePreset;

export const RELATIVE_DATE_PRESETS: Array<{
  id: RelativeDatePreset;
  label: string;
}> = [
  { id: "last30Days", label: "Last 30 Days" },
  { id: "last90Days", label: "Last 90 Days" },
  { id: "thisQuarter", label: "This Quarter" },
  { id: "ytd", label: "YTD" },
];

export function isDateDuckDbType(duckdbType: string): boolean {
  const upper = duckdbType.trim().toUpperCase();
  return upper === "DATE" || upper.startsWith("TIMESTAMP");
}

export function defaultSlicerModeForType(duckdbType: string): SlicerMode {
  if (isDateDuckDbType(duckdbType)) return "dateRange";
  if (isNumericDuckDbType(duckdbType)) return "numericRange";
  return "categorical";
}

export function slicerModeLabel(mode: SlicerMode): string {
  switch (mode) {
    case "categorical":
      return "Category";
    case "numericRange":
      return "Range";
    case "dateRange":
      return "Date";
  }
}

export function isSlicerSelectionActive(
  selection: SlicerSelection | null | undefined,
): boolean {
  if (!selection) return false;
  switch (selection.kind) {
    case "categorical":
      return selection.values.length > 0 || selection.includeNull;
    case "numericRange":
      return (
        (selection.min !== null &&
          selection.min !== undefined &&
          Number.isFinite(selection.min)) ||
        (selection.max !== null &&
          selection.max !== undefined &&
          Number.isFinite(selection.max))
      );
    case "dateRange":
      return Boolean(selection.start?.trim() || selection.end?.trim());
  }
}

export function getCategoricalSelectedCount(
  selection: SlicerSelection | null | undefined,
): number {
  if (!selection || selection.kind !== "categorical") return 0;
  return selection.values.length + (selection.includeNull ? 1 : 0);
}

function formatCompactBound(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatSlicerSelectionSummary(
  selection: SlicerSelection | null | undefined,
  options?: { maxCategoricalItems?: number },
): string {
  if (!selection || !isSlicerSelectionActive(selection)) {
    return "All";
  }
  switch (selection.kind) {
    case "categorical": {
      const items = [
        ...selection.values,
        ...(selection.includeNull ? ["(Blank)"] : []),
      ];
      if (items.length === 0) return "All";
      if (items.length === 1) return items[0];
      const maxItems = options?.maxCategoricalItems;
      if (maxItems && maxItems > 1) {
        if (items.length <= maxItems) return items.join(", ");
        return `${items.slice(0, maxItems - 1).join(", ")} +${items.length - (maxItems - 1)} more`;
      }
      return `${items.length} selected`;
    }
    case "numericRange": {
      const hasMin =
        selection.min !== null &&
        selection.min !== undefined &&
        Number.isFinite(selection.min);
      const hasMax =
        selection.max !== null &&
        selection.max !== undefined &&
        Number.isFinite(selection.max);
      if (hasMin && hasMax) {
        return `${formatCompactBound(selection.min!)} – ${formatCompactBound(selection.max!)}`;
      }
      if (hasMin) return `≥ ${formatCompactBound(selection.min!)}`;
      if (hasMax) return `≤ ${formatCompactBound(selection.max!)}`;
      return "All";
    }
    case "dateRange": {
      const s = selection.start?.trim() || null;
      const e = selection.end?.trim() || null;
      if (s && e) return `${s} – ${e}`;
      if (s) return `From ${s}`;
      if (e) return `Through ${e}`;
      return "All";
    }
  }
}

export function formatSlicerSummary(slicer: PageSlicer): string {
  return formatSlicerSelectionSummary(slicer.selection);
}

export function computeRelativeDatePreset(
  preset: RelativeDatePreset,
  today: Date = new Date(),
  fiscalCalendar: FiscalCalendar = DEFAULT_FISCAL_CALENDAR,
): { start: string; end: string } {
  const endDate = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
  );
  const end = formatLocalIsoDate(endDate);

  switch (preset) {
    case "last30Days": {
      const startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 30);
      return { start: formatLocalIsoDate(startDate), end };
    }
    case "last90Days": {
      const startDate = new Date(endDate);
      startDate.setDate(startDate.getDate() - 90);
      return { start: formatLocalIsoDate(startDate), end };
    }
    case "thisQuarter": {
      const quarterStartMonth = Math.floor(endDate.getMonth() / 3) * 3;
      const startDate = new Date(endDate.getFullYear(), quarterStartMonth, 1);
      return { start: formatLocalIsoDate(startDate), end };
    }
    case "ytd": {
      const startDate = new Date(endDate.getFullYear(), 0, 1);
      return { start: formatLocalIsoDate(startDate), end };
    }
    case "thisFiscalQuarter":
    case "lastFiscalQuarter":
    case "thisFiscalYear":
    case "lastFiscalYear":
      return computeFiscalDatePreset(preset, endDate, fiscalCalendar);
  }
}
