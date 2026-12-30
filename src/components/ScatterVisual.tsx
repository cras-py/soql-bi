import { useMemo } from "react";
import * as echarts from "echarts/core";
import { ScatterChart } from "echarts/charts";
import type { NumberFormat, ScatterSeries } from "../lib/ipc";
import { formatMeasureNumber } from "../lib/visualFields";
import {
  CHART_PALETTE,
  DIMMED_ALPHA,
  ECHARTS_LEGEND_STYLE,
  ECHARTS_TOOLTIP_BASE,
  useECharts,
} from "../lib/useECharts";

echarts.use([ScatterChart]);

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface ScatterChartOptionInput {
  xLabel: string;
  yLabel: string;
  sizeLabel: string | null;
  detailLabel: string | null;
  legendLabel: string | null;
  series: ScatterSeries[];
  xFormat?: NumberFormat | null;
  xDecimals?: number | null;
  yFormat?: NumberFormat | null;
  yDecimals?: number | null;
  sizeFormat?: NumberFormat | null;
  sizeDecimals?: number | null;
  activeSelection?: { value: string | null } | null;
  clickable?: boolean;
}

export function buildScatterChartOption({
  xLabel,
  yLabel,
  sizeLabel,
  detailLabel,
  legendLabel,
  series,
  xFormat = null,
  xDecimals = null,
  yFormat = null,
  yDecimals = null,
  sizeFormat = null,
  sizeDecimals = null,
  activeSelection = null,
  clickable = false,
}: ScatterChartOptionInput): echarts.EChartsCoreOption | null {
  const totalPoints = series.reduce((sum, s) => sum + s.points.length, 0);
  if (totalPoints === 0) return null;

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

    const hasFmt = (fmt: NumberFormat | null, dec: number | null) =>
      Boolean((fmt && fmt !== "auto") || dec != null);
    const fmtNum = (
      val: number,
      fmt: NumberFormat | null,
      dec: number | null,
    ) =>
      hasFmt(fmt, dec)
        ? formatMeasureNumber(val, fmt ?? "auto", dec ?? null)
        : val.toLocaleString();

    return {
      backgroundColor: "transparent",
      tooltip: {
        ...ECHARTS_TOOLTIP_BASE,
        trigger: "item",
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
            `${escapeHtml(xLabel)}: ${fmtNum(vals[0], xFormat, xDecimals)}`,
            `${escapeHtml(yLabel)}: ${fmtNum(vals[1], yFormat, yDecimals)}`,
          ];
          if (sizeLabel && vals[2] !== null && vals[2] !== undefined) {
            lines.push(
              `${escapeHtml(sizeLabel)}: ${fmtNum(vals[2], sizeFormat, sizeDecimals)}`,
            );
          }
          return lines.join("<br/>");
        },
      },
      legend: showLegend ? ECHARTS_LEGEND_STYLE : undefined,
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
        axisLabel: {
          color: "#94a3b8",
          fontSize: 11,
          formatter: hasFmt(xFormat, xDecimals)
            ? (val: number) => fmtNum(val, xFormat, xDecimals)
            : undefined,
        },
      },
      yAxis: {
        type: "value",
        name: yLabel,
        nameTextStyle: { color: "#94a3b8", fontSize: 10 },
        splitLine: { lineStyle: { color: "#1e293b" } },
        axisLabel: {
          color: "#94a3b8",
          fontSize: 11,
          formatter: hasFmt(yFormat, yDecimals)
            ? (val: number) => fmtNum(val, yFormat, yDecimals)
            : undefined,
        },
      },
      series: series.map((s, sIdx) => {
        const color = CHART_PALETTE[sIdx % CHART_PALETTE.length];
        return {
          name: s.name,
          type: "scatter" as const,
          cursor: clickable ? "pointer" : "default",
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
                opacity: dimmed ? DIMMED_ALPHA : 0.85,
                borderColor: isSelected ? "#f8fafc" : "#0f172a",
                borderWidth: isSelected ? 2 : 1,
              },
            };
          }),
        };
      }),
    };
}

interface ScatterVisualProps {
  xLabel: string;
  yLabel: string;
  sizeLabel: string | null;
  detailLabel: string | null;
  legendLabel: string | null;
  series: ScatterSeries[];
  xFormat?: NumberFormat | null;
  xDecimals?: number | null;
  yFormat?: NumberFormat | null;
  yDecimals?: number | null;
  sizeFormat?: NumberFormat | null;
  sizeDecimals?: number | null;
  activeSelection?: { value: string | null } | null;
  onPointClick?: (value: string | null) => void;
  onPointContextMenu?: (
    value: string | null,
    clientX: number,
    clientY: number,
  ) => boolean;
}

export function ScatterVisual({
  xLabel,
  yLabel,
  sizeLabel,
  detailLabel,
  legendLabel,
  series,
  xFormat = null,
  xDecimals = null,
  yFormat = null,
  yDecimals = null,
  sizeFormat = null,
  sizeDecimals = null,
  activeSelection = null,
  onPointClick,
  onPointContextMenu,
}: ScatterVisualProps) {
  const totalPoints = series.reduce((sum, s) => sum + s.points.length, 0);
  const clickable = Boolean(onPointClick);

  const option = useMemo<echarts.EChartsCoreOption | null>(
    () =>
      buildScatterChartOption({
        xLabel,
        yLabel,
        sizeLabel,
        detailLabel,
        legendLabel,
        series,
        xFormat,
        xDecimals,
        yFormat,
        yDecimals,
        sizeFormat,
        sizeDecimals,
        activeSelection,
        clickable,
      }),
    [
      xLabel,
      yLabel,
      sizeLabel,
      detailLabel,
      legendLabel,
      series,
      xFormat,
      xDecimals,
      yFormat,
      yDecimals,
      sizeFormat,
      sizeDecimals,
      activeSelection,
      clickable,
    ],
  );

  const containerRef = useECharts(
    option,
    (params) => {
      if (!onPointClick) return;
      const d = params.data as { filterValue?: string | null } | undefined;
      if (d && "filterValue" in d) {
        onPointClick(d.filterValue ?? null);
      }
    },
    (params, clientX, clientY) => {
      if (!onPointContextMenu) return false;
      const d = params.data as { filterValue?: string | null } | undefined;
      if (d && "filterValue" in d) {
        return onPointContextMenu(d.filterValue ?? null, clientX, clientY);
      }
      return false;
    },
  );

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
