import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { ScatterChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { ScatterSeries } from "../lib/ipc";

echarts.use([
  ScatterChart,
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
];

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

interface ScatterVisualProps {
  xLabel: string;
  yLabel: string;
  sizeLabel: string | null;
  detailLabel: string | null;
  legendLabel: string | null;
  series: ScatterSeries[];
  activeSelection?: { value: string | null } | null;
  onPointClick?: (value: string | null) => void;
}

export function ScatterVisual({
  xLabel,
  yLabel,
  sizeLabel,
  detailLabel,
  legendLabel,
  series,
  activeSelection = null,
  onPointClick,
}: ScatterVisualProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onClickRef = useRef(onPointClick);
  onClickRef.current = onPointClick;

  const totalPoints = series.reduce((sum, s) => sum + s.points.length, 0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || totalPoints === 0) return;

    let chart: echarts.ECharts | null = null;
    try {
      chart = echarts.init(el, undefined, {
        renderer: "svg",
        width: el.clientWidth || 400,
        height: el.clientHeight || 220,
      });

      const allSizes = series.flatMap((s) =>
        s.points
          .map((p) => p.size)
          .filter((v): v is number => v !== null && Number.isFinite(v)),
      );
      const minSize = allSizes.length > 0 ? Math.min(...allSizes) : 0;
      const maxSize = allSizes.length > 0 ? Math.max(...allSizes) : 0;

      const scaleBubble = (raw: number | null): number => {
        if (raw === null || !Number.isFinite(raw)) return 10;
        if (maxSize <= minSize) return 18;
        const ratio = (raw - minSize) / (maxSize - minSize);
        return Math.round(10 + ratio * 26);
      };

      const showLegend = series.length > 1 || legendLabel !== null;

      chart.setOption({
        backgroundColor: "transparent",
        tooltip: {
          trigger: "item",
          backgroundColor: "#0f172a",
          borderColor: "#334155",
          textStyle: { color: "#f1f5f9", fontSize: 12 },
          formatter: (params: unknown) => {
            const p = params as {
              seriesName?: string;
              data?: {
                label?: string | null;
                value?: [number, number, number | null];
              };
            };
            const vals = p.data?.value ?? [0, 0, null];
            const header = escapeHtml(p.data?.label ?? p.seriesName ?? "Point");
            const lines = [
              `<strong>${header}</strong>`,
              `${escapeHtml(xLabel)}: ${vals[0].toLocaleString()}`,
              `${escapeHtml(yLabel)}: ${vals[1].toLocaleString()}`,
            ];
            if (sizeLabel && vals[2] !== null && vals[2] !== undefined) {
              lines.push(
                `${escapeHtml(sizeLabel)}: ${vals[2].toLocaleString()}`,
              );
            }
            return lines.join("<br/>");
          },
        },
        legend: showLegend
          ? {
              type: "scroll",
              bottom: 0,
              textStyle: { color: "#94a3b8", fontSize: 10 },
              itemWidth: 10,
              itemHeight: 8,
            }
          : undefined,
        grid: {
          left: 16,
          right: 20,
          top: 28,
          bottom: showLegend ? 36 : 24,
          outerBoundsMode: "same",
        },
        xAxis: {
          type: "value",
          name: xLabel,
          nameLocation: "middle",
          nameGap: 22,
          nameTextStyle: { color: "#94a3b8", fontSize: 10 },
          splitLine: { lineStyle: { color: "#1e293b" } },
          axisLabel: { color: "#94a3b8", fontSize: 11 },
        },
        yAxis: {
          type: "value",
          name: yLabel,
          nameTextStyle: { color: "#94a3b8", fontSize: 10 },
          splitLine: { lineStyle: { color: "#1e293b" } },
          axisLabel: { color: "#94a3b8", fontSize: 11 },
        },
        series: series.map((s, sIdx) => {
          const color = PALETTE[sIdx % PALETTE.length];
          return {
            name: s.name,
            type: "scatter" as const,
            cursor: onClickRef.current ? "pointer" : "default",
            data: s.points.map((pt) => {
              const filterTarget = detailLabel ? pt.label : s.legendValue;
              const normalizedTarget =
                filterTarget === "(Blank)" ? null : filterTarget;
              const isSelected =
                activeSelection !== null &&
                filterTarget !== undefined &&
                activeSelection.value === normalizedTarget;
              const dimmed = activeSelection !== null && !isSelected;
              return {
                label: pt.label,
                filterValue: normalizedTarget ?? null,
                value: [pt.x, pt.y, pt.size] as [number, number, number | null],
                symbolSize: sizeLabel ? scaleBubble(pt.size) : 10,
                itemStyle: {
                  color,
                  opacity: dimmed ? 0.25 : 0.85,
                  borderColor: isSelected ? "#f8fafc" : "#0f172a",
                  borderWidth: isSelected ? 2 : 1,
                },
              };
            }),
          };
        }),
      });

      chart.on("click", (params) => {
        const handler = onClickRef.current;
        if (!handler) return;
        const d = params.data as { filterValue?: string | null } | undefined;
        if (d && "filterValue" in d) {
          handler(d.filterValue ?? null);
        }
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
        // Ignore teardown errors in tests.
      }
    };
  }, [
    xLabel,
    yLabel,
    sizeLabel,
    detailLabel,
    legendLabel,
    series,
    activeSelection,
    totalPoints,
  ]);

  if (totalPoints === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
        No numeric points returned for {xLabel} vs {yLabel}.
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-3 pt-1 text-[11px] text-slate-400">
        <span className="truncate">
          {yLabel} vs {xLabel}
          {sizeLabel ? ` · Size: ${sizeLabel}` : ""}
        </span>
        <span className="shrink-0 text-[10px] text-slate-500">
          {totalPoints} {totalPoints === 1 ? "point" : "points"}
        </span>
      </div>
      <div
        ref={containerRef}
        data-echarts-host="true"
        data-visual-kind="scatter"
        aria-label={`${yLabel} vs ${xLabel} scatter chart`}
        onClick={(e) => e.stopPropagation()}
        className="min-h-52 w-full flex-1"
      />
    </div>
  );
}
