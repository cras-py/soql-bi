import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

echarts.use([BarChart, GridComponent, TooltipComponent, SVGRenderer]);

interface BarChartVisualProps {
  dimensionLabel: string;
  valueLabel: string;
  categories: string[];
  values: Array<number | null>;
  activeSelection?: { value: string | null } | null;
  onBarClick?: (value: string | null) => void;
}

export function BarChartVisual({
  dimensionLabel,
  valueLabel,
  categories,
  values,
  activeSelection = null,
  onBarClick,
}: BarChartVisualProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onBarClickRef = useRef(onBarClick);
  onBarClickRef.current = onBarClick;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let chart: echarts.ECharts | null = null;
    try {
      chart = echarts.init(el, undefined, {
        renderer: "svg",
        width: el.clientWidth || 400,
        height: el.clientHeight || 220,
      });

      const seriesData = values.map((val, idx) => {
        const cat = categories[idx];
        const catValue = cat === "(Blank)" ? null : cat;
        const isSelected =
          activeSelection !== null && activeSelection.value === catValue;
        const dimmed = activeSelection !== null && !isSelected;
        return {
          value: val,
          itemStyle: {
            color: dimmed ? "rgba(56, 189, 248, 0.28)" : "#38bdf8",
            borderColor: isSelected ? "#e0f2fe" : "transparent",
            borderWidth: isSelected ? 1.5 : 0,
            borderRadius: [4, 4, 0, 0],
          },
        };
      });

      chart.setOption({
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          axisPointer: { type: "shadow" },
          backgroundColor: "#0f172a",
          borderColor: "#334155",
          textStyle: { color: "#f1f5f9", fontSize: 12 },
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
          axisLabel: { color: "#94a3b8", fontSize: 11 },
        },
        series: [
          {
            name: valueLabel,
            type: "bar",
            cursor: onBarClickRef.current ? "pointer" : "default",
            data: seriesData,
            barMaxWidth: 44,
          },
        ],
      });

      chart.on("click", (params) => {
        const handler = onBarClickRef.current;
        if (!handler) return;
        const cat =
          typeof params.name === "string" && params.name.length > 0
            ? params.name
            : typeof params.dataIndex === "number"
              ? categories[params.dataIndex]
              : undefined;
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
        // Ignore teardown errors if DOM node was detached in tests.
      }
    };
  }, [dimensionLabel, valueLabel, categories, values, activeSelection]);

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
