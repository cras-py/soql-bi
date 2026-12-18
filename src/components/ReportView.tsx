import { useEffect, useState } from "react";
import { VisualCard } from "./VisualCard";
import { VisualConfigForm } from "./VisualConfigForm";
import type {
  DatasetSummary,
  GridLayout,
  Report,
  Visual,
  VisualInput,
} from "../lib/ipc";

interface ReportViewProps {
  reports: Report[];
  datasets: DatasetSummary[];
  dataVersion: number;
  onCreateReport: (name: string) => Promise<Report>;
  onDeleteReport: (reportId: string) => Promise<void>;
  onCreatePage: (reportId: string, name: string) => Promise<string>;
  onDeletePage: (reportId: string, pageId: string) => Promise<void>;
  onSaveVisual: (
    reportId: string,
    pageId: string,
    visual: VisualInput,
  ) => Promise<void>;
  onDeleteVisual: (
    reportId: string,
    pageId: string,
    visualId: string,
  ) => Promise<void>;
  onReorderVisuals: (
    reportId: string,
    pageId: string,
    visualIds: string[],
  ) => Promise<void>;
}

export function ReportView({
  reports,
  datasets,
  dataVersion,
  onCreateReport,
  onDeleteReport,
  onCreatePage,
  onDeletePage,
  onSaveVisual,
  onDeleteVisual,
  onReorderVisuals,
}: ReportViewProps) {
  const [selectedReportId, setSelectedReportId] = useState<string>(
    reports[0]?.id ?? "",
  );
  const [selectedPageId, setSelectedPageId] = useState<string>(
    reports[0]?.pages[0]?.id ?? "",
  );
  const [newReportName, setNewReportName] = useState("Sales Overview");
  const [formState, setFormState] = useState<{
    open: boolean;
    kind: "table" | "barChart";
    editing: Visual | null;
  }>({ open: false, kind: "barChart", editing: null });
  const [error, setError] = useState<string | null>(null);

  const activeReport =
    reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;
  const activePage =
    activeReport?.pages.find((p) => p.id === selectedPageId) ??
    activeReport?.pages[0] ??
    null;

  useEffect(() => {
    if (activeReport && activeReport.id !== selectedReportId) {
      setSelectedReportId(activeReport.id);
    }
    if (activePage && activePage.id !== selectedPageId) {
      setSelectedPageId(activePage.id);
    }
  }, [activeReport, activePage, selectedReportId, selectedPageId]);

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await onCreateReport(newReportName);
      setSelectedReportId(created.id);
      setSelectedPageId(created.pages[0]?.id ?? "");
      setNewReportName(`Report ${reports.length + 2}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddPage = async () => {
    if (!activeReport) return;
    setError(null);
    try {
      const pageId = await onCreatePage(
        activeReport.id,
        `Page ${activeReport.pages.length + 1}`,
      );
      setSelectedPageId(pageId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runGuarded = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    await runGuarded(() => onDeleteReport(reportId));
  };

  const handleDeletePage = async (reportId: string, pageId: string) => {
    await runGuarded(() => onDeletePage(reportId, pageId));
  };

  const handleDeleteVisual = async (visualId: string) => {
    if (!activeReport || !activePage) return;
    await runGuarded(() =>
      onDeleteVisual(activeReport.id, activePage.id, visualId),
    );
  };

  const handleMoveVisual = async (fromIdx: number, toIdx: number) => {
    if (!activeReport || !activePage) return;
    const ids = activePage.visuals.map((v) => v.id);
    if (toIdx < 0 || toIdx >= ids.length) return;
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    await runGuarded(() =>
      onReorderVisuals(activeReport.id, activePage.id, ids),
    );
  };

  const handleResizeVisual = async (visual: Visual, nextLayout: GridLayout) => {
    if (!activeReport || !activePage) return;
    await runGuarded(() =>
      onSaveVisual(activeReport.id, activePage.id, {
        id: visual.id,
        title: visual.title,
        layout: nextLayout,
        config: visual.config,
      }),
    );
  };

  const handleSortTableVisual = async (visual: Visual, columnName: string) => {
    if (!activeReport || !activePage || visual.config.kind !== "table") return;
    const tableConfig = visual.config;
    const isSameCol =
      tableConfig.sortBy?.toLowerCase() === columnName.toLowerCase();
    const nextDirection =
      isSameCol && tableConfig.sortDirection === "desc" ? "asc" : "desc";
    await runGuarded(() =>
      onSaveVisual(activeReport.id, activePage.id, {
        id: visual.id,
        title: visual.title,
        layout: visual.layout,
        config: {
          ...tableConfig,
          sortBy: columnName,
          sortDirection: nextDirection,
        },
      }),
    );
  };

  if (!activeReport) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Create Your First Report
          </h2>
          <p className="max-w-md text-xs text-slate-400">
            Arrange Table and Bar Chart Visuals on snap-to-grid Pages backed
            directly by your local DuckDB Datasets.
          </p>
        </div>
        <form
          onSubmit={handleCreateReport}
          className="flex items-center gap-2"
        >
          <input
            aria-label="New Report Name"
            type="text"
            value={newReportName}
            onChange={(e) => setNewReportName(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
          />
          <button
            type="submit"
            className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
          >
            Create Report
          </button>
        </form>
        {error && (
          <p role="alert" className="text-xs text-rose-300">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Report & Visual toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/40 px-5 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Active Report"
            value={activeReport.id}
            onChange={(e) => {
              const next = reports.find((r) => r.id === e.target.value);
              if (next) {
                setSelectedReportId(next.id);
                setSelectedPageId(next.pages[0]?.id ?? "");
              }
            }}
            className="appearance-none rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-2.5 pr-7 font-medium text-slate-100"
          >
            {reports.map((r) => (
              <option
                key={r.id}
                value={r.id}
                className="bg-slate-950 text-slate-100"
              >
                {r.name}
              </option>
            ))}
          </select>

          <form onSubmit={handleCreateReport} className="flex items-center gap-1">
            <input
              aria-label="New Report Name"
              type="text"
              value={newReportName}
              onChange={(e) => setNewReportName(e.target.value)}
              placeholder="New report name"
              className="w-36 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-200"
            />
            <button
              type="submit"
              className="rounded-md border border-slate-700 px-2.5 py-1 text-slate-200 hover:bg-slate-800"
            >
              + Report
            </button>
          </form>

          <button
            type="button"
            onClick={() => void handleDeleteReport(activeReport.id)}
            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-rose-200 hover:bg-rose-500/20"
          >
            Delete Report
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() =>
              setFormState({ open: true, kind: "barChart", editing: null })
            }
            className="rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Bar Chart Visual
          </button>
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() =>
              setFormState({ open: true, kind: "table", editing: null })
            }
            className="rounded-md border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Table Visual
          </button>
        </div>
      </div>

      {/* Page Canvas */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </div>
        )}

        {formState.open && activePage && (
          <VisualConfigForm
            key={
              formState.editing
                ? `edit-${formState.editing.id}`
                : `new-${formState.kind}`
            }
            datasets={datasets}
            initialKind={formState.kind}
            editingVisual={formState.editing}
            onSave={async (input) => {
              await onSaveVisual(activeReport.id, activePage.id, input);
              setFormState({ open: false, kind: "barChart", editing: null });
            }}
            onCancel={() =>
              setFormState({ open: false, kind: "barChart", editing: null })
            }
          />
        )}

        {activePage && activePage.visuals.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/20 p-10 text-center">
            <p className="text-sm font-medium text-slate-300">
              {activePage.name} is empty
            </p>
            <p className="mt-1 max-w-md text-xs text-slate-500">
              {datasets.length === 0
                ? "Load at least one Dataset in the Queries view first, then add Table or Bar Chart Visuals here."
                : "Click + Bar Chart Visual or + Table Visual above to place live DuckDB-backed Visuals on this snap-to-grid Page."}
            </p>
          </div>
        ) : (
          activePage && (
            <div className="grid grid-cols-12 grid-flow-dense auto-rows-[20rem] gap-4">
              {activePage.visuals.map((visual, idx) => (
                <VisualCard
                  key={visual.id}
                  reportId={activeReport.id}
                  pageId={activePage.id}
                  visual={visual}
                  index={idx}
                  totalCount={activePage.visuals.length}
                  dataVersion={dataVersion}
                  onMove={(from, to) => void handleMoveVisual(from, to)}
                  onResize={(v, layout) => void handleResizeVisual(v, layout)}
                  onSortTable={(v, col) => void handleSortTableVisual(v, col)}
                  onEdit={(v) =>
                    setFormState({
                      open: true,
                      kind: v.config.kind,
                      editing: v,
                    })
                  }
                  onDelete={(vid) => void handleDeleteVisual(vid)}
                />
              ))}
            </div>
          )
        )}
      </div>

      {/* Report Page Strip */}
      <footer className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-slate-800 bg-slate-900/60 px-4 py-2 text-xs">
        {activeReport.pages.map((page) => {
          const isSelected = page.id === activePage?.id;
          return (
            <div
              key={page.id}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 ${
                isSelected
                  ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                  : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
              }`}
            >
              <button
                type="button"
                onClick={() => setSelectedPageId(page.id)}
                className="font-medium"
              >
                {page.name}
              </button>
              {activeReport.pages.length > 1 && (
                <button
                  type="button"
                  title={`Delete ${page.name}`}
                  aria-label={`Delete ${page.name}`}
                  onClick={() => void handleDeletePage(activeReport.id, page.id)}
                  className="ml-1 text-slate-400 hover:text-rose-300"
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => void handleAddPage()}
          className="rounded-md border border-dashed border-slate-700 px-2.5 py-1 text-slate-300 hover:border-slate-500 hover:text-slate-100"
        >
          + Page
        </button>
      </footer>
    </div>
  );
}
