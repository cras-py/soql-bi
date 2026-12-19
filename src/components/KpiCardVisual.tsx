import type { NumberFormat } from "../lib/ipc";
import { formatMeasureNumber } from "../lib/visualFields";

interface KpiCardVisualProps {
  valueLabel: string;
  value: number | null;
  recordCount: number;
  format: NumberFormat;
  decimals: number | null;
  prefix: string | null;
  suffix: string | null;
}

export function KpiCardVisual({
  valueLabel,
  value,
  recordCount,
  format,
  decimals,
  prefix,
  suffix,
}: KpiCardVisualProps) {
  const formatted = formatMeasureNumber(value, format, decimals, prefix, suffix);

  return (
    <div
      data-testid="kpi-card-visual"
      className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center"
    >
      <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
        {valueLabel}
      </span>
      <p className="font-mono text-4xl font-bold tracking-tight text-sky-300 tabular-nums">
        {formatted}
      </p>
      <span className="text-[11px] text-slate-500">
        {recordCount.toLocaleString()} {recordCount === 1 ? "record" : "records"}
      </span>
    </div>
  );
}
