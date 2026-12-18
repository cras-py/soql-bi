import { useEffect, useState } from "react";
import { DataFieldsPane } from "./DataFieldsPane";
import { VisualCard } from "./VisualCard";
import {
  VisualInspectorPane,
  type ActiveBarWell,
} from "./VisualInspectorPane";
import type {
  DatasetColumn,
  DatasetSummary,
  FieldRef,
  GridLayout,
  Report,
  Visual,
  VisualConfig,
  VisualInput,
} from "../lib/ipc";
import {
  convertVisualKind,
  fieldRefMatches,
  isNumericDuckDbType,
} from "../lib/visualFields";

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
  ) => Promise<Visual>;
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
  const [selectedVisualId, setSelectedVisualId] = useState<string | null>(
    reports[0]?.pages[0]?.visuals[0]?.id ?? null,
  );
  const [activeBarWell, setActiveBarWell] =
    useState<ActiveBarWell>("dimension");
  const [newReportName, setNewReportName] = useState("Sales Overview");
  const [error, setError] = useState<string | null>(null);

  const activeReport =
    reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;
  const activePage =
    activeReport?.pages.find((p) => p.id === selectedPageId) ??
    activeReport?.pages[0] ??
    null;
  const selectedVisual =
    activePage?.visuals.find((v) => v.id === selectedVisualId) ?? null;

  useEffect(() => {
    if (activeReport && activeReport.id !== selectedReportId) {
      setSelectedReportId(activeReport.id);
    }
    if (activePage && activePage.id !== selectedPageId) {
      setSelectedPageId(activePage.id);
    }
  }, [activeReport, activePage, selectedReportId, selectedPageId]);

  const runGuarded = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await onCreateReport(newReportName);
      setSelectedReportId(created.id);
      setSelectedPageId(created.pages[0]?.id ?? "");
      setSelectedVisualId(null);
      setNewReportName(`Report ${reports.length + 2}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    await runGuarded(async () => {
      await onDeleteReport(reportId);
      setSelectedVisualId(null);
    });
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
      setSelectedVisualId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeletePage = async (reportId: string, pageId: string) => {
    await runGuarded(async () => {
      await onDeletePage(reportId, pageId);
      if (selectedPageId === pageId) {
        setSelectedVisualId(null);
      }
    });
  };

  const handleAddVisual = async (
    kind: "barChart" | "table",
    initialConfig?: VisualConfig,
    initialTitle?: string,
  ) => {
    if (!activeReport || !activePage) return;
    await runGuarded(async () => {
      const count = activePage.visuals.length + 1;
      const config: VisualConfig =
        initialConfig ??
        (kind === "barChart"
          ? {
              kind: "barChart",
              dimension: null,
              valueField: null,
              aggregation: "sum",
              sortDirection: "desc",
              limit: 25,
            }
          : {
              kind: "table",
              columns: [],
              sortBy: null,
              sortDirection: "desc",
              pageSize: 50,
            });
      const created = await onSaveVisual(activeReport.id, activePage.id, {
        id: null,
        title:
          initialTitle ??
          (kind === "barChart" ? `Bar Chart ${count}` : `Table ${count}`),
        layout: { colSpan: 6, rowSpan: 1 },
        config,
      });
      setSelectedVisualId(created.id);
    });
  };

  const handleUpdateSelectedVisual = async (patch: {
    title?: string;
    layout?: GridLayout;
    config?: VisualConfig;
  }) => {
    if (!activeReport || !activePage || !selectedVisual) return;
    await runGuarded(async () => {
      await onSaveVisual(activeReport.id, activePage.id, {
        id: selectedVisual.id,
        title: patch.title ?? selectedVisual.title,
        layout: patch.layout ?? selectedVisual.layout,
        config: patch.config ?? selectedVisual.config,
      });
    });
  };

  const handlePickVisualKind = async (kind: "barChart" | "table") => {
    if (!selectedVisual) {
      await handleAddVisual(kind);
      return;
    }
    if (selectedVisual.config.kind === kind) return;
    const converted = convertVisualKind(selectedVisual, kind, datasets);
    await handleUpdateSelectedVisual({ config: converted });
  };

  const handleAssignBarWell = async (
    well: "dimension" | "valueField",
    field: FieldRef,
    col: DatasetColumn,
  ) => {
    if (!selectedVisual || selectedVisual.config.kind !== "barChart") return;
    const isNum = isNumericDuckDbType(col.duckdbType);
    const barConfig = selectedVisual.config;
    const nextConfig: VisualConfig =
      well === "dimension"
        ? { ...barConfig, dimension: field }
        : {
            ...barConfig,
            valueField: field,
            aggregation: isNum
              ? barConfig.aggregation === "count"
                ? "sum"
                : barConfig.aggregation
              : "count",
          };
    setActiveBarWell(well === "dimension" ? "valueField" : "dimension");
    await handleUpdateSelectedVisual({ config: nextConfig });
  };

  const handleQuickAssignField = async (
    field: FieldRef,
    col: DatasetColumn,
  ) => {
    const isNum = isNumericDuckDbType(col.duckdbType);

    // No Visual selected -> create a new Bar Chart Visual pre-bound with this field
    if (!selectedVisual) {
      const config: VisualConfig = {
        kind: "barChart",
        dimension: isNum ? null : field,
        valueField: isNum ? field : null,
        aggregation: isNum ? "sum" : "count",
        sortDirection: "desc",
        limit: 25,
      };
      setActiveBarWell(isNum ? "dimension" : "valueField");
      await handleAddVisual("barChart", config);
      return;
    }

    if (selectedVisual.config.kind === "barChart") {
      const barConfig = selectedVisual.config;
      let targetWell: ActiveBarWell = activeBarWell;
      if (!barConfig.dimension && !isNum) {
        targetWell = "dimension";
      } else if (!barConfig.valueField && isNum) {
        targetWell = "valueField";
      }
      await handleAssignBarWell(targetWell, field, col);
    }
  };

  const handleToggleTableColumn = async (field: FieldRef) => {
    if (!selectedVisual || selectedVisual.config.kind !== "table") return;
    const tableConfig = selectedVisual.config;
    const exists = tableConfig.columns.some((c) => fieldRefMatches(c, field));
    const nextColumns = exists
      ? tableConfig.columns.filter((c) => !fieldRefMatches(c, field))
      : [...tableConfig.columns, field];
    const nextSortBy =
      exists && fieldRefMatches(tableConfig.sortBy, field)
        ? null
        : tableConfig.sortBy;
    await handleUpdateSelectedVisual({
      config: {
        ...tableConfig,
        columns: nextColumns,
        sortBy: nextSortBy,
      },
    });
  };

  const handleDeleteVisual = async (visualId: string) => {
    if (!activeReport || !activePage) return;
    await runGuarded(async () => {
      await onDeleteVisual(activeReport.id, activePage.id, visualId);
      if (selectedVisualId === visualId) {
        setSelectedVisualId(null);
      }
    });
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
    await runGuarded(async () => {
      await onSaveVisual(activeReport.id, activePage.id, {
        id: visual.id,
        title: visual.title,
        layout: nextLayout,
        config: visual.config,
      });
    });
  };

  const handleSortTableVisual = async (visual: Visual, field: FieldRef) => {
    if (!activeReport || !activePage || visual.config.kind !== "table") return;
    const tableConfig = visual.config;
    const isSameCol = fieldRefMatches(tableConfig.sortBy, field);
    const nextDirection =
      isSameCol && tableConfig.sortDirection === "desc" ? "asc" : "desc";
    await runGuarded(async () => {
      await onSaveVisual(activeReport.id, activePage.id, {
        id: visual.id,
        title: visual.title,
        layout: visual.layout,
        config: {
          ...tableConfig,
          sortBy: field,
          sortDirection: nextDirection,
        },
      });
    });
  };

  if (!activeReport) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Create Your First Report
          </h2>
          <p className="max-w-md text-xs text-slate-400">
            Build interactive Table and Bar Chart Visuals combining fields
            across your Data Model Relationships on snap-to-grid Pages.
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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/40 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div
            role="group"
            aria-label="Reports"
            className="flex items-center gap-1 rounded-md border border-slate-800 bg-slate-950/70 p-0.5"
          >
            {reports.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setSelectedReportId(r.id);
                  setSelectedPageId(r.pages[0]?.id ?? "");
                  setSelectedVisualId(r.pages[0]?.visuals[0]?.id ?? null);
                }}
                className={`rounded px-2.5 py-1 font-medium transition ${
                  r.id === activeReport.id
                    ? "bg-sky-600 text-white"
                    : "text-slate-300 hover:bg-slate-800"
                }`}
              >
                {r.name}
              </button>
            ))}
          </div>

          <form
            onSubmit={handleCreateReport}
            className="flex items-center gap-1"
          >
            <input
              aria-label="New Report Name"
              type="text"
              value={newReportName}
              onChange={(e) => setNewReportName(e.target.value)}
              placeholder="New report name"
              className="w-32 rounded-md border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-200"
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
            onClick={() => void handleAddVisual("barChart")}
            className="rounded-md bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Bar Chart Visual
          </button>
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() => void handleAddVisual("table")}
            className="rounded-md border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Table Visual
          </button>
        </div>
      </div>

      {/* 3-Pane Power BI Studio: Canvas + Visualizations/Wells + Data Fields */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center: Page Canvas + Page Strip */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setSelectedVisualId(null);
              }
            }}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5"
          >
            {error && (
              <div
                role="alert"
                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </div>
            )}

            {activePage && activePage.visuals.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/20 p-10 text-center">
                <p className="text-sm font-medium text-slate-300">
                  {activePage.name} is empty
                </p>
                <p className="mt-1 max-w-md text-xs text-slate-500">
                  {datasets.length === 0
                    ? "Load at least one Dataset in the Queries view first, then build Visuals here."
                    : "Click + Bar Chart Visual, + Table Visual, or pick any field from the Data pane on the right to start building."}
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
                      selected={visual.id === selectedVisual?.id}
                      dataVersion={dataVersion}
                      onSelect={setSelectedVisualId}
                      onMove={(from, to) => void handleMoveVisual(from, to)}
                      onResize={(v, layout) =>
                        void handleResizeVisual(v, layout)
                      }
                      onSortTable={(v, field) =>
                        void handleSortTableVisual(v, field)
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
                    onClick={() => {
                      setSelectedPageId(page.id);
                      setSelectedVisualId(page.visuals[0]?.id ?? null);
                    }}
                    className="font-medium"
                  >
                    {page.name}
                  </button>
                  {activeReport.pages.length > 1 && (
                    <button
                      type="button"
                      title={`Delete ${page.name}`}
                      aria-label={`Delete ${page.name}`}
                      onClick={() =>
                        void handleDeletePage(activeReport.id, page.id)
                      }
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

        {/* Middle-Right: Visualizations Gallery & Field Wells */}
        <VisualInspectorPane
          key={selectedVisual?.id ?? "none"}
          visual={selectedVisual}
          datasets={datasets}
          activeBarWell={activeBarWell}
          onSelectBarWell={setActiveBarWell}
          onPickVisualKind={(kind) => void handlePickVisualKind(kind)}
          onUpdateVisual={(patch) => void handleUpdateSelectedVisual(patch)}
        />

        {/* Far-Right: Expandable Data Model Fields Tree */}
        <DataFieldsPane
          datasets={datasets}
          selectedVisual={selectedVisual}
          onQuickAssignField={(field, col) =>
            void handleQuickAssignField(field, col)
          }
          onAssignBarWell={(well, field, col) =>
            void handleAssignBarWell(well, field, col)
          }
          onToggleTableColumn={(field) => void handleToggleTableColumn(field)}
        />
      </div>
    </div>
  );
}
