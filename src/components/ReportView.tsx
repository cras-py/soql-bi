import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CrossFilterBar } from "./CrossFilterBar";
import { DataFieldsPane } from "./DataFieldsPane";
import { DrillThroughBanner } from "./DrillThroughBanner";
import { DrillThroughContextMenu } from "./DrillThroughContextMenu";
import { FiscalCalendarControl } from "./FiscalCalendarControl";
import { PageDrillThroughPopover } from "./PageDrillThroughPopover";
import { PageSlicerBar } from "./PageSlicerBar";
import { VisualCard } from "./VisualCard";
import { VisualInspectorPane } from "./VisualInspectorPane";
import {
  DEFAULT_FISCAL_CALENDAR,
  DEFAULT_MAX_ROWS,
  exportPagePdf,
  exportPagePng,
  exportPageXlsx,
  exportReportPdf,
  exportVisualCsv,
  exportVisualXlsx,
  pickExportCsvPath,
  pickExportPdfPath,
  pickExportPngPath,
  pickExportXlsxPath,
  queryVisual,
  type CrossFilter,
  type DatasetSummary,
  type DrillThroughFilter,
  type FieldRef,
  type FiscalCalendar,
  type GridLayout,
  type Measure,
  type Page,
  type PageSlicer,
  type Report,
  type ReportHistoryState,
  type SchemaDriftWarning,
  type SlicerInput,
  type Visual,
  type VisualConfig,
  type VisualData,
  type VisualFilter,
  type VisualInput,
  type VisualKind,
} from "../lib/ipc";
import {
  buildDrillThroughFilters,
  findEligibleDrillThroughTargets,
  formatDrillThroughFilterLabel,
  popDrillThroughStack,
  pushDrillThroughStack,
  reconcileDrillThroughStack,
  removeDrillThroughFilter,
  type DatumContext,
  type DrillThroughStackEntry,
} from "../lib/drillThrough";
import { isSlicerSelectionActive } from "../lib/slicerPresets";
import { renderOffscreenChartDataUrl } from "../lib/offscreenChartRenderer";
import {
  composePageSnapshot,
  computePageSnapshotLayout,
  SNAPSHOT_CARD_HEADER_HEIGHT,
  type VisualSnapshotSource,
} from "../lib/pageSnapshotCompositor";
import {
  assignFieldToVisualWell,
  assignMeasureToVisualWell,
  convertVisualKind,
  createDefaultVisualConfig,
  defaultActiveWellForConfig,
  fieldRefMatchesWithGranularity,
  getVisualKindMeta,
  isCrossFilterValidForVisual,
  isNumericDuckDbType,
  resolveFieldMeta,
  toggleTableColumn,
  toggleTableSort,
  type ActiveWell,
  type DatasetField,
} from "../lib/visualFields";

interface ReportViewProps {
  reports: Report[];
  reportHistory?: ReportHistoryState;
  datasets: DatasetSummary[];
  measures?: Measure[];
  warnings?: SchemaDriftWarning[];
  dataVersion: number;
  workbookSessionKey?: number;
  fiscalCalendar?: FiscalCalendar;
  onSaveFiscalCalendar?: (calendar: FiscalCalendar) => Promise<void>;
  pageFiltersByKey?: Record<string, CrossFilter[]>;
  onChangePageFilters?: (
    updater: (
      prev: Record<string, CrossFilter[]>,
    ) => Record<string, CrossFilter[]>,
  ) => void;
  onCreateReport: (name: string) => Promise<Report>;
  onRenameReport?: (reportId: string, name: string) => Promise<Report>;
  onDeleteReport: (reportId: string) => Promise<void>;
  onCreatePage: (reportId: string, name: string) => Promise<string>;
  onRenamePage?: (
    reportId: string,
    pageId: string,
    name: string,
  ) => Promise<Page>;
  onReorderPages?: (reportId: string, pageIds: string[]) => Promise<void>;
  onDeletePage: (reportId: string, pageId: string) => Promise<void>;
  onUpdatePageDrillThrough?: (
    reportId: string,
    pageId: string,
    drillThroughFields: FieldRef[],
    drillThroughKeepFilters: boolean,
  ) => Promise<void>;
  onSaveVisual: (
    reportId: string,
    pageId: string,
    visual: VisualInput,
  ) => Promise<Visual>;
  onDuplicateVisual?: (
    reportId: string,
    pageId: string,
    visualId: string,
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
  onSaveSlicer?: (
    reportId: string,
    pageId: string,
    slicer: SlicerInput,
  ) => Promise<PageSlicer>;
  onDeleteSlicer?: (
    reportId: string,
    pageId: string,
    slicerId: string,
  ) => Promise<void>;
  onClearPageSlicers?: (reportId: string, pageId: string) => Promise<void>;
  onUndoReport?: () => Promise<void>;
  onRedoReport?: () => Promise<void>;
  onNewMeasure?: (datasetId?: string) => void;
  onEditMeasure?: (measure: Measure) => void;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Boolean(target.closest(".cm-editor"));
}

function sanitizeExportFileName(raw: string, ext: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${cleaned || "Export"}.${ext}`;
}

function extractFileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

export function ReportView({
  reports,
  reportHistory,
  datasets,
  measures = [],
  warnings = [],
  dataVersion,
  workbookSessionKey = 0,
  fiscalCalendar = DEFAULT_FISCAL_CALENDAR,
  onSaveFiscalCalendar,
  pageFiltersByKey: controlledFilters,
  onChangePageFilters,
  onCreateReport,
  onRenameReport,
  onDeleteReport,
  onCreatePage,
  onRenamePage,
  onReorderPages,
  onDeletePage,
  onUpdatePageDrillThrough,
  onSaveVisual,
  onDuplicateVisual,
  onDeleteVisual,
  onReorderVisuals,
  onSaveSlicer,
  onDeleteSlicer,
  onClearPageSlicers,
  onUndoReport,
  onRedoReport,
  onNewMeasure,
  onEditMeasure,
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
  const [activeWell, setActiveWell] = useState<ActiveWell>("dimension");
  const [newReportName, setNewReportName] = useState("Sales Overview");
  const [renamingReportId, setRenamingReportId] = useState<string | null>(null);
  const [reportNameDraft, setReportNameDraft] = useState("");
  const reportRenameSettledRef = useRef(false);
  const [renamingPageId, setRenamingPageId] = useState<string | null>(null);
  const [pageNameDraft, setPageNameDraft] = useState("");
  const pageRenameSettledRef = useRef(false);
  const [dragVisualIdx, setDragVisualIdx] = useState<number | null>(null);
  const [dropVisualIdx, setDropVisualIdx] = useState<number | null>(null);
  const [dragPageIdx, setDragPageIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportingKind, setExportingKind] = useState<
    "data" | "png" | "pdf" | "reportPdf" | null
  >(null);
  const [reportExportProgress, setReportExportProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const exporting = exportingKind !== null;
  const snapshotSourcesRef = useRef<Map<string, VisualSnapshotSource>>(
    new Map(),
  );
  const [localFiltersByKey, setLocalFiltersByKey] = useState<
    Record<string, CrossFilter[]>
  >({});
  const [drillThroughStack, setDrillThroughStack] = useState<
    DrillThroughStackEntry[]
  >([]);
  const [drillThroughMenu, setDrillThroughMenu] = useState<{
    x: number;
    y: number;
    datum: DatumContext;
    datumLabel: string;
    targets: Page[];
  } | null>(null);

  const pageFiltersByKey = controlledFilters ?? localFiltersByKey;
  const updatePageFilters = onChangePageFilters ?? setLocalFiltersByKey;

  const resetDrillThroughState = useCallback(() => {
    setDrillThroughStack([]);
    setDrillThroughMenu(null);
  }, []);

  useEffect(() => {
    resetDrillThroughState();
  }, [workbookSessionKey, resetDrillThroughState]);

  const activeReport =
    reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;
  const activePage =
    activeReport?.pages.find((p) => p.id === selectedPageId) ??
    activeReport?.pages[0] ??
    null;
  const selectedVisual =
    activePage?.visuals.find((v) => v.id === selectedVisualId) ?? null;

  const pageFilterKey =
    activeReport && activePage ? `${activeReport.id}:${activePage.id}` : "";
  const activePageFilters = pageFilterKey
    ? (pageFiltersByKey[pageFilterKey] ?? []).filter((f) => {
        const sourceVisual = activePage?.visuals.find(
          (v) => v.id === f.sourceVisualId,
        );
        if (!sourceVisual) return false;
        if (resolveFieldMeta(datasets, f.field).missing) return false;
        return isCrossFilterValidForVisual(sourceVisual.config, f.field);
      })
    : [];

  const handleToggleCrossFilter = (nextFilter: CrossFilter) => {
    if (!pageFilterKey) return;
    updatePageFilters((prev) => {
      const current = prev[pageFilterKey] ?? [];
      const existing = current.find(
        (f) => f.sourceVisualId === nextFilter.sourceVisualId,
      );
      const isExactSame =
        existing !== undefined &&
        fieldRefMatchesWithGranularity(existing.field, nextFilter.field) &&
        existing.value === nextFilter.value;
      const updated = isExactSame
        ? current.filter((f) => f.sourceVisualId !== nextFilter.sourceVisualId)
        : [
            ...current.filter(
              (f) => f.sourceVisualId !== nextFilter.sourceVisualId,
            ),
            nextFilter,
          ];
      return { ...prev, [pageFilterKey]: updated };
    });
  };

  const handleRemoveCrossFilter = (sourceVisualId: string) => {
    if (!pageFilterKey) return;
    updatePageFilters((prev) => ({
      ...prev,
      [pageFilterKey]: (prev[pageFilterKey] ?? []).filter(
        (f) => f.sourceVisualId !== sourceVisualId,
      ),
    }));
  };

  const handleClearPageFilters = () => {
    if (!pageFilterKey) return;
    updatePageFilters((prev) => ({ ...prev, [pageFilterKey]: [] }));
  };

  // Keep a ref synced only when selectedVisual prop updates so rapid blur+click updates merge cleanly.
  const latestVisualRef = useRef<Visual | null>(selectedVisual);
  useEffect(() => {
    latestVisualRef.current = selectedVisual;
  }, [selectedVisual]);

  useEffect(() => {
    if (selectedVisual) {
      setActiveWell(defaultActiveWellForConfig(selectedVisual.config));
    }
  }, [selectedVisual?.id, selectedVisual?.config.kind]);

  const runGuarded = useCallback(async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  // Report-level Undo/Redo shortcuts (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y)
  // while skipping editable inputs, CodeMirror editors, and open modal dialogs.
  useEffect(() => {
    if (!onUndoReport && !onRedoReport) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (isEditableKeyboardTarget(event.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        if (onUndoReport && reportHistory?.canUndo) {
          event.preventDefault();
          void runGuarded(() => onUndoReport());
        }
      } else if (
        (key === "z" && event.shiftKey) ||
        (key === "y" && !event.shiftKey && event.ctrlKey && !event.metaKey)
      ) {
        if (onRedoReport && reportHistory?.canRedo) {
          event.preventDefault();
          void runGuarded(() => onRedoReport());
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    onUndoReport,
    onRedoReport,
    reportHistory?.canUndo,
    reportHistory?.canRedo,
    runGuarded,
  ]);

  const visualWarnings = warnings.filter(
    (w) =>
      w.targetKind === "visual" ||
      w.targetKind === "slicer" ||
      w.targetKind === "page",
  );
  const brokenMeasureIds = new Set(
    warnings.filter((w) => w.targetKind === "measure").map((w) => w.targetId),
  );
  const brokenSlicerIds = new Set(
    warnings.filter((w) => w.targetKind === "slicer").map((w) => w.targetId),
  );
  const activePageHasDrillThroughDrift = Boolean(
    activePage &&
      warnings.some(
        (w) => w.targetKind === "page" && w.targetId === activePage.id,
      ),
  );
  const activePageSlicers = activePage?.slicers ?? [];
  const activePageSlicersKey = JSON.stringify(activePageSlicers);
  const hasActivePageSlicers = activePageSlicers.some((s) =>
    isSlicerSelectionActive(s.selection),
  );

  const activeDrillThroughStack = useMemo(
    () =>
      reconcileDrillThroughStack(
        drillThroughStack,
        activeReport,
        activePage?.id ?? "",
      ),
    [drillThroughStack, activeReport, activePage?.id],
  );

  // Clear underlying stack state when reconciliation drops it so a later Undo cannot resurrect
  // a discarded drill-through session, and dismiss any stale context menu on Report/Page change.
  useEffect(() => {
    if (drillThroughStack.length > 0 && activeDrillThroughStack.length === 0) {
      setDrillThroughStack([]);
    }
  }, [drillThroughStack.length, activeDrillThroughStack.length]);

  useEffect(() => {
    setDrillThroughMenu(null);
  }, [activeReport?.id, activePage?.id]);

  const activeDrillThroughEntry =
    activeDrillThroughStack[activeDrillThroughStack.length - 1] ?? null;
  const activeDrillThroughFilters: DrillThroughFilter[] = useMemo(
    () =>
      activeDrillThroughEntry
        ? activeDrillThroughEntry.filters.map((entry) => entry.filter)
        : [],
    [activeDrillThroughEntry],
  );

  const handleTriggerDrillThrough = (datum: DatumContext, targetPage: Page) => {
    if (!activeReport || !activePage) return;
    const filters = buildDrillThroughFilters({
      datum,
      targetPage,
      sourcePageSlicers: activePageSlicers,
      sourceCrossFilters: activePageFilters,
      sourceDrillThroughFilters: activeDrillThroughFilters,
      datasets,
    });
    const nextStack = pushDrillThroughStack(activeDrillThroughStack, {
      sourceReportId: activeReport.id,
      sourcePageId: activePage.id,
      sourcePageName: activePage.name,
      targetPageId: targetPage.id,
      targetPageName: targetPage.name,
      filters,
    });
    setDrillThroughStack(nextStack);
    setDrillThroughMenu(null);
    setSelectedPageId(targetPage.id);
    setSelectedVisualId(targetPage.visuals[0]?.id ?? null);
  };

  const handleDatumContextMenu = (
    datum: DatumContext,
    clientX: number,
    clientY: number,
  ): boolean => {
    if (!activeReport || !activePage) return false;
    const targets = findEligibleDrillThroughTargets(
      activeReport,
      activePage.id,
      datum.field,
    );
    if (targets.length === 0) return false;
    const datumLabel = formatDrillThroughFilterLabel(
      {
        field: datum.field,
        condition: { kind: "datum", value: datum.value },
      },
      datasets,
    );
    setDrillThroughMenu({
      x: clientX,
      y: clientY,
      datum,
      datumLabel,
      targets,
    });
    return true;
  };

  const handleDrillThroughBack = () => {
    const { nextStack, returnPageId } = popDrillThroughStack(
      activeDrillThroughStack,
    );
    setDrillThroughStack(nextStack);
    setDrillThroughMenu(null);
    if (returnPageId && activeReport) {
      const targetPage = activeReport.pages.find((p) => p.id === returnPageId);
      setSelectedPageId(returnPageId);
      setSelectedVisualId(targetPage?.visuals[0]?.id ?? null);
    }
  };

  const handleRemoveDrillThroughFilter = (filterEntryId: string) => {
    setDrillThroughStack(
      removeDrillThroughFilter(activeDrillThroughStack, filterEntryId),
    );
  };

  const handleClearDrillThrough = resetDrillThroughState;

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
    await runGuarded(async () => {
      const created = await onCreateReport(newReportName);
      resetDrillThroughState();
      setSelectedReportId(created.id);
      setSelectedPageId(created.pages[0]?.id ?? "");
      setSelectedVisualId(null);
      setNewReportName(`Report ${reports.length + 2}`);
    });
  };

  const handleDeleteReport = async (reportId: string) => {
    await runGuarded(async () => {
      await onDeleteReport(reportId);
      resetDrillThroughState();
      updatePageFilters((prev) => {
        const next: Record<string, CrossFilter[]> = {};
        for (const [key, list] of Object.entries(prev)) {
          if (!key.startsWith(`${reportId}:`)) {
            next[key] = list;
          }
        }
        return next;
      });
      setSelectedVisualId(null);
    });
  };

  const handleStartRenameReport = (report: Report) => {
    reportRenameSettledRef.current = false;
    setRenamingReportId(report.id);
    setReportNameDraft(report.name);
  };

  const handleCancelRenameReport = () => {
    reportRenameSettledRef.current = true;
    setRenamingReportId(null);
  };

  const handleCommitRenameReport = async (report: Report) => {
    if (reportRenameSettledRef.current) return;
    reportRenameSettledRef.current = true;
    const clean = reportNameDraft.trim();
    setRenamingReportId(null);
    if (!clean || clean === report.name || !onRenameReport) return;
    await runGuarded(async () => {
      await onRenameReport(report.id, clean);
    });
  };

  const handleAddPage = async () => {
    if (!activeReport) return;
    await runGuarded(async () => {
      const pageId = await onCreatePage(
        activeReport.id,
        `Page ${activeReport.pages.length + 1}`,
      );
      resetDrillThroughState();
      setSelectedPageId(pageId);
      setSelectedVisualId(null);
    });
  };

  const handleStartRenamePage = (page: Page) => {
    pageRenameSettledRef.current = false;
    setRenamingPageId(page.id);
    setPageNameDraft(page.name);
  };

  const handleCancelRenamePage = () => {
    pageRenameSettledRef.current = true;
    setRenamingPageId(null);
  };

  const handleCommitRenamePage = async (page: Page) => {
    if (pageRenameSettledRef.current) return;
    pageRenameSettledRef.current = true;
    const clean = pageNameDraft.trim();
    setRenamingPageId(null);
    if (!activeReport || !clean || clean === page.name || !onRenamePage) return;
    await runGuarded(async () => {
      await onRenamePage(activeReport.id, page.id, clean);
    });
  };

  const handleMovePage = async (fromIdx: number, toIdx: number) => {
    if (!activeReport || !onReorderPages) return;
    const ids = activeReport.pages.map((p) => p.id);
    if (toIdx < 0 || toIdx >= ids.length || fromIdx === toIdx) return;
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    await runGuarded(() => onReorderPages(activeReport.id, ids));
  };

  const handleDuplicateVisual = async (visualId: string) => {
    if (!activeReport || !activePage || !onDuplicateVisual) return;
    await runGuarded(async () => {
      const copy = await onDuplicateVisual(
        activeReport.id,
        activePage.id,
        visualId,
      );
      setSelectedVisualId(copy.id);
    });
  };

  const handleDeletePage = async (reportId: string, pageId: string) => {
    await runGuarded(async () => {
      await onDeletePage(reportId, pageId);
      resetDrillThroughState();
      updatePageFilters((prev) => {
        const next = { ...prev };
        delete next[`${reportId}:${pageId}`];
        return next;
      });
      if (selectedPageId === pageId) {
        setSelectedVisualId(null);
      }
    });
  };

  const handleAddVisual = async (
    kind: VisualKind,
    initialConfig?: VisualConfig,
  ) => {
    if (!activeReport || !activePage) return;
    await runGuarded(async () => {
      const count = activePage.visuals.length + 1;
      const meta = getVisualKindMeta(kind);
      const config: VisualConfig =
        initialConfig ?? createDefaultVisualConfig(kind);
      const created = await onSaveVisual(activeReport.id, activePage.id, {
        id: null,
        title: `${meta.label} ${count}`,
        layout: meta.defaultLayout,
        config,
      });
      setSelectedVisualId(created.id);
      setActiveWell(defaultActiveWellForConfig(created.config));
    });
  };

  const handleUpdateSelectedVisual = async (patch: {
    title?: string;
    layout?: GridLayout;
    config?: VisualConfig;
    filters?: VisualFilter[];
  }) => {
    if (!activeReport || !activePage) return;
    const base = latestVisualRef.current;
    if (!base) return;
    const merged: Visual = {
      id: base.id,
      title: patch.title ?? base.title,
      layout: patch.layout ?? base.layout,
      config: patch.config ?? base.config,
      filters: patch.filters ?? base.filters ?? [],
    };
    latestVisualRef.current = merged;
    if (patch.config && pageFilterKey) {
      updatePageFilters((prev) => {
        const current = prev[pageFilterKey] ?? [];
        const own = current.find((f) => f.sourceVisualId === merged.id);
        if (!own) return prev;
        if (isCrossFilterValidForVisual(merged.config, own.field)) return prev;
        return {
          ...prev,
          [pageFilterKey]: current.filter(
            (f) => f.sourceVisualId !== merged.id,
          ),
        };
      });
    }
    await runGuarded(async () => {
      await onSaveVisual(activeReport.id, activePage.id, {
        id: merged.id,
        title: merged.title,
        layout: merged.layout,
        config: merged.config,
        filters: merged.filters,
      });
    });
  };

  const handlePickVisualKind = async (kind: VisualKind) => {
    const current = latestVisualRef.current;
    if (!current) {
      await handleAddVisual(kind);
      return;
    }
    if (current.config.kind === kind) return;
    const converted = convertVisualKind(current, kind, datasets);
    setActiveWell(defaultActiveWellForConfig(converted));
    await handleUpdateSelectedVisual({ config: converted });
  };

  const handleAssignWell = async (well: ActiveWell, target: DatasetField) => {
    const current = latestVisualRef.current;
    if (!current) return;
    const { config, nextWell } = assignFieldToVisualWell(
      current.config,
      well,
      target,
    );
    setActiveWell(nextWell);
    await handleUpdateSelectedVisual({ config });
  };

  const handleQuickAssignField = async (target: DatasetField) => {
    const current = latestVisualRef.current;
    const isNum = isNumericDuckDbType(target.column.duckdbType);

    // No Visual selected -> create a new Clustered Column Visual pre-bound with this field
    if (!current) {
      const config: VisualConfig = {
        kind: "clusteredColumn",
        dimension: isNum ? null : target.field,
        legend: null,
        values: isNum ? [{ field: target.field, aggregation: "sum" }] : [],
        sortBy: "value",
        sortDirection: "desc",
        limit: 25,
      };
      setActiveWell(isNum ? "dimension" : "values");
      await handleAddVisual("clusteredColumn", config);
      return;
    }

    await handleAssignWell(activeWell, target);
  };

  const handleAssignMeasureWell = async (
    well: ActiveWell,
    measure: Measure,
  ) => {
    const current = latestVisualRef.current;
    if (!current) return;
    const assigned = assignMeasureToVisualWell(current.config, well, measure);
    if (!assigned) return;
    setActiveWell(assigned.nextWell);
    await handleUpdateSelectedVisual({ config: assigned.config });
  };

  const handleQuickAssignMeasure = async (measure: Measure) => {
    const current = latestVisualRef.current;
    if (!current) {
      const config: VisualConfig = {
        kind: "kpiCard",
        valueField: null,
        measureId: measure.id,
        aggregation: "sum",
        format: "auto",
        decimals: null,
        prefix: null,
        suffix: null,
      };
      setActiveWell("valueField");
      await handleAddVisual("kpiCard", config);
      return;
    }
    await handleAssignMeasureWell(activeWell, measure);
  };

  const handleToggleTableColumn = async (field: FieldRef) => {
    const current = latestVisualRef.current;
    if (!current || current.config.kind !== "table") return;
    await handleUpdateSelectedVisual({
      config: toggleTableColumn(current.config, field),
    });
  };

  const handleDeleteVisual = async (visualId: string) => {
    if (!activeReport || !activePage) return;
    await runGuarded(async () => {
      await onDeleteVisual(activeReport.id, activePage.id, visualId);
      handleRemoveCrossFilter(visualId);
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
    const nextConfig = toggleTableSort(visual.config, field);
    await runGuarded(async () => {
      await onSaveVisual(activeReport.id, activePage.id, {
        id: visual.id,
        title: visual.title,
        layout: visual.layout,
        config: nextConfig,
      });
    });
  };

  const handleDeselectOnEmptyClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      setSelectedVisualId(null);
    }
  };

  const runExport = async (
    kind: "data" | "png" | "pdf" | "reportPdf",
    task: (reportId: string, pageId: string) => Promise<string | null>,
  ) => {
    if (!activeReport || !activePage || exporting) return;
    setError(null);
    setExportNotice(null);
    setExportingKind(kind);
    try {
      const notice = await task(activeReport.id, activePage.id);
      if (notice) setExportNotice(notice);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingKind(null);
      setReportExportProgress(null);
    }
  };

  const handleExportVisual = async (
    visual: Visual,
    format: "csv" | "xlsx",
  ) => {
    const rowCap = DEFAULT_MAX_ROWS.toLocaleString();
    await runExport("data", async (reportId, pageId) => {
      const defaultName = sanitizeExportFileName(visual.title, format);
      const path =
        format === "csv"
          ? await pickExportCsvPath(defaultName)
          : await pickExportXlsxPath(defaultName);
      if (!path) return null;

      const filtersForVisual = activePageFilters.filter(
        (f) => f.sourceVisualId !== visual.id,
      );
      const res =
        format === "csv"
          ? await exportVisualCsv(
              reportId,
              pageId,
              visual.id,
              path,
              filtersForVisual,
              activeDrillThroughFilters,
            )
          : await exportVisualXlsx(
              reportId,
              pageId,
              visual.id,
              path,
              filtersForVisual,
              activeDrillThroughFilters,
            );
      const fileLabel = extractFileName(res.path);
      const truncNote = res.truncated ? ` (capped at ${rowCap} rows)` : "";
      return `Exported ${res.rowsExported.toLocaleString()} rows from "${visual.title}" to ${fileLabel}${truncNote}.`;
    });
  };

  const handleExportPageXlsx = async () => {
    if (!activeReport || !activePage) return;
    const defaultName = sanitizeExportFileName(
      `${activeReport.name}_${activePage.name}`,
      "xlsx",
    );
    const rowCap = DEFAULT_MAX_ROWS.toLocaleString();
    await runExport("data", async (reportId, pageId) => {
      const path = await pickExportXlsxPath(defaultName);
      if (!path) return null;
      const res = await exportPageXlsx(
        reportId,
        pageId,
        path,
        activePageFilters,
        activeDrillThroughFilters,
      );
      const fileLabel = extractFileName(res.path);
      const truncNote = res.truncated
        ? ` (some Table Visuals capped at ${rowCap} rows)`
        : "";
      return `Exported ${res.rowsExported.toLocaleString()} rows across ${res.sheetCount} ${
        res.sheetCount === 1 ? "worksheet" : "worksheets"
      } to ${fileLabel}${truncNote}.`;
    });
  };

  const handleExportPageSnapshot = async (format: "png" | "pdf") => {
    if (!activeReport || !activePage) return;
    const reportName = activeReport.name;
    const pageName = activePage.name;
    const visuals = activePage.visuals;
    const slicersSnapshot = activePageSlicers;
    const filtersSnapshot = activePageFilters;
    const drillThroughSnapshot = activeDrillThroughFilters;
    const defaultName = sanitizeExportFileName(
      `${reportName}_${pageName}`,
      format,
    );

    // Capture live Visual data and ECharts images before opening the OS save dialog
    // so switching Pages while the dialog is open cannot clear or race the snapshot.
    const capturedSources = new Map<string, VisualSnapshotSource>();
    for (const [id, src] of snapshotSourcesRef.current.entries()) {
      const staticChartUrl = src.getChartDataUrl();
      capturedSources.set(id, {
        visual: src.visual,
        data: src.data,
        error: src.error ?? null,
        getChartDataUrl: () => staticChartUrl,
      });
    }

    await runExport(format, async () => {
      const path =
        format === "png"
          ? await pickExportPngPath(defaultName)
          : await pickExportPdfPath(defaultName);
      if (!path) return null;

      const snapshot = await composePageSnapshot({
        reportName,
        pageName,
        visuals,
        sources: capturedSources,
        slicers: slicersSnapshot,
        crossFilters: filtersSnapshot,
        drillThroughFilters: drillThroughSnapshot,
        datasets,
        measures,
        format: format === "png" ? "png" : "jpeg",
      });

      const res =
        format === "png"
          ? await exportPagePng(snapshot.dataUrl, path)
          : await exportPagePdf(
              snapshot.dataUrl,
              `${reportName} — ${pageName}`,
              path,
            );
      const fileLabel = extractFileName(res.path);
      return format === "png"
        ? `Exported "${pageName}" (${res.width}×${res.height} PNG) to ${fileLabel}.`
        : `Exported "${pageName}" as landscape PDF to ${fileLabel}.`;
    });
  };

  const handleExportReportPdf = async () => {
    if (!activeReport || !activePage) return;
    const reportId = activeReport.id;
    const reportName = activeReport.name;
    const pagesSnapshot = activeReport.pages;
    const activePageId = activePage.id;
    const filtersByKeySnapshot = { ...pageFiltersByKey };
    const activeDrillThroughSnapshot = activeDrillThroughFilters;
    const defaultName = sanitizeExportFileName(reportName, "pdf");

    // Capture live active-Page Visual data & ECharts images before opening the OS save dialog
    // so switching Pages while the dialog is open cannot clear or race the active Page snapshot.
    const capturedActiveSources = new Map<string, VisualSnapshotSource>();
    for (const [id, src] of snapshotSourcesRef.current.entries()) {
      const staticChartUrl = src.getChartDataUrl();
      capturedActiveSources.set(id, {
        visual: src.visual,
        data: src.data,
        error: src.error ?? null,
        getChartDataUrl: () => staticChartUrl,
      });
    }

    await runExport("reportPdf", async () => {
      const path = await pickExportPdfPath(defaultName);
      if (!path) return null;

      const exportedAt = new Date();
      const pageImages: string[] = [];

      for (let pageIdx = 0; pageIdx < pagesSnapshot.length; pageIdx++) {
        const page = pagesSnapshot[pageIdx];
        setReportExportProgress({
          current: pageIdx + 1,
          total: pagesSnapshot.length,
        });

        const pageSlicers = page.slicers ?? [];
        const rawPageFilters =
          filtersByKeySnapshot[`${reportId}:${page.id}`] ?? [];
        const validPageFilters = rawPageFilters.filter((f) => {
          const sourceVisual = page.visuals.find(
            (v) => v.id === f.sourceVisualId,
          );
          if (!sourceVisual) return false;
          if (resolveFieldMeta(datasets, f.field).missing) return false;
          return isCrossFilterValidForVisual(sourceVisual.config, f.field);
        });

        const sources = new Map<string, VisualSnapshotSource>();
        const pageDrillThroughFilters =
          page.id === activePageId ? activeDrillThroughSnapshot : [];
        const pageLayout = computePageSnapshotLayout({
          reportName,
          pageName: page.name,
          visuals: page.visuals,
          slicers: pageSlicers,
          crossFilters: validPageFilters,
          drillThroughFilters: pageDrillThroughFilters,
          datasets,
          exportedAt,
          pageNumber: pageIdx + 1,
          totalPages: pagesSnapshot.length,
        });
        const cardDimsByVisualId = new Map(
          pageLayout.cards.map((c) => [
            c.visual.id,
            {
              width: Math.max(240, c.width - 2),
              height: Math.max(160, c.height - SNAPSHOT_CARD_HEADER_HEIGHT - 2),
            },
          ]),
        );

        const missingVisuals: Visual[] = [];
        for (const visual of page.visuals) {
          if (page.id === activePageId && capturedActiveSources.has(visual.id)) {
            const liveSource = capturedActiveSources.get(visual.id);
            if (liveSource) {
              sources.set(visual.id, liveSource);
              continue;
            }
          }
          missingVisuals.push(visual);
        }

        if (missingVisuals.length > 0) {
          const fetched = await Promise.all(
            missingVisuals.map(async (visual) => {
              const siblingFilters = validPageFilters.filter(
                (f) => f.sourceVisualId !== visual.id,
              );
              const ownFilter = validPageFilters.find(
                (f) =>
                  f.sourceVisualId === visual.id &&
                  isCrossFilterValidForVisual(visual.config, f.field),
              );
              let data: VisualData | null = null;
              let queryErr: string | null = null;
              try {
                data = await queryVisual(
                  reportId,
                  page.id,
                  visual.id,
                  0,
                  siblingFilters,
                  pageDrillThroughFilters,
                );
              } catch (err) {
                queryErr = err instanceof Error ? err.message : String(err);
              }
              const dims = cardDimsByVisualId.get(visual.id) ?? {
                width: 640,
                height: 240,
              };
              const source: VisualSnapshotSource = {
                visual,
                data,
                error: queryErr,
                getChartDataUrl: () =>
                  renderOffscreenChartDataUrl(
                    visual,
                    data,
                    ownFilter ? { value: ownFilter.value } : null,
                    dims.width,
                    dims.height,
                  ),
              };
              return [visual.id, source] as const;
            }),
          );
          for (const [id, src] of fetched) {
            sources.set(id, src);
          }
        }

        const snapshot = await composePageSnapshot({
          reportName,
          pageName: page.name,
          visuals: page.visuals,
          sources,
          slicers: pageSlicers,
          crossFilters: validPageFilters,
          drillThroughFilters: pageDrillThroughFilters,
          datasets,
          measures,
          format: "jpeg",
          exportedAt,
          pageNumber: pageIdx + 1,
          totalPages: pagesSnapshot.length,
        });
        pageImages.push(snapshot.dataUrl);
      }

      const res = await exportReportPdf(pageImages, reportName, path);
      const fileLabel = extractFileName(res.path);
      return `Exported "${reportName}" (${res.pageCount} ${
        res.pageCount === 1 ? "page" : "pages"
      } PDF) to ${fileLabel}.`;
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
            Build interactive charts, KPI Cards, Tables, and Matrix pivot
            Visuals combining fields across your Data Model Relationships on
            snap-to-grid Pages.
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
        {(onUndoReport || onRedoReport) &&
          (reportHistory?.canUndo || reportHistory?.canRedo) && (
            <div
              role="group"
              aria-label="Report history"
              className="flex items-center gap-2 text-xs"
            >
              <button
                type="button"
                aria-label="Undo"
                title="Undo (Ctrl/Cmd+Z)"
                disabled={!onUndoReport || !reportHistory?.canUndo}
                onClick={() => {
                  if (onUndoReport) void runGuarded(() => onUndoReport());
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ↶ Undo
              </button>
              <button
                type="button"
                aria-label="Redo"
                title="Redo (Ctrl/Cmd+Shift+Z)"
                disabled={!onRedoReport || !reportHistory?.canRedo}
                onClick={() => {
                  if (onRedoReport) void runGuarded(() => onRedoReport());
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ↷ Redo
              </button>
            </div>
          )}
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
            {reports.map((r) => {
              const isSelected = r.id === activeReport.id;
              if (renamingReportId === r.id) {
                return (
                  <input
                    key={r.id}
                    type="text"
                    autoFocus
                    aria-label="Rename Report"
                    value={reportNameDraft}
                    onChange={(e) => setReportNameDraft(e.target.value)}
                    onBlur={() => void handleCommitRenameReport(r)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleCommitRenameReport(r);
                      } else if (e.key === "Escape") {
                        handleCancelRenameReport();
                      }
                    }}
                    className="w-36 rounded border border-sky-500 bg-slate-950 px-2 py-0.5 text-xs font-medium text-slate-100 focus:outline-none"
                  />
                );
              }
              return (
                <div key={r.id} className="inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => {
                      resetDrillThroughState();
                      setSelectedReportId(r.id);
                      setSelectedPageId(r.pages[0]?.id ?? "");
                      setSelectedVisualId(r.pages[0]?.visuals[0]?.id ?? null);
                    }}
                    onDoubleClick={() => {
                      if (onRenameReport) handleStartRenameReport(r);
                    }}
                    className={`rounded px-2.5 py-1 font-medium transition ${
                      isSelected
                        ? "bg-sky-600 text-white"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    {r.name}
                  </button>
                  {isSelected && onRenameReport && (
                    <button
                      type="button"
                      title={`Rename Report ${r.name}`}
                      aria-label={`Rename Report ${r.name}`}
                      onClick={() => handleStartRenameReport(r)}
                      className="ml-0.5 rounded px-1.5 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-sky-200"
                    >
                      ✎
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {(onUndoReport || onRedoReport) && (
            <div
              role="group"
              aria-label="Report history"
              className="flex items-center gap-1"
            >
              <button
                type="button"
                aria-label="Undo"
                title="Undo (Ctrl/Cmd+Z)"
                disabled={!onUndoReport || !reportHistory?.canUndo}
                onClick={() => {
                  if (onUndoReport) void runGuarded(() => onUndoReport());
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ↶ Undo
              </button>
              <button
                type="button"
                aria-label="Redo"
                title="Redo (Ctrl/Cmd+Shift+Z)"
                disabled={!onRedoReport || !reportHistory?.canRedo}
                onClick={() => {
                  if (onRedoReport) void runGuarded(() => onRedoReport());
                }}
                className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ↷ Redo
              </button>
            </div>
          )}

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

        <div className="flex items-center gap-1.5 text-xs">
          {activePage && onUpdatePageDrillThrough && (
            <PageDrillThroughPopover
              reportId={activeReport.id}
              page={activePage}
              datasets={datasets}
              hasDriftWarning={activePageHasDrillThroughDrift}
              onUpdatePageDrillThrough={(fields, keepFilters) =>
                runGuarded(async () => {
                  await onUpdatePageDrillThrough(
                    activeReport.id,
                    activePage.id,
                    fields,
                    keepFilters,
                  );
                })
              }
            />
          )}
          {onSaveFiscalCalendar && (
            <FiscalCalendarControl
              fiscalCalendar={fiscalCalendar}
              onSaveFiscalCalendar={onSaveFiscalCalendar}
            />
          )}
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() => void handleAddVisual("clusteredColumn")}
            className="rounded-md bg-sky-600 px-2.5 py-1.5 font-medium text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Column Chart
          </button>
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() => void handleAddVisual("kpiCard")}
            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + KPI Card
          </button>
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() => void handleAddVisual("matrix")}
            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-medium text-slate-200 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Matrix
          </button>
          <button
            type="button"
            disabled={datasets.length === 0}
            onClick={() => void handleAddVisual("table")}
            className="rounded-md border border-sky-500/50 bg-sky-500/15 px-2.5 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Table Visual
          </button>
          <button
            type="button"
            disabled={
              exporting || !activePage || activePage.visuals.length === 0
            }
            onClick={() => void handleExportPageXlsx()}
            className="rounded-md border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-1.5 font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Export Page (.xlsx)
          </button>
          <button
            type="button"
            aria-busy={exportingKind === "png"}
            disabled={
              exporting || !activePage || activePage.visuals.length === 0
            }
            onClick={() => void handleExportPageSnapshot("png")}
            className="rounded-md border border-indigo-500/50 bg-indigo-500/15 px-2.5 py-1.5 font-medium text-indigo-200 hover:bg-indigo-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {exportingKind === "png" ? "Exporting PNG…" : "Export PNG"}
          </button>
          <button
            type="button"
            aria-busy={exportingKind === "pdf"}
            disabled={
              exporting || !activePage || activePage.visuals.length === 0
            }
            onClick={() => void handleExportPageSnapshot("pdf")}
            className="rounded-md border border-violet-500/50 bg-violet-500/15 px-2.5 py-1.5 font-medium text-violet-200 hover:bg-violet-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {exportingKind === "pdf" ? "Exporting PDF…" : "Export PDF"}
          </button>
          <button
            type="button"
            aria-busy={exportingKind === "reportPdf"}
            disabled={
              exporting ||
              activeReport.pages.length === 0 ||
              !activeReport.pages.some((p) => p.visuals.length > 0)
            }
            onClick={() => void handleExportReportPdf()}
            title="Export all Pages in this Report to a single multi-page landscape PDF"
            className="rounded-md border border-fuchsia-500/50 bg-fuchsia-500/15 px-2.5 py-1.5 font-medium text-fuchsia-200 hover:bg-fuchsia-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {exportingKind === "reportPdf"
              ? reportExportProgress
                ? `Exporting Report PDF (${reportExportProgress.current}/${reportExportProgress.total})…`
                : "Exporting Report PDF…"
              : "Export Report PDF"}
          </button>
        </div>
      </div>

      {/* 3-Pane Power BI Studio: Canvas + Visualizations/Wells + Data Fields */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center: Page Canvas + Page Strip */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            data-testid="page-canvas"
            onClick={handleDeselectOnEmptyClick}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5"
          >
            {activePage && onSaveSlicer && onDeleteSlicer && onClearPageSlicers && (
              <PageSlicerBar
                reportId={activeReport.id}
                pageId={activePage.id}
                slicers={activePageSlicers}
                datasets={datasets}
                brokenSlicerIds={brokenSlicerIds}
                dataVersion={dataVersion}
                fiscalCalendar={fiscalCalendar}
                drillThroughFilters={activeDrillThroughFilters}
                onSaveSlicer={(input) =>
                  runGuarded(async () => {
                    await onSaveSlicer(activeReport.id, activePage.id, input);
                  })
                }
                onDeleteSlicer={(slicerId) =>
                  runGuarded(async () => {
                    await onDeleteSlicer(
                      activeReport.id,
                      activePage.id,
                      slicerId,
                    );
                  })
                }
                onClearPageSlicers={() =>
                  runGuarded(async () => {
                    await onClearPageSlicers(activeReport.id, activePage.id);
                  })
                }
              />
            )}

            {activeDrillThroughStack.length > 0 && (
              <DrillThroughBanner
                stack={activeDrillThroughStack}
                onBack={handleDrillThroughBack}
                onRemoveFilter={handleRemoveDrillThroughFilter}
                onClearDrillThrough={handleClearDrillThrough}
              />
            )}

            {exportNotice && (
              <div
                role="status"
                className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200"
              >
                <span>{exportNotice}</span>
                <button
                  type="button"
                  aria-label="Dismiss export notice"
                  onClick={() => setExportNotice(null)}
                  className="rounded px-1.5 py-0.5 text-emerald-200 hover:bg-emerald-500/20"
                >
                  ×
                </button>
              </div>
            )}

            {activePage && activePageFilters.length > 0 && (
              <CrossFilterBar
                activeReport={activeReport}
                activePage={activePage}
                filters={activePageFilters}
                datasets={datasets}
                onRemoveFilter={handleRemoveCrossFilter}
                onClearFilters={handleClearPageFilters}
                onTriggerDrillThrough={handleTriggerDrillThrough}
              />
            )}

            {visualWarnings.length > 0 && (
              <div
                role="status"
                aria-label="Visual schema drift warnings"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
              >
                <p className="font-semibold">
                  {visualWarnings.every((w) => w.targetKind === "slicer")
                    ? `Schema drift detected on ${visualWarnings.length} Slicer${visualWarnings.length === 1 ? "" : "s"}`
                    : visualWarnings.every((w) => w.targetKind === "page")
                      ? `Schema drift detected on ${visualWarnings.length} Page Drill-Through field${visualWarnings.length === 1 ? "" : "s"}`
                      : visualWarnings.every((w) => w.targetKind === "visual")
                        ? `Schema drift detected on ${visualWarnings.length} Visual field${visualWarnings.length === 1 ? "" : "s"}`
                        : `Schema drift detected on ${visualWarnings.length} Report field${visualWarnings.length === 1 ? "" : "s"}`}
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-amber-200/90">
                  {visualWarnings.map((w, idx) => (
                    <li
                      key={`${w.targetId}-${w.datasetId}-${w.missingColumn}-${idx}`}
                    >
                      {w.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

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
                    : "Pick any Visual type from the Visualizations gallery or click a field from the Data pane to start building."}
                </p>
              </div>
            ) : (
              activePage && (
                <div
                  data-testid="page-grid"
                  onClick={handleDeselectOnEmptyClick}
                  className="grid grid-cols-12 grid-flow-dense auto-rows-[20rem] gap-4"
                >
                  {activePage.visuals.map((visual, idx) => (
                    <VisualCard
                      key={visual.id}
                      reportId={activeReport.id}
                      pageId={activePage.id}
                      visual={visual}
                      index={idx}
                      totalCount={activePage.visuals.length}
                      selected={visual.id === selectedVisual?.id}
                      datasets={datasets}
                      measures={measures}
                      dataVersion={dataVersion}
                      pageFilters={activePageFilters}
                      drillThroughFilters={activeDrillThroughFilters}
                      pageSlicersKey={activePageSlicersKey}
                      hasActivePageSlicers={hasActivePageSlicers}
                      onSelect={setSelectedVisualId}
                      onMove={(from, to) => void handleMoveVisual(from, to)}
                      onResize={(v, layout) =>
                        void handleResizeVisual(v, layout)
                      }
                      onSortTable={(v, field) =>
                        void handleSortTableVisual(v, field)
                      }
                      onDuplicate={
                        onDuplicateVisual
                          ? (vid) => void handleDuplicateVisual(vid)
                          : undefined
                      }
                      onDelete={(vid) => void handleDeleteVisual(vid)}
                      onToggleCrossFilter={handleToggleCrossFilter}
                      onDatumContextMenu={handleDatumContextMenu}
                      onExportCsv={(v) => void handleExportVisual(v, "csv")}
                      onExportXlsx={(v) => void handleExportVisual(v, "xlsx")}
                      exporting={exporting}
                      snapshotSourcesRef={snapshotSourcesRef}
                      dragging={dragVisualIdx === idx}
                      isVisualDragActive={dragVisualIdx !== null}
                      dropTarget={
                        dropVisualIdx === idx &&
                        dragVisualIdx !== null &&
                        dragVisualIdx !== idx
                      }
                      onDragStartVisual={(from) => {
                        setDragVisualIdx(from);
                        setDropVisualIdx(from);
                      }}
                      onDragOverVisual={(over) => {
                        if (dragVisualIdx !== null) setDropVisualIdx(over);
                      }}
                      onDropVisual={(target) => {
                        const from = dragVisualIdx;
                        setDragVisualIdx(null);
                        setDropVisualIdx(null);
                        if (from !== null && from !== target) {
                          void handleMoveVisual(from, target);
                        }
                      }}
                      onDragEndVisual={() => {
                        setDragVisualIdx(null);
                        setDropVisualIdx(null);
                      }}
                    />
                  ))}
                </div>
              )
            )}
          </div>

          {/* Report Page Strip */}
          <footer className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-t border-slate-800 bg-slate-900/60 px-4 py-2 text-xs">
            {activeReport.pages.map((page, pageIdx) => {
              const isSelected = page.id === activePage?.id;
              return (
                <div
                  key={page.id}
                  draggable={
                    Boolean(onReorderPages) &&
                    activeReport.pages.length > 1 &&
                    renamingPageId !== page.id
                  }
                  onDragStart={(e) => {
                    if (!onReorderPages) return;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", page.id);
                    setDragPageIdx(pageIdx);
                  }}
                  onDragOver={(e) => {
                    if (dragPageIdx === null || !onReorderPages) return;
                    e.preventDefault();
                  }}
                  onDrop={(e) => {
                    if (dragPageIdx === null || !onReorderPages) return;
                    e.preventDefault();
                    const from = dragPageIdx;
                    setDragPageIdx(null);
                    if (from !== pageIdx) {
                      void handleMovePage(from, pageIdx);
                    }
                  }}
                  onDragEnd={() => setDragPageIdx(null)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 ${
                    isSelected
                      ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                      : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  {renamingPageId === page.id ? (
                    <input
                      type="text"
                      autoFocus
                      aria-label="Rename Page"
                      value={pageNameDraft}
                      onChange={(e) => setPageNameDraft(e.target.value)}
                      onBlur={() => void handleCommitRenamePage(page)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleCommitRenamePage(page);
                        } else if (e.key === "Escape") {
                          handleCancelRenamePage();
                        }
                      }}
                      className="w-28 rounded border border-sky-500 bg-slate-950 px-1.5 py-0 text-xs font-medium text-slate-100 focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        resetDrillThroughState();
                        setSelectedPageId(page.id);
                        setSelectedVisualId(page.visuals[0]?.id ?? null);
                      }}
                      onDoubleClick={() => {
                        if (onRenamePage) handleStartRenamePage(page);
                      }}
                      className="inline-flex items-center gap-1 font-medium"
                    >
                      <span>{page.name}</span>
                      {(page.drillThroughFields?.length ?? 0) > 0 && (
                        <span
                          title={`Drill-Through target (${page.drillThroughFields!.length} ${
                            page.drillThroughFields!.length === 1
                              ? "field"
                              : "fields"
                          })`}
                          className="inline-flex items-center text-amber-300"
                        >
                          <svg
                            viewBox="0 0 12 12"
                            width="10"
                            height="10"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3 9L9 3M4.5 3H9v4.5" />
                          </svg>
                        </span>
                      )}
                    </button>
                  )}
                  {isSelected && onRenamePage && renamingPageId !== page.id && (
                    <button
                      type="button"
                      title={`Rename Page ${page.name}`}
                      aria-label={`Rename Page ${page.name}`}
                      onClick={() => handleStartRenamePage(page)}
                      className="text-[10px] text-slate-400 hover:text-sky-200"
                    >
                      ✎
                    </button>
                  )}
                  {activeReport.pages.length > 1 && onReorderPages && (
                    <>
                      <button
                        type="button"
                        title={`Move Page ${page.name} left`}
                        aria-label={`Move Page ${page.name} left`}
                        disabled={pageIdx === 0}
                        onClick={() => void handleMovePage(pageIdx, pageIdx - 1)}
                        className="text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        title={`Move Page ${page.name} right`}
                        aria-label={`Move Page ${page.name} right`}
                        disabled={pageIdx === activeReport.pages.length - 1}
                        onClick={() => void handleMovePage(pageIdx, pageIdx + 1)}
                        className="text-[10px] text-slate-400 hover:text-slate-100 disabled:opacity-30"
                      >
                        →
                      </button>
                    </>
                  )}
                  {activeReport.pages.length > 1 && (
                    <button
                      type="button"
                      title={`Delete ${page.name}`}
                      aria-label={`Delete ${page.name}`}
                      onClick={() =>
                        void handleDeletePage(activeReport.id, page.id)
                      }
                      className="ml-0.5 text-slate-400 hover:text-rose-300"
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
          key={
            selectedVisual
              ? `${selectedVisual.id}-${selectedVisual.config.kind}`
              : "none"
          }
          visual={selectedVisual}
          datasets={datasets}
          measures={measures}
          brokenMeasureIds={brokenMeasureIds}
          dataVersion={dataVersion}
          fiscalCalendar={fiscalCalendar}
          activeWell={activeWell}
          onSelectWell={setActiveWell}
          onPickVisualKind={(kind) => void handlePickVisualKind(kind)}
          onUpdateVisual={(patch) => void handleUpdateSelectedVisual(patch)}
        />

        {/* Far-Right: Expandable Data Model Fields Tree */}
        <DataFieldsPane
          datasets={datasets}
          measures={measures}
          selectedVisual={selectedVisual}
          onQuickAssignField={(target) => void handleQuickAssignField(target)}
          onAssignWell={(well, target) => void handleAssignWell(well, target)}
          onQuickAssignMeasure={(measure) =>
            void handleQuickAssignMeasure(measure)
          }
          onAssignMeasureWell={(well, measure) =>
            void handleAssignMeasureWell(well, measure)
          }
          onToggleTableColumn={(field) => void handleToggleTableColumn(field)}
          onNewMeasure={onNewMeasure}
          onEditMeasure={onEditMeasure}
        />
      </div>

      {drillThroughMenu && (
        <DrillThroughContextMenu
          x={drillThroughMenu.x}
          y={drillThroughMenu.y}
          datumLabel={drillThroughMenu.datumLabel}
          targets={drillThroughMenu.targets}
          onSelectTarget={(targetPage) =>
            handleTriggerDrillThrough(drillThroughMenu.datum, targetPage)
          }
          onClose={() => setDrillThroughMenu(null)}
        />
      )}
    </div>
  );
}
