import * as echarts from "echarts/core";
import type { Visual, VisualData } from "./ipc";
import { buildBarChartOption } from "../components/BarChartVisual";
import {
  buildSeriesChartOption,
  type SeriesVisualKind,
} from "../components/SeriesChartVisual";
import { buildScatterChartOption } from "../components/ScatterVisual";

function isSeriesVisualKind(
  kind: Visual["config"]["kind"],
): kind is SeriesVisualKind {
  return (
    kind === "clusteredColumn" ||
    kind === "stackedColumn" ||
    kind === "clusteredBar" ||
    kind === "stackedBar" ||
    kind === "line" ||
    kind === "area" ||
    kind === "combo" ||
    kind === "pie" ||
    kind === "donut" ||
    kind === "funnel" ||
    kind === "treemap"
  );
}

/**
 * Renders an ECharts-backed Visual offscreen via ECharts' SVG renderer with animations
 * disabled so non-active Report Pages can be composited at full chart fidelity without
 * mounting or switching the live Page view. Returns `null` if the Visual has no chart
 * option or if the runtime lacks DOM layout support (e.g. headless unit tests).
 */
export function renderOffscreenChartDataUrl(
  visual: Visual,
  data: VisualData | null,
  activeSelection: { value: string | null } | null,
  width: number,
  height: number,
): string | null {
  if (!data || typeof document === "undefined") return null;

  let option: echarts.EChartsCoreOption | null = null;
  if (data.kind === "barChart" && visual.config.kind === "barChart") {
    option = buildBarChartOption({
      valueLabel: data.valueLabel,
      categories: data.categories,
      values: data.values,
      numberFormat: data.numberFormat ?? null,
      decimals: data.decimals ?? null,
      activeSelection,
      clickable: false,
    });
  } else if (
    data.kind === "seriesChart" &&
    isSeriesVisualKind(visual.config.kind)
  ) {
    option = buildSeriesChartOption({
      visualKind: visual.config.kind,
      dimensionLabel: data.dimensionLabel,
      legendLabel: data.legendLabel,
      valueLabels: data.valueLabels,
      secondaryValueLabels: data.secondaryValueLabels,
      categories: data.categories,
      series: data.series,
      activeSelection,
      clickable: false,
    });
  } else if (data.kind === "scatter" && visual.config.kind === "scatter") {
    option = buildScatterChartOption({
      xLabel: data.xLabel,
      yLabel: data.yLabel,
      sizeLabel: data.sizeLabel,
      detailLabel: data.detailLabel,
      legendLabel: data.legendLabel,
      series: data.series,
      xFormat: data.xFormat ?? null,
      xDecimals: data.xDecimals ?? null,
      yFormat: data.yFormat ?? null,
      yDecimals: data.yDecimals ?? null,
      sizeFormat: data.sizeFormat ?? null,
      sizeDecimals: data.sizeDecimals ?? null,
      activeSelection,
      clickable: false,
    });
  }

  if (!option) return null;

  const host = document.createElement("div");
  let chart: echarts.ECharts | null = null;
  try {
    chart = echarts.init(host, undefined, {
      renderer: "svg",
      width: Math.max(240, Math.round(width)),
      height: Math.max(160, Math.round(height)),
    });
    chart.setOption({ ...option, animation: false });
    return chart.getDataURL({
      type: "png",
      pixelRatio: 2,
      backgroundColor: "#111827",
    });
  } catch {
    return null;
  } finally {
    try {
      chart?.dispose();
    } catch {
      // Ignore disposal errors in detached test environments.
    }
  }
}
