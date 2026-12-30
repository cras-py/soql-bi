import { useMemo } from "react";
import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import type { NumberFormat } from "../lib/ipc";
import { formatMeasureNumber } from "../lib/visualFields";
import {
  CHART_PALETTE,
  DIMMED_ALPHA,
  ECHARTS_TOOLTIP_BASE,
  hexToRgba,
  useECharts,
} from "../lib/useECharts";

echarts.use([BarChart]);

export interface BarChartOptionInput {
  valueLabel: string;
  categories: string[];
  values: Array<number | null>;
  numberFormat?: NumberFormat | null;
  decimals?: number | null;
  activeSelection?: { value: string | null } | null;
  clickable?: boolean;
}

export function buildBarChartOption({
  valueLabel,
  categories,
  values,
  numberFormat = null,
  decimals = null,
  activeSelection = null,
  clickable = false,
}: BarChartOptionInput): echarts.EChartsCoreOption | null {
  if (categories.length === 0) return null;

  const baseColor = CHART_PALETTE[0];
  const seriesData = values.map((val, idx) => {
    const cat = categories[idx];
    const catValue = cat === "(Blank)" ? null : cat;
    const isSelected =
      activeSelection !== null && activeSelection.value === catValue;
    const dimmed = activeSelection !== null && !isSelected;
    return {
      value: val,
      itemStyle: {
        color: dimmed ? hexToRgba(baseColor, DIMMED_ALPHA) : baseColor,
        borderColor: isSelected ? "#e0f2fe" : "transparent",
        borderWidth: isSelected ? 1.5 : 0,
        borderRadius: [4, 4, 0, 0],
      },
    };
  });

  const hasCustomFormat = Boolean(
    (numberFormat && numberFormat !== "auto") || decimals != null,
  );
  const fmtVal = (v: unknown) =>
    typeof v === "number"
      ? formatMeasureNumber(v, numberFormat ?? "auto", decimals ?? null)
      : "—";

  return {
    backgroundColor: "transparent",
    tooltip: {
      ...ECHARTS_TOOLTIP_BASE,
      trigger: "axis",
      axisPointer: { type: "shadow" },
      valueFormatter: hasCustomFormat ? fmtVal : undefined,
    },
    grid: {
      left: 16,
      right: 16,
      top: 32,
      bottom: 24,
      outerBoundsMode: "same",
    },
    xAxis: {
      type: "category",
      data: categories,
      axisLine: { lineStyle: { color: "#334155" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        overflow: "truncate",
        width: 84,
      },
    },
    yAxis: {
      type: "value",
      name: valueLabel,
      nameTextStyle: { color: "#94a3b8", fontSize: 11 },
      splitLine: { lineStyle: { color: "#1e293b" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        formatter: hasCustomFormat ? (val: number) => fmtVal(val) : undefined,
      },
    },
    series: [
      {
        name: valueLabel,
        type: "bar",
        cursor: clickable ? "pointer" : "default",
        data: seriesData,
        barMaxWidth: 44,
      },
    ],
  };
}

interface BarChartVisualProps {
  dimensionLabel: string;
  valueLabel: string;
  categories: string[];
  values: Array<number | null>;
  numberFormat?: NumberFormat | null;
  decimals?: number | null;
  activeSelection?: { value: string | null } | null;
  onBarClick?: (value: string | null) => void;
  onBarContextMenu?: (
    value: string | null,
    clientX: number,
    clientY: number,
  ) => boolean;
}

export function BarChartVisual({
  dimensionLabel,
  valueLabel,
  categories,
  values,
  numberFormat = null,
  decimals = null,
  activeSelection = null,
  onBarClick,
  onBarContextMenu,
}: BarChartVisualProps) {
  const clickable = Boolean(onBarClick);

  const option = useMemo<echarts.EChartsCoreOption | null>(
    () =>
      buildBarChartOption({
        valueLabel,
        categories,
        values,
        numberFormat,
        decimals,
        activeSelection,
        clickable,
      }),
    [
      categories,
      values,
      valueLabel,
      numberFormat,
      decimals,
      activeSelection,
      clickable,
    ],
  );

  const resolveCategory = (params: { name?: unknown; dataIndex?: unknown }) => {
    const cat =
      typeof params.name === "string" && params.name.length > 0
        ? params.name
        : typeof params.dataIndex === "number"
          ? categories[params.dataIndex]
          : undefined;
    return cat === undefined ? undefined : cat === "(Blank)" ? null : cat;
  };

  const containerRef = useECharts(
    option,
    (params) => {
      if (!onBarClick) return;
      const val = resolveCategory(params);
      if (val === undefined) return;
      onBarClick(val);
    },
    (params, clientX, clientY) => {
      if (!onBarContextMenu) return false;
      const val = resolveCategory(params);
      if (val === undefined) return false;
      return onBarContextMenu(val, clientX, clientY);
    },
  );

  if (categories.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
        No data returned for {dimensionLabel}.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-3 pt-1 text-[11px] text-slate-400">
        <span>
          {valueLabel} by {dimensionLabel}
        </span>
        <span className="text-[10px] text-slate-500">
          {activeSelection
            ? `Selected: ${activeSelection.value ?? "(Blank)"}`
            : `${categories.length} groups · click bar to filter`}
        </span>
      </div>
      <div
        ref={containerRef}
        data-echarts-host="true"
        aria-label={`${valueLabel} by ${dimensionLabel} bar chart`}
        onClick={(e) => e.stopPropagation()}
        className="min-h-52 w-full flex-1"
      />
    </div>
  );
}
