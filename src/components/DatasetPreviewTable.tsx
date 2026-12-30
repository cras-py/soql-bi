import { useMemo } from "react";
import {
  createColumnHelper,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { CalculatedColumnBadge } from "./CalculatedColumnBadge";
import type { DatasetPreview } from "../lib/ipc";

interface DatasetPreviewTableProps {
  preview: DatasetPreview;
  loading: boolean;
  onPageChange: (nextOffset: number) => void;
}

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, unknown[]>();

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  return String(value);
}

export function DatasetPreviewTable({
  preview,
  loading,
  onPageChange,
}: DatasetPreviewTableProps) {
  const columns = useMemo(
    () =>
      preview.dataset.columns.map((col, idx) =>
        columnHelper.accessor((row) => row[idx], {
          id: `${idx}-${col.name}`,
          header: () => (
            <div className="flex flex-col gap-0.5">
              <span className="inline-flex items-center gap-1 font-medium text-slate-100">
                {col.isCalculated && <CalculatedColumnBadge />}
                {col.name}
              </span>
              <span className="font-mono text-[10px] font-normal text-sky-400">
                {col.duckdbType}
              </span>
            </div>
          ),
          cell: (info) => {
            const val = info.getValue();
            if (val === null || val === undefined) {
              return <span className="italic text-slate-500">NULL</span>;
            }
            return (
              <span className="font-mono text-xs text-slate-200">
                {formatCellValue(val)}
              </span>
            );
          },
        }),
      ),
    [preview.dataset.columns],
  );

  const table = useTable({
    features,
    data: preview.rows,
    columns,
  });

  const { rowCount } = preview.dataset;
  const startRow = rowCount === 0 ? 0 : preview.offset + 1;
  const endRow = Math.min(preview.offset + preview.rows.length, rowCount);
  const hasPrev = preview.offset > 0;
  const hasNext = preview.offset + preview.limit < rowCount;

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-800 bg-slate-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-100">
            {preview.dataset.name}
          </span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
            {rowCount.toLocaleString()} rows
          </span>
          <span className="text-slate-400">
            {preview.dataset.columns.length} columns
          </span>
        </div>

        <div className="flex items-center gap-2 text-slate-300">
          <span>
            Showing {startRow.toLocaleString()}–{endRow.toLocaleString()} of{" "}
            {rowCount.toLocaleString()}
          </span>
          <button
            type="button"
            disabled={!hasPrev || loading}
            onClick={() =>
              onPageChange(Math.max(0, preview.offset - preview.limit))
            }
            className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={!hasNext || loading}
            onClick={() => onPageChange(preview.offset + preview.limit)}
            className="rounded border border-slate-700 px-2 py-1 text-xs hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>

      {preview.dataset.columns.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-400">
          Query returned 0 columns.
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-slate-900">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr
                  key={headerGroup.id}
                  className="border-b border-slate-800"
                >
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      className="whitespace-nowrap border-r border-slate-800/70 px-3 py-2 align-top last:border-r-0"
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
                    colSpan={preview.dataset.columns.length}
                    className="px-4 py-8 text-center text-slate-400"
                  >
                    Query returned 0 rows.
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
      )}
    </div>
  );
}
