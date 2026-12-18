import { useMemo } from "react";
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import type {
  FieldRef,
  SortDirection,
  VisualTableColumn,
} from "../lib/ipc";

interface TableVisualProps {
  columns: VisualTableColumn[];
  rows: unknown[][];
  totalRows: number;
  offset: number;
  limit: number;
  sortBy: FieldRef | null;
  sortDirection: SortDirection;
  loading: boolean;
  onSortChange: (field: FieldRef) => void;
  onPageChange: (nextOffset: number) => void;
}

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, unknown[]>();

export function TableVisual({
  columns,
  rows,
  totalRows,
  offset,
  limit,
  sortBy,
  sortDirection,
  loading,
  onSortChange,
  onPageChange,
}: TableVisualProps) {
  const columnDefs = useMemo(
    () =>
      columns.map((col, idx) =>
        columnHelper.accessor((row) => row[idx], {
          id: `${idx}-${col.datasetId}-${col.column}`,
          header: () => {
            const isSorted =
              sortBy !== null &&
              sortBy.datasetId === col.datasetId &&
              sortBy.column.toLowerCase() === col.column.toLowerCase();
            return (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSortChange({
                    datasetId: col.datasetId,
                    column: col.column,
                  });
                }}
                className="inline-flex items-center gap-1 font-medium text-slate-200 hover:text-sky-300"
              >
                <span>{col.label}</span>
                {isSorted && (
                  <span className="text-[10px] text-sky-400">
                    {sortDirection === "asc" ? "▲" : "▼"}
                  </span>
                )}
              </button>
            );
          },
          cell: (info) => {
            const val = info.getValue();
            if (val === null || val === undefined) {
              return <span className="italic text-slate-500">NULL</span>;
            }
            return (
              <span className="font-mono text-xs text-slate-200">
                {String(val)}
              </span>
            );
          },
        }),
      ),
    [columns, sortBy, sortDirection, onSortChange],
  );

  const table = useTable({
    features,
    data: rows,
    columns: columnDefs,
  });

  const startRow = totalRows === 0 ? 0 : offset + 1;
  const endRow = Math.min(offset + rows.length, totalRows);
  const hasPrev = offset > 0;
  const hasNext = offset + limit < totalRows;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-900">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id} className="border-b border-slate-800">
                {hg.headers.map((header) => (
                  <th
                    key={header.id}
                    className="whitespace-nowrap border-r border-slate-800/60 px-3 py-2 last:border-r-0"
                  >
                    {header.isPlaceholder ? null : (
                      <table.FlexRender header={header} />
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td
                  colSpan={Math.max(columns.length, 1)}
                  className="px-4 py-6 text-center text-slate-400"
                >
                  No rows returned.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-800/40">
                  {row.getAllCells().map((cell) => (
                    <td
                      key={cell.id}
                      className="max-w-xs truncate whitespace-nowrap border-r border-slate-800/40 px-3 py-1.5 last:border-r-0"
                    >
                      <table.FlexRender cell={cell} />
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between border-t border-slate-800 px-3 py-1.5 text-[11px] text-slate-400">
        <span>
          {startRow.toLocaleString()}–{endRow.toLocaleString()} of{" "}
          {totalRows.toLocaleString()}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!hasPrev || loading}
            onClick={() => onPageChange(Math.max(0, offset - limit))}
            className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            Prev
          </button>
          <button
            type="button"
            disabled={!hasNext || loading}
            onClick={() => onPageChange(offset + limit)}
            className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
