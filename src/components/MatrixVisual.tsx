import type { FieldRef, MatrixRow, MatrixValueSpec } from "../lib/ipc";
import {
  fieldRefMatchesWithGranularity,
  formatMeasureNumber,
} from "../lib/visualFields";

interface MatrixVisualProps {
  rowFields: FieldRef[];
  columnFields: FieldRef[];
  rowLabels: string[];
  columnLabels: string[];
  valueSpecs: MatrixValueSpec[];
  columnKeys: string[][];
  rows: MatrixRow[];
  columnTotals: Array<Array<number | null>>;
  grandTotals: Array<number | null>;
  totalRowGroups: number;
  totalColumnGroups: number;
  showRowTotals: boolean;
  showColumnTotals: boolean;
  activeSelection?: { field: FieldRef; value: string | null } | null;
  onCellFilterClick?: (field: FieldRef, value: string | null) => void;
  onCellContextMenu?: (
    field: FieldRef,
    value: string | null,
    clientX: number,
    clientY: number,
  ) => boolean;
}

function formatMatrixValue(
  value: number | null | undefined,
  spec?: MatrixValueSpec,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  if (spec?.numberFormat && spec.numberFormat !== "auto") {
    return formatMeasureNumber(value, spec.numberFormat, spec.decimals ?? null);
  }
  return formatMeasureNumber(
    value,
    "number",
    spec?.decimals ?? (Number.isInteger(value) ? 0 : 2),
  );
}

export function MatrixVisual({
  rowFields,
  columnFields,
  rowLabels,
  columnLabels,
  valueSpecs,
  columnKeys,
  rows,
  columnTotals,
  grandTotals,
  totalRowGroups,
  totalColumnGroups,
  showRowTotals,
  showColumnTotals,
  activeSelection = null,
  onCellFilterClick,
  onCellContextMenu,
}: MatrixVisualProps) {
  const hasRowFields = rowLabels.length > 0;
  const hasColFields = columnKeys.length > 0;
  const multiValue = valueSpecs.length > 1;
  const displayRowTotals = showRowTotals && hasColFields;
  const displayColumnTotals = showColumnTotals && hasRowFields;
  const effectiveColSlots = hasColFields ? columnKeys.length : 1;

  const isSelectedHeader = (field: FieldRef | undefined, rawKey: string) => {
    if (!activeSelection || !field) return false;
    const normalized = rawKey === "(Blank)" ? null : rawKey;
    return (
      fieldRefMatchesWithGranularity(activeSelection.field, field) &&
      activeSelection.value === normalized
    );
  };

  if (rows.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-xs text-slate-400">
        No rows returned for Matrix.
      </div>
    );
  }

  return (
    <div
      data-testid="matrix-visual"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-900">
            <tr className="border-b border-slate-800">
              {hasRowFields ? (
                rowLabels.map((label, rIdx) => (
                  <th
                    key={`rh-${rIdx}`}
                    rowSpan={hasColFields && multiValue ? 2 : 1}
                    className="whitespace-nowrap border-r border-slate-800 bg-slate-900 px-3 py-2 font-semibold text-slate-200"
                  >
                    {label}
                  </th>
                ))
              ) : (
                <th
                  rowSpan={hasColFields && multiValue ? 2 : 1}
                  className="whitespace-nowrap border-r border-slate-800 bg-slate-900 px-3 py-2 font-semibold text-slate-400"
                >
                  Measure
                </th>
              )}

              {hasColFields
                ? columnKeys.map((cKey, cIdx) => {
                    const label = cKey.join(" · ");
                    const primaryColField = columnFields[0];
                    const selected = isSelectedHeader(primaryColField, cKey[0]);
                    return (
                      <th
                        key={`ch-${cIdx}`}
                        colSpan={valueSpecs.length}
                        onClick={(e) => {
                          if (!onCellFilterClick || !primaryColField) return;
                          e.stopPropagation();
                          onCellFilterClick(
                            primaryColField,
                            cKey[0] === "(Blank)" ? null : cKey[0],
                          );
                        }}
                        onContextMenu={(e) => {
                          if (!onCellContextMenu || !primaryColField) return;
                          const handled = onCellContextMenu(
                            primaryColField,
                            cKey[0] === "(Blank)" ? null : cKey[0],
                            e.clientX,
                            e.clientY,
                          );
                          if (handled) {
                            e.preventDefault();
                            e.stopPropagation();
                          }
                        }}
                        title={
                          onCellFilterClick && primaryColField
                            ? `Click to cross-filter by ${columnLabels[0]} = ${cKey[0]}`
                            : undefined
                        }
                        className={`whitespace-nowrap border-r border-slate-800 px-3 py-2 text-right font-semibold last:border-r-0 ${
                          onCellFilterClick && primaryColField
                            ? "cursor-pointer hover:bg-sky-500/15"
                            : ""
                        } ${
                          selected
                            ? "bg-sky-500/25 text-sky-200"
                            : "text-slate-200"
                        }`}
                      >
                        {label}
                      </th>
                    );
                  })
                : valueSpecs.map((spec, vIdx) => (
                    <th
                      key={`vh-${vIdx}`}
                      className="whitespace-nowrap border-r border-slate-800 px-3 py-2 text-right font-semibold text-slate-200 last:border-r-0"
                    >
                      {spec.label}
                    </th>
                  ))}

              {displayRowTotals && (
                <th
                  colSpan={valueSpecs.length}
                  className="whitespace-nowrap border-l border-slate-700 bg-slate-900/90 px-3 py-2 text-right font-semibold text-sky-300"
                >
                  Total
                </th>
              )}
            </tr>

            {hasColFields && multiValue && (
              <tr className="border-b border-slate-800 bg-slate-900/80 text-[10px] text-slate-400">
                {columnKeys.map((_, cIdx) =>
                  valueSpecs.map((spec, vIdx) => (
                    <th
                      key={`sub-${cIdx}-${vIdx}`}
                      className="whitespace-nowrap border-r border-slate-800/70 px-3 py-1 text-right font-medium"
                    >
                      {spec.label}
                    </th>
                  )),
                )}
                {displayRowTotals &&
                  valueSpecs.map((spec, vIdx) => (
                    <th
                      key={`sub-tot-${vIdx}`}
                      className="whitespace-nowrap border-l border-slate-700/70 px-3 py-1 text-right font-medium text-sky-300/80"
                    >
                      {spec.label}
                    </th>
                  ))}
              </tr>
            )}
          </thead>

          <tbody className="divide-y divide-slate-800/60">
            {rows.map((row, rIdx) => {
              const rowSelected = row.rowKeys.some((rk, kIdx) =>
                isSelectedHeader(rowFields[kIdx], rk),
              );
              return (
                <tr
                  key={`mr-${rIdx}`}
                  className={
                    rowSelected
                      ? "bg-sky-500/10 hover:bg-sky-500/15"
                      : "hover:bg-slate-800/40"
                  }
                >
                  {hasRowFields ? (
                    row.rowKeys.map((rk, kIdx) => {
                      const rf = rowFields[kIdx];
                      const selected = isSelectedHeader(rf, rk);
                      return (
                        <td
                          key={`rk-${rIdx}-${kIdx}`}
                          onClick={(e) => {
                            if (!onCellFilterClick || !rf) return;
                            e.stopPropagation();
                            onCellFilterClick(
                              rf,
                              rk === "(Blank)" ? null : rk,
                            );
                          }}
                          onContextMenu={(e) => {
                            if (!onCellContextMenu || !rf) return;
                            const handled = onCellContextMenu(
                              rf,
                              rk === "(Blank)" ? null : rk,
                              e.clientX,
                              e.clientY,
                            );
                            if (handled) {
                              e.preventDefault();
                              e.stopPropagation();
                            }
                          }}
                          title={
                            onCellFilterClick && rf
                              ? `Click to cross-filter by ${rowLabels[kIdx]} = ${rk}`
                              : undefined
                          }
                          className={`whitespace-nowrap border-r border-slate-800/60 px-3 py-1.5 font-medium text-slate-200 ${
                            onCellFilterClick && rf
                              ? "cursor-pointer hover:bg-sky-500/15"
                              : ""
                          } ${
                            selected
                              ? "bg-sky-500/25 ring-1 ring-inset ring-sky-400/60"
                              : ""
                          }`}
                        >
                          {rk === "(Blank)" ? (
                            <span className="italic text-slate-500">
                              (Blank)
                            </span>
                          ) : (
                            rk
                          )}
                        </td>
                      );
                    })
                  ) : (
                    <td className="whitespace-nowrap border-r border-slate-800/60 px-3 py-1.5 font-medium text-slate-300">
                      All
                    </td>
                  )}

                  {Array.from({ length: effectiveColSlots }).map((_, cIdx) => {
                    const cellVals = row.cells[cIdx] ?? [];
                    return valueSpecs.map((spec, vIdx) => (
                      <td
                        key={`mc-${rIdx}-${cIdx}-${vIdx}`}
                        className="whitespace-nowrap border-r border-slate-800/40 px-3 py-1.5 text-right font-mono text-slate-200 tabular-nums last:border-r-0"
                      >
                        {formatMatrixValue(cellVals[vIdx], spec)}
                      </td>
                    ));
                  })}

                  {displayRowTotals &&
                    valueSpecs.map((spec, vIdx) => (
                      <td
                        key={`rt-${rIdx}-${vIdx}`}
                        className="whitespace-nowrap border-l border-slate-700 bg-slate-900/40 px-3 py-1.5 text-right font-mono font-semibold text-sky-200 tabular-nums"
                      >
                        {formatMatrixValue(row.rowTotals[vIdx], spec)}
                      </td>
                    ))}
                </tr>
              );
            })}
          </tbody>

          {displayColumnTotals && (
            <tfoot className="sticky bottom-0 z-10 border-t-2 border-slate-700 bg-slate-900 font-semibold">
              <tr>
                <td
                  colSpan={Math.max(rowLabels.length, 1)}
                  className="whitespace-nowrap border-r border-slate-800 px-3 py-2 text-sky-300"
                >
                  Total
                </td>
                {Array.from({ length: effectiveColSlots }).map((_, cIdx) => {
                  const colTot = columnTotals[cIdx] ?? [];
                  return valueSpecs.map((spec, vIdx) => (
                    <td
                      key={`ct-${cIdx}-${vIdx}`}
                      className="whitespace-nowrap border-r border-slate-800/50 px-3 py-2 text-right font-mono text-sky-200 tabular-nums last:border-r-0"
                    >
                      {formatMatrixValue(colTot[vIdx], spec)}
                    </td>
                  ));
                })}
                {displayRowTotals &&
                  valueSpecs.map((spec, vIdx) => (
                    <td
                      key={`gt-${vIdx}`}
                      className="whitespace-nowrap border-l border-slate-700 bg-slate-800/60 px-3 py-2 text-right font-mono font-bold text-sky-100 tabular-nums"
                    >
                      {formatMatrixValue(grandTotals[vIdx], spec)}
                    </td>
                  ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="flex items-center justify-between border-t border-slate-800 px-3 py-1.5 text-[11px] text-slate-400">
        <span>
          {rows.length.toLocaleString()}
          {totalRowGroups > rows.length
            ? ` of ${totalRowGroups.toLocaleString()}`
            : ""}{" "}
          {rows.length === 1 ? "row" : "rows"}
          {hasColFields
            ? ` × ${columnKeys.length}${totalColumnGroups > columnKeys.length ? ` of ${totalColumnGroups}` : ""} cols`
            : ""}
        </span>
        <span className="truncate text-[10px] text-slate-500">
          {valueSpecs.map((v) => v.label).join(" · ")}
        </span>
      </div>
    </div>
  );
}
