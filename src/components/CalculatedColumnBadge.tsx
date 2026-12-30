export function CalculatedColumnBadge({
  className = "",
}: {
  className?: string;
}) {
  return (
    <span
      title="Calculated Column"
      className={`inline-flex shrink-0 items-center justify-center rounded bg-cyan-500/20 px-1 font-mono text-[9px] font-semibold text-cyan-300 ${className}`.trim()}
    >
      fx
    </span>
  );
}
