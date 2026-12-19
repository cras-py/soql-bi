import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import {
  BarChart,
  FunnelChart,
  LineChart,
  PieChart,
  TreemapChart,
} from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { ChartSeries, VisualKind } from "../lib/ipc";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  FunnelChart,
  TreemapChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  SVGRenderer,
]);

const PALETTE = [
  "#38bdf8",
  "#34d399",
  "#a78bfa",
  "#fbbf24",
  "#fb7185",
  "#2dd4bf",
  "#818cf8",
  "#f97316",
  "#e879f9",
  "#22d3ee",
];

const DIMMED_ALPHA = 0.25;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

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
}: SeriesChartVisualProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onClickRef = useRef(onCategoryClick);
  onClickRef.current = onCategoryClick;

  const isHorizontal =
    visualKind === "clusteredBar" || visualKind === "stackedBar";
  const isStacked =
    visualKind === "stackedColumn" || visualKind === "stackedBar";
  const isDistribution =
    visualKind === "pie" ||
    visualKind === "donut" ||
    visualKind === "funnel" ||
    visualKind === "treemap";

  useEffect(() => {
    const el = containerRef.current;
    if (!el || categories.length === 0 || series.length === 0) return;

    let chart: echarts.ECharts | null = null;
    try {
      chart = echarts.init(el, undefined, {
        renderer: "svg",
        width: el.clientWidth || 400,
        height: el.clientHeight || 220,
      });

      const showLegend =
        series.length > 1 ||
        visualKind === "pie" ||
        visualKind === "donut" ||
        visualKind === "funnel";

      const tooltipBase = {
        backgroundColor: "#0f172a",
        borderColor: "#334155",
        textStyle: { color: "#f1f5f9", fontSize: 12 },
      };

      const legendConfig = showLegend
        ? {
            type: "scroll" as const,
            bottom: 0,
            textStyle: { color: "#94a3b8", fontSize: 10 },
            pageTextStyle: { color: "#94a3b8" },
            itemWidth: 10,
            itemHeight: 8,
          }
        : undefined;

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
            const color = PALETTE[idx % PALETTE.length];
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

        chart.setOption({
          backgroundColor: "transparent",
          tooltip: {
            ...tooltipBase,
            trigger: "item",
            formatter: "{b}: {c} ({d}%)",
          },
          legend: legendConfig,
          series: [
            {
              name: valueLabels[0] ?? primary.name,
              type: "pie",
              radius: visualKind === "donut" ? ["44%", "70%"] : "68%",
              center: ["50%", showLegend ? "45%" : "50%"],
              avoidLabelOverlap: true,
              cursor: onClickRef.current ? "pointer" : "default",
              label: {
                color: "#cbd5e1",
                fontSize: 10,
                formatter: "{b}: {d}%",
              },
              labelLine: { lineStyle: { color: "#475569" } },
              data,
            },
          ],
        });
      } else if (visualKind === "funnel") {
        const primary = series[0];
        const data = categories
          .map((cat, idx) => {
            const val = primary.values[idx];
            if (val === null || val === undefined) return null;
            const catValue = cat === "(Blank)" ? null : cat;
            const isSelected =
              activeSelection !== null && activeSelection.value === catValue;
            const dimmed = activeSelection !== null && !isSelected;
            const color = PALETTE[idx % PALETTE.length];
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

        chart.setOption({
          backgroundColor: "transparent",
          tooltip: {
            ...tooltipBase,
            trigger: "item",
            formatter: "{b}: {c}",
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
              cursor: onClickRef.current ? "pointer" : "default",
              label: {
                show: true,
                position: "inside",
                color: "#f8fafc",
                fontSize: 11,
                formatter: "{b}: {c}",
              },
              data,
            },
          ],
        });
      } else if (visualKind === "treemap") {
        const hasSubgroup =
          legendLabel !== null && series.some((s) => s.legendValue !== null);
        const treemapData = categories
          .map((cat, idx) => {
            const catValue = cat === "(Blank)" ? null : cat;
            const isSelected =
              activeSelection !== null && activeSelection.value === catValue;
            const dimmed = activeSelection !== null && !isSelected;
            const color = PALETTE[idx % PALETTE.length];

            if (hasSubgroup) {
              const children = series
                .map((s, sIdx) => {
                  const val = s.values[idx];
                  if (val === null || val === undefined || val <= 0) {
                    return null;
                  }
                  const childColor = PALETTE[(idx + sIdx) % PALETTE.length];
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

        chart.setOption({
          backgroundColor: "transparent",
          tooltip: {
            ...tooltipBase,
            trigger: "item",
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
        });
      } else {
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

        const primaryValueAxis = {
          type: "value" as const,
          name: valueLabels.length === 1 ? valueLabels[0] : "",
          nameTextStyle: { color: "#94a3b8", fontSize: 10 },
          splitLine: { lineStyle: { color: "#1e293b" } },
          axisLabel: { color: "#94a3b8", fontSize: 11 },
        };

        const yAxes = hasDualAxis
          ? [
              primaryValueAxis,
              {
                type: "value" as const,
                name:
                  secondaryValueLabels.length === 1
                    ? secondaryValueLabels[0]
                    : "",
                nameTextStyle: { color: "#fbbf24", fontSize: 10 },
                splitLine: { show: false },
                axisLabel: { color: "#fbbf24", fontSize: 11 },
              },
            ]
          : primaryValueAxis;

        const seenNames = new Map<string, number>();
        const echartsSeries = series.map((s, sIdx) => {
          const count = (seenNames.get(s.name) ?? 0) + 1;
          seenNames.set(s.name, count);
          const uniqueSeriesName = count === 1 ? s.name : `${s.name} (${count})`;
          const baseColor = PALETTE[sIdx % PALETTE.length];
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
              cursor: onClickRef.current ? "pointer" : "default",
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
            cursor: onClickRef.current ? "pointer" : "default",
            itemStyle: { color: baseColor },
            data,
          };
        });

        chart.setOption({
          backgroundColor: "transparent",
          tooltip: {
            ...tooltipBase,
            trigger: "axis",
            axisPointer: {
              type:
                visualKind === "line" || visualKind === "area"
                  ? "line"
                  : "shadow",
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
        });
      }

      chart.on("click", (params) => {
        const handler = onClickRef.current;
        if (!handler) return;
        const rawData = params.data as { categoryName?: string } | undefined;
        let cat: string | undefined;
        if (visualKind === "treemap") {
          cat = rawData?.categoryName;
        } else if (rawData?.categoryName) {
          cat = rawData.categoryName;
        } else if (isDistribution) {
          cat = typeof params.name === "string" ? params.name : undefined;
        } else if (
          typeof params.name === "string" &&
          params.name.length > 0
        ) {
          cat = params.name;
        } else if (typeof params.dataIndex === "number") {
          cat = categories[params.dataIndex];
        }
        if (cat === undefined) return;
        handler(cat === "(Blank)" ? null : cat);
      });
    } catch {
      // Skip chart mount if DOM host lacks layout support in tests.
    }

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && chart) {
      observer = new ResizeObserver(() => {
        if (el.clientWidth > 0 && el.clientHeight > 0) {
          chart?.resize({ width: el.clientWidth, height: el.clientHeight });
        }
      });
      observer.observe(el);
    }

    return () => {
      observer?.disconnect();
      try {
        chart?.dispose();
      } catch {
        // Ignore teardown errors in test environments.
      }
    };
  }, [
    visualKind,
    dimensionLabel,
    legendLabel,
    valueLabels,
    secondaryValueLabels,
    categories,
    series,
    activeSelection,
    isHorizontal,
    isStacked,
    isDistribution,
  ]);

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
