import { describe, expect, it } from "vitest";
import type { FiscalCalendar, PageSlicer } from "./ipc";
import {
  computeRelativeDatePreset,
  defaultSlicerModeForType,
  formatFiscalCalendarBadge,
  formatFiscalYearPreview,
  formatSlicerSummary,
  getCategoricalSelectedCount,
  isSlicerSelectionActive,
} from "./slicerPresets";

describe("slicerPresets", () => {
  it("auto-detects SlicerMode from DuckDB column types", () => {
    expect(defaultSlicerModeForType("VARCHAR")).toBe("categorical");
    expect(defaultSlicerModeForType("BOOLEAN")).toBe("categorical");
    expect(defaultSlicerModeForType("DECIMAL(18,2)")).toBe("numericRange");
    expect(defaultSlicerModeForType("BIGINT")).toBe("numericRange");
    expect(defaultSlicerModeForType("DOUBLE")).toBe("numericRange");
    expect(defaultSlicerModeForType("DATE")).toBe("dateRange");
    expect(defaultSlicerModeForType("TIMESTAMPTZ")).toBe("dateRange");
    expect(defaultSlicerModeForType("TIMESTAMP WITH TIME ZONE")).toBe(
      "dateRange",
    );
  });

  it("computes relative date presets accurately using local calendar dates", () => {
    const refDate = new Date(2025, 4, 15); // May 15, 2025 (Q2)
    expect(computeRelativeDatePreset("last30Days", refDate)).toEqual({
      start: "2025-04-15",
      end: "2025-05-15",
    });
    expect(computeRelativeDatePreset("last90Days", refDate)).toEqual({
      start: "2025-02-14",
      end: "2025-05-15",
    });
    expect(computeRelativeDatePreset("thisQuarter", refDate)).toEqual({
      start: "2025-04-01",
      end: "2025-05-15",
    });
    expect(computeRelativeDatePreset("ytd", refDate)).toEqual({
      start: "2025-01-01",
      end: "2025-05-15",
    });
  });

  it("computes fiscal quarter and fiscal year presets across custom start months and leap years", () => {
    const febEnd: FiscalCalendar = { startMonth: 2, yearNaming: "endingYear" };
    const mar15 = new Date(2026, 2, 15); // Mar 15, 2026 -> FY2027 Q1 (Feb–Apr 2026)
    expect(computeRelativeDatePreset("thisFiscalQuarter", mar15, febEnd)).toEqual(
      {
        start: "2026-02-01",
        end: "2026-04-30",
      },
    );
    expect(computeRelativeDatePreset("lastFiscalQuarter", mar15, febEnd)).toEqual(
      {
        start: "2025-11-01",
        end: "2026-01-31",
      },
    );
    expect(computeRelativeDatePreset("thisFiscalYear", mar15, febEnd)).toEqual({
      start: "2026-02-01",
      end: "2027-01-31",
    });
    expect(computeRelativeDatePreset("lastFiscalYear", mar15, febEnd)).toEqual({
      start: "2025-02-01",
      end: "2026-01-31",
    });

    // Leap-year Feb 29 end boundary (March start: Mar 2023 – Feb 2024)
    const marStart: FiscalCalendar = { startMonth: 3, yearNaming: "endingYear" };
    const feb15Leap = new Date(2024, 1, 15);
    expect(
      computeRelativeDatePreset("thisFiscalQuarter", feb15Leap, marStart),
    ).toEqual({
      start: "2023-12-01",
      end: "2024-02-29",
    });
    expect(
      computeRelativeDatePreset("thisFiscalYear", feb15Leap, marStart),
    ).toEqual({
      start: "2023-03-01",
      end: "2024-02-29",
    });
    expect(
      computeRelativeDatePreset("lastFiscalYear", feb15Leap, marStart),
    ).toEqual({
      start: "2022-03-01",
      end: "2023-02-28",
    });
  });

  it("formats Fiscal Calendar badge and live preview for EndingYear and StartingYear", () => {
    expect(
      formatFiscalCalendarBadge({ startMonth: 1, yearNaming: "endingYear" }),
    ).toBe("FY: Jan (Cal)");
    expect(
      formatFiscalCalendarBadge({ startMonth: 2, yearNaming: "endingYear" }),
    ).toBe("FY: Feb (End)");
    expect(
      formatFiscalCalendarBadge({ startMonth: 2, yearNaming: "startingYear" }),
    ).toBe("FY: Feb (Start)");

    expect(
      formatFiscalYearPreview({ startMonth: 2, yearNaming: "endingYear" }, 2026),
    ).toEqual({
      label: "Feb 2026 – Jan 2027 → FY2027",
      quarters: "Q1: Feb–Apr · Q2: May–Jul · Q3: Aug–Oct · Q4: Nov–Jan",
    });
    expect(
      formatFiscalYearPreview(
        { startMonth: 2, yearNaming: "startingYear" },
        2026,
      ),
    ).toEqual({
      label: "Feb 2026 – Jan 2027 → FY2026",
      quarters: "Q1: Feb–Apr · Q2: May–Jul · Q3: Aug–Oct · Q4: Nov–Jan",
    });
    expect(
      formatFiscalYearPreview({ startMonth: 1, yearNaming: "endingYear" }, 2026),
    ).toEqual({
      label: "Jan 2026 – Dec 2026 → FY2026",
      quarters: "Q1: Jan–Mar · Q2: Apr–Jun · Q3: Jul–Sep · Q4: Oct–Dec",
    });
  });

  it("formats active Slicer summaries and counts across all 3 modes", () => {
    const base: PageSlicer = {
      id: "s-1",
      title: "Industry",
      field: { datasetId: "ds-1", column: "Industry" },
      mode: "categorical",
      selection: null,
    };
    expect(isSlicerSelectionActive(base.selection)).toBe(false);
    expect(formatSlicerSummary(base)).toBe("All");

    const singleCat: PageSlicer = {
      ...base,
      selection: {
        kind: "categorical",
        values: ["Technology"],
        includeNull: false,
      },
    };
    expect(isSlicerSelectionActive(singleCat.selection)).toBe(true);
    expect(getCategoricalSelectedCount(singleCat.selection)).toBe(1);
    expect(formatSlicerSummary(singleCat)).toBe("Technology");

    const multiCat: PageSlicer = {
      ...base,
      selection: {
        kind: "categorical",
        values: ["Technology", "Finance"],
        includeNull: true,
      },
    };
    expect(getCategoricalSelectedCount(multiCat.selection)).toBe(3);
    expect(formatSlicerSummary(multiCat)).toBe("3 selected");

    const numRange: PageSlicer = {
      ...base,
      mode: "numericRange",
      selection: { kind: "numericRange", min: 100, max: 500 },
    };
    expect(formatSlicerSummary(numRange)).toBe("100 – 500");

    const minOnly: PageSlicer = {
      ...base,
      mode: "numericRange",
      selection: { kind: "numericRange", min: 250, max: null },
    };
    expect(formatSlicerSummary(minOnly)).toBe("≥ 250");

    const dateRange: PageSlicer = {
      ...base,
      mode: "dateRange",
      selection: {
        kind: "dateRange",
        start: "2025-01-01",
        end: "2025-03-31",
      },
    };
    expect(formatSlicerSummary(dateRange)).toBe("2025-01-01 – 2025-03-31");
  });
});
