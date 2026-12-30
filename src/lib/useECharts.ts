import { useEffect, useRef, type RefObject } from "react";
import * as echarts from "echarts/core";
import type { ECElementEvent } from "echarts/core";
import {
  GridComponent,
  LegendComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

echarts.use([GridComponent, LegendComponent, TooltipComponent, SVGRenderer]);

export const CHART_PALETTE = [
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
] as const;

export const DIMMED_ALPHA = 0.25;

export const ECHARTS_TOOLTIP_BASE = {
  backgroundColor: "#0f172a",
  borderColor: "#334155",
  textStyle: { color: "#f1f5f9", fontSize: 12 },
} as const;

export const ECHARTS_LEGEND_STYLE = {
  type: "scroll" as const,
  bottom: 0,
  textStyle: { color: "#94a3b8", fontSize: 10 },
  pageTextStyle: { color: "#94a3b8" },
  itemWidth: 10,
  itemHeight: 8,
};

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Mounts an SVG-backed ECharts instance into the returned container ref, keeps it sized
 * via `ResizeObserver`, binds always-fresh click and optional contextmenu handlers, and
 * disposes cleanly on unmount. Pass `option = null` when the chart has no data to render.
 */
export function useECharts(
  option: echarts.EChartsCoreOption | null,
  onClick?: (params: ECElementEvent) => void,
  onContextMenu?: (
    params: ECElementEvent,
    clientX: number,
    clientY: number,
  ) => boolean | void,
): RefObject<HTMLDivElement | null> {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;
  const onContextMenuRef = useRef(onContextMenu);
  onContextMenuRef.current = onContextMenu;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !option) return;

    let chart: echarts.ECharts | null = null;
    try {
      el.setAttribute("data-echarts-host", "true");
      chart = echarts.init(el, undefined, {
        renderer: "svg",
        width: el.clientWidth || 400,
        height: el.clientHeight || 220,
      });

      chart.setOption(option);

      chart.on("click", (params) => {
        onClickRef.current?.(params);
      });

      chart.on("contextmenu", (params) => {
        const handler = onContextMenuRef.current;
        if (!handler) return;
        const domEvent = params.event?.event as MouseEvent | undefined;
        const handled = handler(
          params,
          domEvent?.clientX ?? 0,
          domEvent?.clientY ?? 0,
        );
        if (handled) {
          domEvent?.preventDefault();
          domEvent?.stopPropagation();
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
      el.removeAttribute("data-echarts-host");
      try {
        chart?.dispose();
      } catch {
        // Ignore teardown errors if DOM node was detached in tests.
      }
    };
  }, [option]);

  return containerRef;
}

/**
 * Captures a high-DPI image data URL from the ECharts instance mounted inside `rootEl`.
 * Uses ECharts' native `getDataURL({ type: "png", pixelRatio: 2 })` (which returns an
 * animation-stopped SVG data URL on the SVG renderer or a 2x PNG on Canvas renderer).
 */
export function captureEChartsDataUrl(rootEl: HTMLElement | null): string | null {
  if (!rootEl) return null;
  const host = rootEl.matches("[data-echarts-host='true']")
    ? rootEl
    : rootEl.querySelector<HTMLElement>("[data-echarts-host='true']");
  if (!host) return null;
  const instance = echarts.getInstanceByDom(host);
  if (!instance) return null;
  try {
    return instance.getDataURL({
      type: "png",
      pixelRatio: 2,
      backgroundColor: "#111827",
    });
  } catch {
    return null;
  }
}
