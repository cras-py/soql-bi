import { useMemo } from "react";
import * as echarts from "echarts/core";
import {
  BarChart,
  FunnelChart,
  LineChart,
  PieChart,
  TreemapChart,
} from "echarts/charts";
import type { ChartSeries, VisualKind } from "../lib/ipc";
import { formatMeasureNumber } from "../lib/visualFields";
import {
  CHART_PALETTE,
  DIMMED_ALPHA,
  ECHARTS_LEGEND_STYLE,
  ECHARTS_TOOLTIP_BASE,
  hexToRgba,
  useECharts,
} from "../lib/useECharts";

echarts.use([BarChart, LineChart, PieChart, FunnelChart, TreemapChart]);

export type SeriesVisualKind = Extract<
  VisualKind,
  | "clusteredColumn"
  | "stackedColumn"
  | "clusteredBar"
  | "stackedBar"
  | "line"
  | "area"
  | "combo"
  | "pie"
  | "donut"
  | "funnel"
  | "treemap"
>;

export interface SeriesChartOptionInput {
  visualKind: SeriesVisualKind;
  dimensionLabel: string;
  legendLabel: string | null;
  valueLabels: string[];
  secondaryValueLabels: string[];
  categories: string[];
  series: ChartSeries[];
  activeSelection?: { value: string | null } | null;
  clickable?: boolean;
}

export function buildSeriesChartOption({
  visualKind,
  dimensionLabel,
  legendLabel,
  valueLabels,
  secondaryValueLabels,
  categories,
  series,
  activeSelection = null,
  clickable = false,
}: SeriesChartOptionInput): echarts.EChartsCoreOption | null {
  if (categories.length === 0 || series.length === 0) return null;

  const isHorizontal =
    visualKind === "clusteredBar" || visualKind === "stackedBar";
  const isStacked =
    visualKind === "stackedColumn" || visualKind === "stackedBar";

  const showLegend =
    series.length > 1 ||
    visualKind === "pie" ||
    visualKind === "donut" ||
    visualKind === "funnel";

    const legendConfig = showLegend ? ECHARTS_LEGEND_STYLE : undefined;

    const primaryHasFormat = (s: ChartSeries | undefined) =>
      Boolean(
        s &&
          ((s.numberFormat && s.numberFormat !== "auto") || s.decimals != null),
      );
    const fmtSeriesVal = (s: ChartSeries | undefined, val: unknown): string => {
      if (typeof val !== "number" || !Number.isFinite(val)) return "—";
      if (!primaryHasFormat(s)) return val.toLocaleString();
      return formatMeasureNumber(
        val,
        s?.numberFormat ?? "auto",
        s?.decimals ?? null,
      );
    };

    if (visualKind === "pie" || visualKind === "donut") {
      const primary = series[0];
      const data = categories
        .map((cat, idx) => {
          const val = primary.values[idx];
          if (val === null || val === undefined) return null;
          const catValue = cat === "(Blank)" ? null : cat;
          const isSelected =
            activeSelection !== null && activeSelection.value === catValue;
          const dimmed = activeSelection !== null && !isSelected;
          const color = CHART_PALETTE[idx % CHART_PALETTE.length];
          return {
            name: cat,
            value: val,
            itemStyle: {
              color: dimmed ? hexToRgba(color, DIMMED_ALPHA) : color,
              borderColor: isSelected ? "#f8fafc" : "#0f172a",
              borderWidth: isSelected ? 2 : 1,
            },
          };
        })
        .filter(Boolean);

      return {
        backgroundColor: "transparent",
        tooltip: {
          ...ECHARTS_TOOLTIP_BASE,
          trigger: "item",
          formatter: (params: unknown) => {
            const p = params as {
              name?: string;
              value?: number;
              percent?: number;
            };
            const valText = fmtSeriesVal(primary, p.value);
            return `${p.name ?? ""}: ${valText} (${p.percent ?? 0}%)`;
          },
        },
        legend: legendConfig,
        series: [
          {
            name: valueLabels[0] ?? primary.name,
            type: "pie",
            radius: visualKind === "donut" ? ["44%", "70%"] : "68%",
            center: ["50%", showLegend ? "45%" : "50%"],
            avoidLabelOverlap: true,
            cursor: clickable ? "pointer" : "default",
            label: {
              color: "#cbd5e1",
              fontSize: 10,
              formatter: "{b}: {d}%",
            },
            labelLine: { lineStyle: { color: "#475569" } },
            data,
          },
        ],
      };
    }

    if (visualKind === "funnel") {
      const primary = series[0];
      const data = categories
        .map((cat, idx) => {
          const val = primary.values[idx];
          if (val === null || val === undefined) return null;
          const catValue = cat === "(Blank)" ? null : cat;
          const isSelected =
            activeSelection !== null && activeSelection.value === catValue;
          const dimmed = activeSelection !== null && !isSelected;
          const color = CHART_PALETTE[idx % CHART_PALETTE.length];
          return {
            name: cat,
            value: val,
            itemStyle: {
              color: dimmed ? hexToRgba(color, DIMMED_ALPHA) : color,
              borderColor: isSelected ? "#f8fafc" : "#0f172a",
              borderWidth: isSelected ? 2 : 1,
            },
          };
        })
        .filter(Boolean);

      return {
        backgroundColor: "transparent",
        tooltip: {
          ...ECHARTS_TOOLTIP_BASE,
          trigger: "item",
          formatter: (params: unknown) => {
            const p = params as { name?: string; value?: number };
            return `${p.name ?? ""}: ${fmtSeriesVal(primary, p.value)}`;
          },
        },
        legend: legendConfig,
        series: [
          {
            name: valueLabels[0] ?? primary.name,
            type: "funnel",
            left: "10%",
            right: "10%",
            top: 16,
            bottom: showLegend ? 32 : 16,
            sort: "none",
            gap: 3,
            cursor: clickable ? "pointer" : "default",
            label: {
              show: true,
              position: "inside",
              color: "#f8fafc",
              fontSize: 11,
              formatter: (params: unknown) => {
                const p = params as { name?: string; value?: number };
                return `${p.name ?? ""}: ${fmtSeriesVal(primary, p.value)}`;
              },
            },
            data,
          },
        ],
      };
    }

    if (visualKind === "treemap") {
      const hasSubgroup =
        legendLabel !== null && series.some((s) => s.legendValue !== null);
      const treemapData = categories
        .map((cat, idx) => {
          const catValue = cat === "(Blank)" ? null : cat;
          const isSelected =
            activeSelection !== null && activeSelection.value === catValue;
          const dimmed = activeSelection !== null && !isSelected;
          const color = CHART_PALETTE[idx % CHART_PALETTE.length];

          if (hasSubgroup) {
            const children = series
              .map((s, sIdx) => {
                const val = s.values[idx];
                if (val === null || val === undefined || val <= 0) {
                  return null;
                }
                const childColor =
                  CHART_PALETTE[(idx + sIdx) % CHART_PALETTE.length];
                return {
                  name: s.name,
                  value: val,
                  categoryName: cat,
                  itemStyle: {
                    color: dimmed
                      ? hexToRgba(childColor, DIMMED_ALPHA)
                      : childColor,
                  },
                };
              })
              .filter(Boolean);
            if (children.length === 0) return null;
            return {
              name: cat,
              categoryName: cat,
              children,
              itemStyle: {
                borderColor: isSelected ? "#f8fafc" : "#0f172a",
                borderWidth: isSelected ? 2 : 1,
              },
            };
          }

          const val = series[0].values[idx];
          if (val === null || val === undefined || val <= 0) return null;
          return {
            name: cat,
            categoryName: cat,
            value: val,
            itemStyle: {
              color: dimmed ? hexToRgba(color, DIMMED_ALPHA) : color,
              borderColor: isSelected ? "#f8fafc" : "#0f172a",
              borderWidth: isSelected ? 2 : 1,
            },
          };
        })
        .filter(Boolean);

      const primaryTreemap = series[0];
      return {
        backgroundColor: "transparent",
        tooltip: {
          ...ECHARTS_TOOLTIP_BASE,
          trigger: "item",
          formatter: (params: unknown) => {
            const p = params as { name?: string; value?: number };
            return `${p.name ?? ""}: ${fmtSeriesVal(primaryTreemap, p.value)}`;
          },
        },
        series: [
          {
            name: valueLabels[0] ?? dimensionLabel,
            type: "treemap",
            roam: false,
            nodeClick: false,
            breadcrumb: { show: false },
            left: 8,
            right: 8,
            top: 8,
            bottom: 8,
            label: {
              show: true,
              color: "#f8fafc",
              fontSize: 11,
              formatter: "{b}",
            },
            upperLabel: hasSubgroup
              ? {
                  show: true,
                  height: 20,
                  color: "#e2e8f0",
                  backgroundColor: "rgba(15, 23, 42, 0.7)",
                  fontSize: 10,
                }
              : undefined,
            data: treemapData,
          },
        ],
      };
    }

    // Cartesian: Clustered/Stacked Column, Clustered/Stacked Bar, Line, Area, Combo
    const hasDualAxis =
      visualKind === "combo" &&
      secondaryValueLabels.length > 0 &&
      valueLabels.length > 0;

    const categoryAxis = {
      type: "category" as const,
      data: categories,
      inverse: isHorizontal,
      axisLine: { lineStyle: { color: "#334155" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        overflow: "truncate" as const,
        width: isHorizontal ? 96 : 84,
      },
    };

    const primaryFormat = series.find(
      (s) => s.yAxisIndex === 0 && primaryHasFormat(s),
    );
    const secondaryFormat = series.find(
      (s) => s.yAxisIndex === 1 && primaryHasFormat(s),
    );

    const primaryValueAxis = {
      type: "value" as const,
      name: valueLabels.length === 1 ? valueLabels[0] : "",
      nameTextStyle: { color: "#94a3b8", fontSize: 10 },
      splitNumber: isHorizontal ? 4 : undefined,
      splitLine: { lineStyle: { color: "#1e293b" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        hideOverlap: true,
        formatter: primaryFormat
          ? (val: number) => fmtSeriesVal(primaryFormat, val)
          : undefined,
      },
    };

    const yAxes = hasDualAxis
      ? [
          primaryValueAxis,
          {
            type: "value" as const,
            name:
              secondaryValueLabels.length === 1 ? secondaryValueLabels[0] : "",
            nameTextStyle: { color: "#fbbf24", fontSize: 10 },
            splitLine: { show: false },
            axisLabel: {
              color: "#fbbf24",
              fontSize: 11,
              hideOverlap: true,
              formatter: secondaryFormat
                ? (val: number) => fmtSeriesVal(secondaryFormat, val)
                : undefined,
            },
          },
        ]
      : primaryValueAxis;

    const seenNames = new Map<string, number>();
    const echartsSeries = series.map((s, sIdx) => {
      const count = (seenNames.get(s.name) ?? 0) + 1;
      seenNames.set(s.name, count);
      const uniqueSeriesName = count === 1 ? s.name : `${s.name} (${count})`;
      const baseColor = CHART_PALETTE[sIdx % CHART_PALETTE.length];
      const isLineSeries =
        visualKind === "line" ||
        visualKind === "area" ||
        (visualKind === "combo" && s.renderAs === "line");

      const data = s.values.map((val, cIdx) => {
        const cat = categories[cIdx];
        const catValue = cat === "(Blank)" ? null : cat;
        const isSelected =
          activeSelection !== null && activeSelection.value === catValue;
        const dimmed = activeSelection !== null && !isSelected;
        return {
          value: val,
          itemStyle: {
            color: dimmed ? hexToRgba(baseColor, DIMMED_ALPHA) : baseColor,
            borderColor: isSelected ? "#f8fafc" : "transparent",
            borderWidth: isSelected ? 1.5 : 0,
            borderRadius: isLineSeries
              ? 0
              : isStacked
                ? 0
                : isHorizontal
                  ? [0, 4, 4, 0]
                  : [4, 4, 0, 0],
          },
        };
      });

      if (isLineSeries) {
        return {
          name: uniqueSeriesName,
          type: "line" as const,
          yAxisIndex: hasDualAxis ? s.yAxisIndex : 0,
          smooth: false,
          showSymbol: categories.length <= 60,
          symbolSize: 6,
          cursor: clickable ? "pointer" : "default",
          tooltip: primaryHasFormat(s)
            ? { valueFormatter: (val: unknown) => fmtSeriesVal(s, val) }
            : undefined,
          lineStyle: { color: baseColor, width: 2 },
          itemStyle: { color: baseColor },
          areaStyle:
            visualKind === "area"
              ? { color: hexToRgba(baseColor, 0.22) }
              : undefined,
          data,
        };
      }

      return {
        name: uniqueSeriesName,
        type: "bar" as const,
        stack: isStacked ? "total" : undefined,
        yAxisIndex: hasDualAxis ? s.yAxisIndex : 0,
        barMaxWidth: series.length > 3 ? 22 : 42,
        cursor: clickable ? "pointer" : "default",
        tooltip: primaryHasFormat(s)
          ? { valueFormatter: (val: unknown) => fmtSeriesVal(s, val) }
          : undefined,
        itemStyle: { color: baseColor },
        data,
      };
    });

    return {
      backgroundColor: "transparent",
      tooltip: {
        ...ECHARTS_TOOLTIP_BASE,
        trigger: "axis",
        axisPointer: {
          type:
            visualKind === "line" || visualKind === "area" ? "line" : "shadow",
        },
      },
      legend: legendConfig,
      grid: {
        left: 16,
        right: hasDualAxis ? 20 : 16,
        top: 28,
        bottom: showLegend ? 34 : 20,
        outerBoundsMode: "same",
      },
      xAxis: isHorizontal ? primaryValueAxis : categoryAxis,
      yAxis: isHorizontal ? categoryAxis : yAxes,
      series: echartsSeries,
    };
}

interface SeriesChartVisualProps {
  visualKind: SeriesVisualKind;
  dimensionLabel: string;
  legendLabel: string | null;
  valueLabels: string[];
  secondaryValueLabels: string[];
  categories: string[];
  series: ChartSeries[];
  activeSelection?: { value: string | null } | null;
  onCategoryClick?: (value: string | null) => void;
  onCategoryContextMenu?: (
    value: string | null,
    clientX: number,
    clientY: number,
  ) => boolean;
}

export function SeriesChartVisual({
  visualKind,
  dimensionLabel,
  legendLabel,
  valueLabels,
  secondaryValueLabels,
  categories,
  series,
  activeSelection = null,
  onCategoryClick,
  onCategoryContextMenu,
}: SeriesChartVisualProps) {
  const isDistribution =
    visualKind === "pie" ||
    visualKind === "donut" ||
    visualKind === "funnel" ||
    visualKind === "treemap";
  const clickable = Boolean(onCategoryClick);

  const option = useMemo<echarts.EChartsCoreOption | null>(
    () =>
      buildSeriesChartOption({
        visualKind,
        dimensionLabel,
        legendLabel,
        valueLabels,
        secondaryValueLabels,
        categories,
        series,
        activeSelection,
        clickable,
      }),
    [
      visualKind,
      dimensionLabel,
      legendLabel,
      valueLabels,
      secondaryValueLabels,
      categories,
      series,
      activeSelection,
      clickable,
    ],
  );

  const resolveCategory = (params: {
    data?: unknown;
    name?: unknown;
    dataIndex?: unknown;
  }) => {
    const rawData = params.data as { categoryName?: string } | undefined;
    let cat: string | undefined;
    if (visualKind === "treemap") {
      cat = rawData?.categoryName;
    } else if (rawData?.categoryName) {
      cat = rawData.categoryName;
    } else if (isDistribution) {
      cat = typeof params.name === "string" ? params.name : undefined;
    } else if (typeof params.name === "string" && params.name.length > 0) {
      cat = params.name;
    } else if (typeof params.dataIndex === "number") {
      cat = categories[params.dataIndex];
    }
    return cat === undefined ? undefined : cat === "(Blank)" ? null : cat;
  };

  const containerRef = useECharts(
    option,
    (params) => {
      if (!onCategoryClick) return;
      const val = resolveCategory(params);
      if (val === undefined) return;
      onCategoryClick(val);
    },
    (params, clientX, clientY) => {
      if (!onCategoryContextMenu) return false;
      const val = resolveCategory(params);
      if (val === undefined) return false;
      return onCategoryContextMenu(val, clientX, clientY);
    },
  );

  if (categories.length === 0 || series.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
        No data returned for {dimensionLabel}.
      </div>
    );
  }

  if (
    visualKind === "treemap" &&
    !series.some((s) => s.values.some((v) => v !== null && v > 0))
  ) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
        Treemap requires positive values for {dimensionLabel}.
      </div>
    );
  }

  const summaryLabels = [...valueLabels, ...secondaryValueLabels].join(", ");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pt-1 text-[11px] text-slate-400">
        <span className="truncate">
          {summaryLabels} by {dimensionLabel}
          {legendLabel ? ` · ${legendLabel}` : ""}
        </span>
        <span className="shrink-0 text-[10px] text-slate-500">
          {activeSelection
            ? `Selected: ${activeSelection.value ?? "(Blank)"}`
            : `${categories.length} groups · click to filter`}
        </span>
      </div>
      <div
        ref={containerRef}
        data-echarts-host="true"
        data-visual-kind={visualKind}
        aria-label={`${summaryLabels} by ${dimensionLabel} ${visualKind} chart`}
        onClick={(e) => e.stopPropagation()}
        className="min-h-52 w-full flex-1"
      />
    </div>
  );
}
