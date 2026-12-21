import { describe, expect, it } from "vitest";
import type { PageSlicer } from "./ipc";
import {
  computeRelativeDatePreset,
  defaultSlicerModeForType,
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
