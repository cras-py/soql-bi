import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DataModelView } from "./components/DataModelView";
import { DatasetPreviewTable } from "./components/DatasetPreviewTable";
import { DerivedTablesSidebarSection } from "./components/DerivedTablesSidebarSection";
import { OrgConnectionsPanel } from "./components/OrgConnectionsPanel";
import { QueriesSidebarSection } from "./components/QueriesSidebarSection";
import { QueryPanel } from "./components/QueryPanel";
import { OrgSchemaCache } from "./lib/orgSchemaCache";
import { quoteSqlIdentIfNeeded } from "./lib/duckdbSqlCompletion";
import { extractPrimarySObject } from "./lib/soqlCompletion";
import {
  cancelQuery,
  clearPageSlicers,
  createDerivedTable,
  createMeasure,
  createPage,
  createQuery,
  createRelationship,
  createReport,
  DEFAULT_FISCAL_CALENDAR,
  DEFAULT_MAX_ROWS,
  deleteCalculatedColumn,
  deleteDerivedTable,
  deleteMeasure,
  deletePage,
  deleteQuery,
  deleteRelationship,
  deleteReport,
  deleteSlicer,
  deleteVisual,
  discoverSfOrgs,
  duplicateVisual,
  executeQuery,
  exportTemplate,
  getDataModelSnapshot,
  getEngineHealth,
  getReportHistoryState,
  getWorkbookStatus,
  importOrgConnection,
  listOrgConnections,
  listReports,
  onQueryProgress,
  openWorkbook,
  pickExportTemplatePath,
  pickOpenWorkbookPath,
  pickSaveWorkbookPath,
  previewDataset,
  redoReportChange,
  refreshAllDatasets,
  refreshDataset,
  refreshDerivedTable,
  remapOrgConnection,
  renamePage,
  renameReport,
  reorderPages,
  reorderVisuals,
  saveCalculatedColumn,
  saveModelLayout,
  saveSlicer,
  saveVisual,
  saveWorkbook,
  setFiscalCalendar,
  undoReportChange,
  updateDerivedTable,
  updateMeasure,
  updatePageDrillThrough,
  updateQuery,
  updateRelationship,
  type CalculatedColumn,
  type CrossFilter,
  type DataModelSnapshot,
  type DatasetPreview,
  type DerivedTableDefinition,
  type DiscoveredSfOrg,
  type EngineHealth,
  type FieldRef,
  type FiscalCalendar,
  type Measure,
  type NodePosition,
  type OrgConnection,
  type QueryDefinition,
  type QueryProgress,
  type RelationshipInput,
  type Report,
  type ReportHistoryState,
  type SaveCalculatedColumnInput,
  type SaveMeasureInput,
  type SlicerInput,
  type VisualInput,
  type WorkbookFileStatus,
} from "./lib/ipc";

const CalculatedColumnModal = lazy(() =>
  import("./components/CalculatedColumnModal").then((m) => ({
    default: m.CalculatedColumnModal,
  })),
);
const DerivedTablePanel = lazy(() =>
  import("./components/DerivedTablePanel").then((m) => ({
    default: m.DerivedTablePanel,
  })),
);
const MeasureEditorModal = lazy(() =>
  import("./components/MeasureEditorModal").then((m) => ({
    default: m.MeasureEditorModal,
  })),
);
const ReportView = lazy(() =>
  import("./components/ReportView").then((m) => ({
    default: m.ReportView,
  })),
);

type HealthState =
  | { status: "loading" }
  | { status: "ready"; health: EngineHealth }
  | { status: "error"; message: string };

type WorkbookView = "queries" | "data-model" | "reports";
type EditorMode = "query" | "derived-table";

const PREVIEW_PAGE_SIZE = 100;
const DEFAULT_SOQL = "SELECT Id, Name FROM Account LIMIT 50";
const DEFAULT_DERIVED_SQL = "SELECT *\nFROM ";

const EMPTY_SNAPSHOT: DataModelSnapshot = {
  queries: [],
  derivedTables: [],
  measures: [],
  calculatedColumns: [],
  datasets: [],
  relationships: [],
  warnings: [],
  queryLimitWarning: null,
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((existing) => existing.id === item.id)
    ? list.map((existing) => (existing.id === item.id ? item : existing))
    : [...list, item];
}

function makeRunId(): string {
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function swapFileExtension(
  name: string,
  fromExt: string,
  toExt: string,
  fallback: string,
): string {
  return name.toLowerCase().endsWith(fromExt.toLowerCase())
    ? `${name.slice(0, -fromExt.length)}${toExt}`
    : fallback;
}

export function App() {
  const [activeView, setActiveView] = useState<WorkbookView>("queries");
  const [healthState, setHealthState] = useState<HealthState>({
    status: "loading",
  });

  const [orgConnections, setOrgConnections] = useState<OrgConnection[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [discoveredOrgs, setDiscoveredOrgs] = useState<DiscoveredSfOrg[]>([]);
  const [discoveringOrgs, setDiscoveringOrgs] = useState(false);
  const [orgError, setOrgError] = useState<string | null>(null);

  const [snapshot, setSnapshot] = useState<DataModelSnapshot>(EMPTY_SNAPSHOT);
  const [editorMode, setEditorMode] = useState<EditorMode>("query");
  const [selectedQueryId, setSelectedQueryId] = useState<string | null>(null);
  const [datasetName, setDatasetName] = useState("Accounts");
  const [soql, setSoql] = useState(DEFAULT_SOQL);
  const [maxRowsInput, setMaxRowsInput] = useState(String(DEFAULT_MAX_ROWS));
  const [selectedDerivedTableId, setSelectedDerivedTableId] = useState<
    string | null
  >(null);
  const [derivedTableName, setDerivedTableName] = useState("Derived Table 1");
  const [derivedTableSql, setDerivedTableSql] = useState(DEFAULT_DERIVED_SQL);
  const [savingDerivedTable, setSavingDerivedTable] = useState(false);
  const savingDerivedTableRef = useRef(false);
  const [derivedTableError, setDerivedTableError] = useState<string | null>(
    null,
  );
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<QueryProgress | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  const [preview, setPreview] = useState<DatasetPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [reports, setReports] = useState<Report[]>([]);
  const [reportHistory, setReportHistory] = useState<ReportHistoryState>({
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    redoDepth: 0,
  });
  const historyBusyRef = useRef(false);
  const [dataVersion, setDataVersion] = useState(0);
  const [pageFiltersByKey, setPageFiltersByKey] = useState<
    Record<string, CrossFilter[]>
  >({});
  const [workbookSessionKey, setWorkbookSessionKey] = useState(0);
  const [workbookStatus, setWorkbookStatus] = useState<WorkbookFileStatus>({
    path: null,
    name: "Untitled Workbook",
  });
  const [workbookBusy, setWorkbookBusy] = useState(false);
  const [workbookNotice, setWorkbookNotice] = useState<string | null>(null);
  const [workbookError, setWorkbookError] = useState<string | null>(null);
  const [openedTemplateName, setOpenedTemplateName] = useState<string | null>(
    null,
  );
  const [templateBannerDismissed, setTemplateBannerDismissed] = useState(false);
  const [measureModalOpen, setMeasureModalOpen] = useState(false);
  const [editingMeasure, setEditingMeasure] = useState<Measure | null>(null);
  const [measureInitialDatasetId, setMeasureInitialDatasetId] = useState<
    string | undefined
  >(undefined);
  const [calcColModalOpen, setCalcColModalOpen] = useState(false);
  const [editingCalcCol, setEditingCalcCol] =
    useState<CalculatedColumn | null>(null);
  const [calcColInitialDatasetId, setCalcColInitialDatasetId] = useState<
    string | undefined
  >(undefined);

  const schemaCacheRef = useRef<OrgSchemaCache | null>(null);
  if (!schemaCacheRef.current) {
    schemaCacheRef.current = new OrgSchemaCache();
  }
  const schemaProvider = useMemo(
    () => schemaCacheRef.current!.providerFor(selectedOrgId),
    [selectedOrgId],
  );

  const syncSnapshot = useCallback(async () => {
    const next = await getDataModelSnapshot();
    setSnapshot(next);
    return next;
  }, []);

  const fiscalCalendar = snapshot.fiscalCalendar ?? DEFAULT_FISCAL_CALENDAR;

  const handleSaveFiscalCalendar = useCallback(
    async (calendar: FiscalCalendar) => {
      await setFiscalCalendar(calendar);
      await syncSnapshot();
      setDataVersion((v) => v + 1);
    },
    [syncSnapshot],
  );

  const syncReportHistory = useCallback(async () => {
    try {
      const next = await getReportHistoryState();
      setReportHistory(next);
    } catch {
      // Keep default history state when running under minimal IPC test mocks.
    }
  }, []);

  const syncReports = useCallback(async () => {
    const next = await listReports();
    setReports(next);
    await syncReportHistory();
    return next;
  }, [syncReportHistory]);

  useEffect(() => {
    if (!schemaProvider) return;
    void schemaProvider.getSObjects();
    const primary = extractPrimarySObject(soql);
    if (primary) {
      void schemaProvider.getSObjectSchema(primary);
    }
    // Prefetch org SObjects and initial FROM target when Org Connection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemaProvider]);

  const loadPreview = useCallback(async (datasetId: string, offset: number) => {
    setLoadingPreview(true);
    try {
      const result = await previewDataset(datasetId, offset, PREVIEW_PAGE_SIZE);
      setPreview(result);
    } catch (err) {
      setQueryError(errorMessage(err));
    } finally {
      setLoadingPreview(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    getEngineHealth()
      .then((health) => {
        if (active) setHealthState({ status: "ready", health });
      })
      .catch((error: unknown) => {
        if (active) {
          setHealthState({ status: "error", message: errorMessage(error) });
        }
      });

    listOrgConnections()
      .then((conns) => {
        if (!active) return;
        setOrgConnections(conns);
        if (conns.length > 0) {
          setSelectedOrgId((prev) => prev || conns[0].id);
        }
      })
      .catch(() => {});

    getDataModelSnapshot()
      .then((next) => {
        if (active) setSnapshot(next);
      })
      .catch(() => {});

    listReports()
      .then((next) => {
        if (active) setReports(next);
      })
      .catch(() => {});

    getReportHistoryState()
      .then((hist) => {
        if (active) setReportHistory(hist);
      })
      .catch(() => {});

    getWorkbookStatus()
      .then((status) => {
        if (active) setWorkbookStatus(status);
      })
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    onQueryProgress((p) => {
      if (active) setProgress(p);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const parseMaxRows = useCallback(() => {
    const parsedCap = Number.parseInt(maxRowsInput, 10);
    return Number.isFinite(parsedCap) && parsedCap > 0
      ? parsedCap
      : DEFAULT_MAX_ROWS;
  }, [maxRowsInput]);

  const handleDiscoverOrgs = async () => {
    if (discoveringOrgs) return;
    setDiscoveringOrgs(true);
    setOrgError(null);
    try {
      const found = await discoverSfOrgs();
      setDiscoveredOrgs(found);
      if (found.length === 0) {
        setOrgError(
          "No authenticated Salesforce CLI orgs found. Run `sf org login web` first.",
        );
      }
    } catch (err) {
      setOrgError(errorMessage(err));
    } finally {
      setDiscoveringOrgs(false);
    }
  };

  const handleImportOrg = async (org: DiscoveredSfOrg, customName?: string) => {
    setOrgError(null);
    try {
      const imported = await importOrgConnection(org, customName);
      setOrgConnections((prev) =>
        upsertById(prev, imported).sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSelectedOrgId(imported.id);
    } catch (err) {
      setOrgError(errorMessage(err));
    }
  };

  const handleNewQuery = () => {
    setEditorMode("query");
    setSelectedDerivedTableId(null);
    setSelectedQueryId(null);
    setDatasetName(`Query ${snapshot.queries.length + 1}`);
    setSoql(DEFAULT_SOQL);
    setMaxRowsInput(String(DEFAULT_MAX_ROWS));
    setPreview(null);
    setQueryError(null);
    setActiveView("queries");
  };

  const handleNewDerivedTable = () => {
    const existingCount = snapshot.derivedTables?.length ?? 0;
    const firstDataset = snapshot.datasets.find((d) => d.columns.length > 0);
    const starterSql = firstDataset
      ? `SELECT *\nFROM ${quoteSqlIdentIfNeeded(firstDataset.name)}\nLIMIT 100`
      : DEFAULT_DERIVED_SQL;
    setEditorMode("derived-table");
    setSelectedQueryId(null);
    setSelectedDerivedTableId(null);
    setDerivedTableName(`Derived Table ${existingCount + 1}`);
    setDerivedTableSql(starterSql);
    setDerivedTableError(null);
    setPreview(null);
    setActiveView("queries");
  };

  const handleSelectDerivedTable = useCallback(
    async (dt: DerivedTableDefinition) => {
      setEditorMode("derived-table");
      setSelectedQueryId(null);
      setSelectedDerivedTableId(dt.id);
      setDerivedTableName(dt.name);
      setDerivedTableSql(dt.sql);
      setDerivedTableError(null);
      setActiveView("queries");

      if (snapshot.datasets.some((d) => d.id === dt.id)) {
        await loadPreview(dt.id, 0);
      } else {
        setPreview(null);
      }
    },
    [snapshot.datasets, loadPreview],
  );

  const handleSaveDerivedTable = useCallback(async () => {
    if (savingDerivedTableRef.current || savingDerivedTable || running) return;
    savingDerivedTableRef.current = true;
    setDerivedTableError(null);
    setSavingDerivedTable(true);
    try {
      const input = { name: derivedTableName, sql: derivedTableSql };
      const result = selectedDerivedTableId
        ? await updateDerivedTable(selectedDerivedTableId, input)
        : await createDerivedTable(input);
      setSelectedDerivedTableId(result.definition.id);
      setDerivedTableName(result.definition.name);
      setDerivedTableSql(result.definition.sql);
      setDataVersion((v) => v + 1);
      await syncSnapshot();
      await loadPreview(result.summary.id, 0);
    } catch (err) {
      setDerivedTableError(errorMessage(err));
    } finally {
      savingDerivedTableRef.current = false;
      setSavingDerivedTable(false);
    }
  }, [
    savingDerivedTable,
    running,
    derivedTableName,
    derivedTableSql,
    selectedDerivedTableId,
    syncSnapshot,
    loadPreview,
  ]);

  const handleRefreshDerivedTable = async (derivedTableId: string) => {
    if (savingDerivedTableRef.current || savingDerivedTable || running) return;
    savingDerivedTableRef.current = true;
    setDerivedTableError(null);
    setSavingDerivedTable(true);
    try {
      await refreshDerivedTable(derivedTableId);
      setDataVersion((v) => v + 1);
      const nextSnap = await syncSnapshot();
      const activePreviewId =
        preview?.dataset.id ??
        (selectedDerivedTableId === derivedTableId ? derivedTableId : null);
      if (
        activePreviewId &&
        nextSnap.datasets.some((d) => d.id === activePreviewId)
      ) {
        await loadPreview(activePreviewId, 0);
      }
    } catch (err) {
      setDerivedTableError(errorMessage(err));
    } finally {
      savingDerivedTableRef.current = false;
      setSavingDerivedTable(false);
    }
  };

  const handleDeleteDerivedTable = async (derivedTableId: string) => {
    setDerivedTableError(null);
    try {
      await deleteDerivedTable(derivedTableId);
      if (selectedDerivedTableId === derivedTableId) {
        setSelectedDerivedTableId(null);
        setEditorMode("query");
      }
      if (preview?.dataset.id === derivedTableId) {
        setPreview(null);
      }
      await syncSnapshot();
      setDataVersion((v) => v + 1);
    } catch (err) {
      setDerivedTableError(errorMessage(err));
    }
  };

  const handleSaveQuery = async () => {
    if (!selectedOrgId || running) return;
    setQueryError(null);
    const input = {
      orgConnectionId: selectedOrgId,
      name: datasetName,
      soql,
      maxRows: parseMaxRows(),
    };
    try {
      if (selectedQueryId) {
        await updateQuery(selectedQueryId, input);
      } else {
        const res = await createQuery(input);
        setSelectedQueryId(res.query.id);
      }
      await syncSnapshot();
    } catch (err) {
      setQueryError(errorMessage(err));
    }
  };

  const runTrackedOperation = useCallback(
    async (task: (runId: string) => Promise<void>) => {
      if (running || activeRunIdRef.current) return;
      const runId = makeRunId();
      activeRunIdRef.current = runId;
      setRunning(true);
      setQueryError(null);
      setProgress(null);
      try {
        await task(runId);
      } catch (err) {
        setQueryError(errorMessage(err));
      } finally {
        activeRunIdRef.current = null;
        setRunning(false);
      }
    },
    [running],
  );

  const handleRunQuery = useCallback(async () => {
    if (!selectedOrgId) return;
    await runTrackedOperation(async (runId) => {
      const summary = await executeQuery(runId, {
        queryId: selectedQueryId,
        orgConnectionId: selectedOrgId,
        datasetName,
        soql,
        maxRows: parseMaxRows(),
      });
      setSelectedQueryId(summary.id);
      setDataVersion((v) => v + 1);
      await syncSnapshot();
      await loadPreview(summary.id, 0);
    });
  }, [
    selectedOrgId,
    runTrackedOperation,
    selectedQueryId,
    datasetName,
    soql,
    parseMaxRows,
    syncSnapshot,
    loadPreview,
  ]);

  const handleRefreshSingle = async (queryId: string) => {
    await runTrackedOperation(async (runId) => {
      await refreshDataset(runId, queryId);
      setDataVersion((v) => v + 1);
      const nextSnap = await syncSnapshot();
      const activePreviewId =
        preview?.dataset.id ?? (selectedQueryId === queryId ? queryId : null);
      if (
        activePreviewId &&
        nextSnap.datasets.some((d) => d.id === activePreviewId)
      ) {
        await loadPreview(activePreviewId, 0);
      }
    });
  };

  const handleRefreshAll = async () => {
    if (snapshot.queries.length === 0) return;
    await runTrackedOperation(async (runId) => {
      const outcome = await refreshAllDatasets(runId);
      setDataVersion((v) => v + 1);
      const nextSnap = await syncSnapshot();
      if (outcome.failures.length > 0) {
        setQueryError(
          outcome.failures
            .map((f) => `${f.datasetName}: ${f.error}`)
            .join(" | "),
        );
      } else {
        setTemplateBannerDismissed(true);
      }
      const activePreviewId =
        preview?.dataset.id ??
        (editorMode === "derived-table"
          ? selectedDerivedTableId
          : selectedQueryId);
      if (
        activePreviewId &&
        nextSnap.datasets.some((d) => d.id === activePreviewId)
      ) {
        await loadPreview(activePreviewId, 0);
      }
    });
  };

  const handleDeleteQuery = async (queryId: string) => {
    setQueryError(null);
    try {
      await deleteQuery(queryId);
      if (selectedQueryId === queryId) {
        setSelectedQueryId(null);
      }
      if (preview?.dataset.id === queryId) {
        setPreview(null);
      }
      await syncSnapshot();
      setDataVersion((v) => v + 1);
    } catch (err) {
      setQueryError(errorMessage(err));
    }
  };

  const handleRemapOrg = async (
    orgConnectionId: string,
    org: DiscoveredSfOrg,
  ) => {
    setOrgError(null);
    setWorkbookError(null);
    try {
      const updated = await remapOrgConnection(orgConnectionId, org);
      schemaCacheRef.current?.clear();
      const conns = await listOrgConnections();
      setOrgConnections(conns);
      await syncSnapshot();
      setWorkbookNotice(
        `Remapped ${updated.name} to ${updated.username} (ready to refresh).`,
      );
    } catch (err) {
      setOrgError(errorMessage(err));
    }
  };

  const handleSaveWorkbook = useCallback(
    async (forceSaveAs = false) => {
      if (workbookBusy || running) return;
      setWorkbookError(null);
      setWorkbookNotice(null);
      setWorkbookBusy(true);
      try {
        let targetPath: string | null = workbookStatus.path;
        if (forceSaveAs || !targetPath) {
          const suggested = workbookStatus.name.toLowerCase().endsWith(".soqlbi")
            ? workbookStatus.name
            : openedTemplateName
              ? swapFileExtension(
                  openedTemplateName,
                  ".soqlbit",
                  ".soqlbi",
                  "Workbook.soqlbi",
                )
              : "Workbook.soqlbi";
          const picked = await pickSaveWorkbookPath(suggested);
          if (!picked) return;
          targetPath = picked;
        }
        const saved = await saveWorkbook(targetPath);
        setWorkbookStatus(saved);
        setOpenedTemplateName(null);
        setWorkbookNotice(`Saved ${saved.name}`);
      } catch (err) {
        setWorkbookError(errorMessage(err));
      } finally {
        setWorkbookBusy(false);
      }
    },
    [workbookBusy, running, workbookStatus, openedTemplateName],
  );

  const handleExportTemplate = useCallback(async () => {
    if (workbookBusy || running) return;
    setWorkbookError(null);
    setWorkbookNotice(null);
    setWorkbookBusy(true);
    try {
      const suggested = swapFileExtension(
        workbookStatus.name,
        ".soqlbi",
        ".soqlbit",
        "Template.soqlbit",
      );
      const picked = await pickExportTemplatePath(suggested);
      if (!picked) return;
      const exported = await exportTemplate(picked);
      setWorkbookNotice(
        `Exported Template ${exported.name} (no Dataset records or Org Connection identifiers included).`,
      );
    } catch (err) {
      setWorkbookError(errorMessage(err));
    } finally {
      setWorkbookBusy(false);
    }
  }, [workbookBusy, running, workbookStatus]);

  const handleOpenWorkbook = useCallback(async () => {
    if (workbookBusy || running) return;
    setWorkbookError(null);
    setWorkbookNotice(null);
    setWorkbookBusy(true);
    try {
      const picked = await pickOpenWorkbookPath();
      if (!picked) return;
      const result = await openWorkbook(picked);
      setWorkbookStatus(result.status);
      schemaCacheRef.current?.clear();
      setPageFiltersByKey({});
      setWorkbookSessionKey((k) => k + 1);
      setPreview(null);
      setEditorMode("query");
      setSelectedQueryId(null);
      setSelectedDerivedTableId(null);
      setDerivedTableError(null);
      setMeasureModalOpen(false);
      setEditingMeasure(null);
      setQueryError(null);
      setOrgError(null);

      const [conns, nextSnapshot, nextReports] = await Promise.all([
        listOrgConnections(),
        getDataModelSnapshot(),
        listReports(),
      ]);
      setOrgConnections(conns);
      setSelectedOrgId(conns[0]?.id ?? "");
      setSnapshot(nextSnapshot);
      setReports(nextReports);
      setReportHistory({
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0,
      });
      setDataVersion((v) => v + 1);

      if (nextSnapshot.queries.length > 0) {
        const first = nextSnapshot.queries[0];
        setSelectedQueryId(first.id);
        setDatasetName(first.name);
        setSoql(first.soql);
        setMaxRowsInput(String(first.maxRows));
        setSelectedOrgId(first.orgConnectionId);
        if (nextSnapshot.datasets.some((d) => d.id === first.id)) {
          await loadPreview(first.id, 0);
        }
      } else {
        setDatasetName("Accounts");
        setSoql(DEFAULT_SOQL);
        setMaxRowsInput(String(DEFAULT_MAX_ROWS));
      }

      if (result.isTemplate) {
        setOpenedTemplateName(result.templateName ?? "Template.soqlbit");
        setTemplateBannerDismissed(false);
      } else {
        setOpenedTemplateName(null);
        setTemplateBannerDismissed(false);
        if (result.unauthenticatedOrgCount > 0) {
          setWorkbookNotice(
            `Opened ${result.status.name} offline — ${result.unauthenticatedOrgCount} Org Connection${
              result.unauthenticatedOrgCount === 1 ? "" : "s"
            } unauthenticated locally. Cached Datasets and Reports are ready to explore; remap before refreshing.`,
          );
        } else {
          setWorkbookNotice(`Opened ${result.status.name}`);
        }
      }
    } catch (err) {
      setWorkbookError(errorMessage(err));
    } finally {
      setWorkbookBusy(false);
    }
  }, [workbookBusy, running, loadPreview]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "F5" && activeView === "queries") {
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (editorMode === "derived-table") {
          void handleSaveDerivedTable();
        } else {
          void handleRunQuery();
        }
      } else if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        void handleSaveWorkbook(event.shiftKey);
      } else if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        void handleOpenWorkbook();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    handleRunQuery,
    handleSaveDerivedTable,
    handleSaveWorkbook,
    handleOpenWorkbook,
    activeView,
    editorMode,
  ]);

  const handleCancelQuery = async () => {
    const runId = activeRunIdRef.current;
    if (!runId) return;
    try {
      await cancelQuery(runId);
    } catch (err) {
      setQueryError(errorMessage(err));
    }
  };

  const handleSelectQuery = async (query: QueryDefinition) => {
    setEditorMode("query");
    setSelectedDerivedTableId(null);
    setSelectedQueryId(query.id);
    setDatasetName(query.name);
    setSoql(query.soql);
    setMaxRowsInput(String(query.maxRows));
    setSelectedOrgId(query.orgConnectionId);
    setQueryError(null);
    setActiveView("queries");

    if (snapshot.datasets.some((d) => d.id === query.id)) {
      await loadPreview(query.id, 0);
    } else {
      setPreview(null);
    }
  };

  const handleCreateRelationship = async (input: RelationshipInput) => {
    await createRelationship(input);
    await syncSnapshot();
    setDataVersion((v) => v + 1);
  };

  const handleUpdateRelationship = async (
    relationshipId: string,
    input: RelationshipInput,
  ) => {
    await updateRelationship(relationshipId, input);
    await syncSnapshot();
    setDataVersion((v) => v + 1);
  };

  const handleDeleteRelationship = async (relationshipId: string) => {
    await deleteRelationship(relationshipId);
    await syncSnapshot();
    setDataVersion((v) => v + 1);
  };

  const handleSaveModelLayout = async (
    layout: Record<string, NodePosition>,
  ) => {
    const saved = await saveModelLayout(layout);
    setSnapshot((prev) => ({ ...prev, modelLayout: saved }));
  };

  const handleOpenNewMeasure = (datasetId?: string) => {
    setEditingMeasure(null);
    setMeasureInitialDatasetId(datasetId);
    setMeasureModalOpen(true);
  };

  const handleOpenEditMeasure = (measure: Measure) => {
    setEditingMeasure(measure);
    setMeasureInitialDatasetId(measure.datasetId);
    setMeasureModalOpen(true);
  };

  const handleSaveMeasure = async (
    input: SaveMeasureInput,
    editingId: string | null,
  ) => {
    if (editingId) {
      await updateMeasure(editingId, input);
    } else {
      await createMeasure(input);
    }
    await syncSnapshot();
    setDataVersion((v) => v + 1);
  };

  const handleDeleteMeasure = async (measureId: string) => {
    await deleteMeasure(measureId);
    await syncSnapshot();
    setDataVersion((v) => v + 1);
  };

  const handleOpenNewCalculatedColumn = (datasetId?: string) => {
    setEditingCalcCol(null);
    setCalcColInitialDatasetId(datasetId);
    setCalcColModalOpen(true);
  };

  const handleOpenEditCalculatedColumn = (column: CalculatedColumn) => {
    setEditingCalcCol(column);
    setCalcColInitialDatasetId(column.datasetId);
    setCalcColModalOpen(true);
  };

  const handleSaveCalculatedColumn = async (
    input: SaveCalculatedColumnInput,
  ) => {
    await saveCalculatedColumn(input);
    await syncSnapshot();
    if (preview) {
      await loadPreview(preview.dataset.id, preview.offset);
    }
    setDataVersion((v) => v + 1);
  };

  const handleDeleteCalculatedColumn = async (calculatedColumnId: string) => {
    await deleteCalculatedColumn(calculatedColumnId);
    await syncSnapshot();
    if (preview) {
      await loadPreview(preview.dataset.id, preview.offset);
    }
    setDataVersion((v) => v + 1);
  };

  const handleCreateReport = async (name: string) => {
    const created = await createReport(name);
    await syncReports();
    return created;
  };

  const handleRenameReport = async (reportId: string, name: string) => {
    const renamed = await renameReport(reportId, name);
    await syncReports();
    return renamed;
  };

  const handleDeleteReport = async (reportId: string) => {
    await deleteReport(reportId);
    await syncReports();
    await syncSnapshot();
  };

  const handleCreatePage = async (reportId: string, name: string) => {
    const page = await createPage(reportId, name);
    await syncReports();
    return page.id;
  };

  const handleRenamePage = async (
    reportId: string,
    pageId: string,
    name: string,
  ) => {
    const renamed = await renamePage(reportId, pageId, name);
    await syncReports();
    return renamed;
  };

  const handleReorderPages = async (reportId: string, pageIds: string[]) => {
    await reorderPages(reportId, pageIds);
    await syncReports();
  };

  const handleDeletePage = async (reportId: string, pageId: string) => {
    await deletePage(reportId, pageId);
    await syncReports();
    await syncSnapshot();
  };

  const handleUpdatePageDrillThrough = async (
    reportId: string,
    pageId: string,
    drillThroughFields: FieldRef[],
    drillThroughKeepFilters: boolean,
  ) => {
    const step = await updatePageDrillThrough(
      reportId,
      pageId,
      drillThroughFields,
      drillThroughKeepFilters,
    );
    setReports(step.reports);
    setReportHistory(step.history);
    await syncSnapshot();
  };

  const handleSaveVisual = async (
    reportId: string,
    pageId: string,
    visual: VisualInput,
  ) => {
    const saved = await saveVisual(reportId, pageId, visual);
    await syncReports();
    await syncSnapshot();
    return saved;
  };

  const handleDuplicateVisual = async (
    reportId: string,
    pageId: string,
    visualId: string,
  ) => {
    const copy = await duplicateVisual(reportId, pageId, visualId);
    await syncReports();
    await syncSnapshot();
    return copy;
  };

  const handleDeleteVisual = async (
    reportId: string,
    pageId: string,
    visualId: string,
  ) => {
    await deleteVisual(reportId, pageId, visualId);
    await syncReports();
    await syncSnapshot();
  };

  const handleReorderVisuals = async (
    reportId: string,
    pageId: string,
    visualIds: string[],
  ) => {
    await reorderVisuals(reportId, pageId, visualIds);
    await syncReports();
  };

  const handleSaveSlicer = async (
    reportId: string,
    pageId: string,
    slicer: SlicerInput,
  ) => {
    const saved = await saveSlicer(reportId, pageId, slicer);
    await syncReports();
    await syncSnapshot();
    return saved;
  };

  const handleDeleteSlicer = async (
    reportId: string,
    pageId: string,
    slicerId: string,
  ) => {
    await deleteSlicer(reportId, pageId, slicerId);
    await syncReports();
    await syncSnapshot();
  };

  const handleClearPageSlicers = async (reportId: string, pageId: string) => {
    await clearPageSlicers(reportId, pageId);
    await syncReports();
    await syncSnapshot();
  };

  const handleUndoReport = async () => {
    if (historyBusyRef.current) return;
    historyBusyRef.current = true;
    try {
      const step = await undoReportChange();
      setReports(step.reports);
      setReportHistory(step.history);
      await syncSnapshot();
    } finally {
      historyBusyRef.current = false;
    }
  };

  const handleRedoReport = async () => {
    if (historyBusyRef.current) return;
    historyBusyRef.current = true;
    try {
      const step = await redoReportChange();
      setReports(step.reports);
      setReportHistory(step.history);
      await syncSnapshot();
    } finally {
      historyBusyRef.current = false;
    }
  };

  const derivedTables = snapshot.derivedTables ?? [];
  const measures = snapshot.measures ?? [];
  const calculatedColumns = snapshot.calculatedColumns ?? [];
  const activeDerivedTable =
    derivedTables.find((d) => d.id === selectedDerivedTableId) ?? null;
  const activeDerivedSummary =
    snapshot.datasets.find((d) => d.id === selectedDerivedTableId) ?? null;

  const modelWarningCount = snapshot.warnings.filter(
    (w) =>
      w.targetKind === "relationship" ||
      w.targetKind === "derivedTable" ||
      w.targetKind === "measure",
  ).length;
  const visualWarningCount = snapshot.warnings.filter(
    (w) =>
      w.targetKind === "visual" ||
      w.targetKind === "slicer" ||
      w.targetKind === "page",
  ).length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-950 text-slate-100">
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-slate-800 px-5 py-3">
        <div className="flex items-center gap-5">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 font-semibold text-sky-400">
              SB
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight">soql-bi</h1>
              <p
                title={workbookStatus.path ?? undefined}
                className="max-w-xs truncate text-xs text-slate-400"
              >
                {workbookStatus.name} · Local SOQL Data Model
              </p>
            </div>
          </div>

          <div
            role="group"
            aria-label="Workbook actions"
            className="flex items-center gap-1.5 text-xs"
          >
            <button
              type="button"
              disabled={workbookBusy || running}
              onClick={() => void handleOpenWorkbook()}
              className="rounded-md border border-slate-700 bg-slate-900/70 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
            >
              Open…
            </button>
            <button
              type="button"
              disabled={workbookBusy || running}
              onClick={() => void handleSaveWorkbook(false)}
              className="rounded-md border border-sky-500/50 bg-sky-500/15 px-2.5 py-1 font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
            >
              Save
            </button>
            <button
              type="button"
              disabled={workbookBusy || running}
              onClick={() => void handleSaveWorkbook(true)}
              className="rounded-md border border-slate-700 bg-slate-900/70 px-2.5 py-1 font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              Save As…
            </button>
            <button
              type="button"
              disabled={workbookBusy || running}
              onClick={() => void handleExportTemplate()}
              className="rounded-md border border-slate-700 bg-slate-900/70 px-2.5 py-1 font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              Export Template…
            </button>
          </div>

          <nav
            aria-label="Workbook views"
            className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/70 p-1 text-xs"
          >
            <button
              type="button"
              onClick={() => setActiveView("queries")}
              className={`rounded-md px-3 py-1 font-medium transition ${
                activeView === "queries"
                  ? "bg-sky-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              Queries ({snapshot.queries.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveView("data-model")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                activeView === "data-model"
                  ? "bg-sky-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              Data Model ({snapshot.relationships.length})
              {modelWarningCount > 0 && (
                <span className="rounded-full bg-amber-400 px-1.5 text-[10px] font-bold text-slate-950">
                  {modelWarningCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveView("reports")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
                activeView === "reports"
                  ? "bg-sky-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              Reports ({reports.length})
              {visualWarningCount > 0 && (
                <span className="rounded-full bg-amber-400 px-1.5 text-[10px] font-bold text-slate-950">
                  {visualWarningCount}
                </span>
              )}
            </button>
          </nav>
        </div>

        <div className="text-xs">
          {healthState.status === "loading" && (
            <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-slate-300">
              Starting analytical engine…
            </span>
          )}
          {healthState.status === "ready" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              DuckDB {healthState.health.duckdbVersion} · Ready
            </span>
          )}
          {healthState.status === "error" && (
            <span
              role="alert"
              className="inline-flex items-center gap-2 rounded-full border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-rose-300"
            >
              Engine error: {healthState.message}
            </span>
          )}
        </div>
      </header>

      {openedTemplateName && !templateBannerDismissed && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-500/10 px-5 py-2 text-xs text-amber-100"
        >
          <span>
            Opened Template{" "}
            <span className="font-semibold">{openedTemplateName}</span> — map
            Org Connections and run Refresh All to load data.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={discoveringOrgs}
              onClick={() => {
                setActiveView("queries");
                void handleDiscoverOrgs();
              }}
              className="rounded border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:opacity-40"
            >
              Map Org Connections
            </button>
            <button
              type="button"
              disabled={running || snapshot.queries.length === 0}
              onClick={() => void handleRefreshAll()}
              className="rounded border border-sky-400/50 bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-medium text-sky-100 hover:bg-sky-500/30 disabled:opacity-40"
            >
              Refresh All Now
            </button>
            <button
              type="button"
              aria-label="Dismiss template banner"
              onClick={() => setTemplateBannerDismissed(true)}
              className="rounded px-1.5 py-0.5 text-amber-200 hover:bg-amber-500/20"
            >
              ×
            </button>
          </div>
        </div>
      )}

      {(workbookNotice || workbookError) && (
        <div
          role={workbookError ? "alert" : "status"}
          className={`flex shrink-0 items-center justify-between gap-3 border-b px-5 py-2 text-xs ${
            workbookError
              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
              : "border-sky-500/30 bg-sky-500/10 text-sky-200"
          }`}
        >
          <span>{workbookError ?? workbookNotice}</span>
          <button
            type="button"
            aria-label="Dismiss workbook notice"
            onClick={() => {
              setWorkbookNotice(null);
              setWorkbookError(null);
            }}
            className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800"
          >
            ×
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-r border-slate-800 bg-slate-900/40 p-4">
          <OrgConnectionsPanel
            orgConnections={orgConnections}
            selectedOrgId={selectedOrgId}
            discoveredOrgs={discoveredOrgs}
            discovering={discoveringOrgs}
            error={orgError}
            onSelectOrg={setSelectedOrgId}
            onDiscover={handleDiscoverOrgs}
            onImport={handleImportOrg}
            onRemap={handleRemapOrg}
          />

          <QueriesSidebarSection
            queries={snapshot.queries}
            datasets={snapshot.datasets}
            selectedQueryId={editorMode === "query" ? selectedQueryId : null}
            warnings={snapshot.warnings}
            queryLimitWarning={snapshot.queryLimitWarning}
            busy={running}
            onNewQuery={handleNewQuery}
            onSelectQuery={handleSelectQuery}
            onRefreshQuery={handleRefreshSingle}
            onRefreshAll={handleRefreshAll}
            onDeleteQuery={handleDeleteQuery}
          />

          <DerivedTablesSidebarSection
            derivedTables={derivedTables}
            datasets={snapshot.datasets}
            selectedDerivedTableId={
              editorMode === "derived-table" ? selectedDerivedTableId : null
            }
            busy={running || savingDerivedTable}
            onNewDerivedTable={handleNewDerivedTable}
            onSelectDerivedTable={(dt) => void handleSelectDerivedTable(dt)}
            onRefreshDerivedTable={(id) => void handleRefreshDerivedTable(id)}
            onDeleteDerivedTable={(id) => void handleDeleteDerivedTable(id)}
          />
        </aside>

        {activeView !== "queries" ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {(running || queryError) && (
              <div className="space-y-2 border-b border-slate-800 bg-slate-900/60 px-5 py-2.5 text-xs">
                {running && (
                  <div className="flex items-center justify-between gap-3 text-sky-200">
                    <span>
                      {progress
                        ? `Refreshing ${progress.datasetName} — page ${progress.page}, ${progress.rowsFetched.toLocaleString()}${
                            progress.totalSize !== null
                              ? ` / ${progress.totalSize.toLocaleString()}`
                              : ""
                          } rows`
                        : "Refreshing Datasets…"}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelQuery}
                      className="rounded border border-rose-500/60 bg-rose-500/15 px-2.5 py-0.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25"
                    >
                      Cancel
                    </button>
                  </div>
                )}
                {queryError && (
                  <div
                    role="alert"
                    className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-rose-200"
                  >
                    {queryError}
                  </div>
                )}
              </div>
            )}
            {activeView === "data-model" ? (
              <DataModelView
                datasets={snapshot.datasets}
                measures={measures}
                calculatedColumns={calculatedColumns}
                relationships={snapshot.relationships}
                warnings={snapshot.warnings}
                fiscalCalendar={fiscalCalendar}
                modelLayout={snapshot.modelLayout}
                onSaveModelLayout={handleSaveModelLayout}
                onSaveFiscalCalendar={handleSaveFiscalCalendar}
                onCreateRelationship={handleCreateRelationship}
                onUpdateRelationship={handleUpdateRelationship}
                onDeleteRelationship={handleDeleteRelationship}
                onNewDerivedTable={handleNewDerivedTable}
                onEditDerivedTable={(id) => {
                  const found = derivedTables.find((d) => d.id === id);
                  if (found) {
                    void handleSelectDerivedTable(found);
                  }
                }}
                onNewMeasure={handleOpenNewMeasure}
                onEditMeasure={handleOpenEditMeasure}
                onDeleteMeasure={handleDeleteMeasure}
                onNewCalculatedColumn={handleOpenNewCalculatedColumn}
                onEditCalculatedColumn={handleOpenEditCalculatedColumn}
                onDeleteCalculatedColumn={handleDeleteCalculatedColumn}
              />
            ) : (
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center text-xs text-slate-400">
                    Loading Report builder…
                  </div>
                }
              >
                <ReportView
                  reports={reports}
                  reportHistory={reportHistory}
                  datasets={snapshot.datasets}
                  measures={measures}
                  warnings={snapshot.warnings}
                  dataVersion={dataVersion}
                  workbookSessionKey={workbookSessionKey}
                  fiscalCalendar={fiscalCalendar}
                  onSaveFiscalCalendar={handleSaveFiscalCalendar}
                  pageFiltersByKey={pageFiltersByKey}
                  onChangePageFilters={setPageFiltersByKey}
                  onCreateReport={handleCreateReport}
                  onRenameReport={handleRenameReport}
                  onDeleteReport={handleDeleteReport}
                  onCreatePage={handleCreatePage}
                  onRenamePage={handleRenamePage}
                  onReorderPages={handleReorderPages}
                  onDeletePage={handleDeletePage}
                  onUpdatePageDrillThrough={handleUpdatePageDrillThrough}
                  onSaveVisual={handleSaveVisual}
                  onDuplicateVisual={handleDuplicateVisual}
                  onDeleteVisual={handleDeleteVisual}
                  onReorderVisuals={handleReorderVisuals}
                  onSaveSlicer={handleSaveSlicer}
                  onDeleteSlicer={handleDeleteSlicer}
                  onClearPageSlicers={handleClearPageSlicers}
                  onUndoReport={handleUndoReport}
                  onRedoReport={handleRedoReport}
                  onNewMeasure={handleOpenNewMeasure}
                  onEditMeasure={handleOpenEditMeasure}
                />
              </Suspense>
            )}
          </div>
        ) : (
          <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-hidden p-5">
            {editorMode === "derived-table" ? (
              <Suspense
                fallback={
                  <div className="flex h-44 items-center justify-center rounded-xl border border-slate-800 bg-slate-900/40 text-xs text-slate-400">
                    Loading Derived Table editor…
                  </div>
                }
              >
                <DerivedTablePanel
                  activeDerivedTableId={selectedDerivedTableId}
                  name={derivedTableName}
                  sql={derivedTableSql}
                  datasets={snapshot.datasets}
                  activeSummary={activeDerivedSummary}
                  lastDriftError={activeDerivedTable?.lastError ?? null}
                  saving={savingDerivedTable}
                  error={derivedTableError}
                  onChangeName={setDerivedTableName}
                  onChangeSql={setDerivedTableSql}
                  onSaveAndRun={() => void handleSaveDerivedTable()}
                />
              </Suspense>
            ) : (
              <QueryPanel
                orgConnections={orgConnections}
                selectedOrgId={selectedOrgId}
                schemaProvider={schemaProvider}
                activeQueryId={selectedQueryId}
                datasetName={datasetName}
                soql={soql}
                maxRowsInput={maxRowsInput}
                running={running}
                progress={progress}
                error={queryError}
                onSelectOrg={setSelectedOrgId}
                onChangeDatasetName={setDatasetName}
                onChangeSoql={setSoql}
                onChangeMaxRows={setMaxRowsInput}
                onSaveQuery={handleSaveQuery}
                onRun={handleRunQuery}
                onCancel={handleCancelQuery}
              />
            )}

            {preview ? (
              <DatasetPreviewTable
                preview={preview}
                loading={loadingPreview}
                onPageChange={(nextOffset) =>
                  loadPreview(preview.dataset.id, nextOffset)
                }
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/20 p-8 text-center">
                <p className="text-sm font-medium text-slate-300">
                  No Dataset loaded yet
                </p>
                <p className="mt-1 max-w-md text-xs text-slate-500">
                  Import a local Salesforce CLI org on the left, enter a
                  read-only SOQL Query above, and press F5 or click Run Query to
                  materialize a typed DuckDB Dataset.
                </p>
              </div>
            )}
          </main>
        )}
      </div>

      {measureModalOpen && (
        <Suspense fallback={null}>
          <MeasureEditorModal
            open={measureModalOpen}
            editingMeasure={editingMeasure}
            initialDatasetId={measureInitialDatasetId}
            datasets={snapshot.datasets}
            measures={measures}
            onClose={() => setMeasureModalOpen(false)}
            onSave={handleSaveMeasure}
            onDelete={handleDeleteMeasure}
          />
        </Suspense>
      )}

      {calcColModalOpen && (
        <Suspense fallback={null}>
          <CalculatedColumnModal
            open={calcColModalOpen}
            editingColumn={editingCalcCol}
            initialDatasetId={calcColInitialDatasetId}
            datasets={snapshot.datasets}
            onClose={() => setCalcColModalOpen(false)}
            onSave={handleSaveCalculatedColumn}
            onDelete={handleDeleteCalculatedColumn}
          />
        </Suspense>
      )}
    </div>
  );
}
