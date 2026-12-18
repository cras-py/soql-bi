import { useState } from "react";
import type {
  Aggregation,
  DatasetSummary,
  SortDirection,
  Visual,
  VisualConfig,
  VisualInput,
} from "../lib/ipc";

interface VisualConfigFormProps {
  datasets: DatasetSummary[];
  initialKind: "table" | "barChart";
  editingVisual: Visual | null;
  onSave: (input: VisualInput) => Promise<void>;
  onCancel: () => void;
}

const SELECT_CLASS =
  "w-full appearance-none rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-2.5 pr-7 text-xs text-slate-100 focus:border-sky-500 focus:outline-none";

function isNumericType(duckdbType: string): boolean {
  const upper = duckdbType.toUpperCase();
  return (
    upper === "BIGINT" || upper === "DOUBLE" || upper.startsWith("DECIMAL")
  );
}

function deriveDatasetDefaults(ds: DatasetSummary | null) {
  const cols = ds?.columns ?? [];
  const defaultCols = cols.slice(0, 6).map((c) => c.name);
  const defaultDim =
    cols.find((c) => !isNumericType(c.duckdbType))?.name ??
    cols[0]?.name ??
    "";
  const numericCol = cols.find((c) => isNumericType(c.duckdbType));
  const defaultMeasure = numericCol?.name ?? cols[0]?.name ?? "";
  const defaultAgg: Aggregation = numericCol ? "sum" : "count";
  return { defaultCols, defaultDim, defaultMeasure, defaultAgg };
}

function hasColumn(ds: DatasetSummary | null, colName: string): boolean {
  if (!ds || !colName) return false;
  return ds.columns.some(
    (c) => c.name.toLowerCase() === colName.toLowerCase(),
  );
}

export function VisualConfigForm({
  datasets,
  initialKind,
  editingVisual,
  onSave,
  onCancel,
}: VisualConfigFormProps) {
  const initialConfig = editingVisual?.config;
  const [kind, setKind] = useState<"table" | "barChart">(
    initialConfig?.kind ?? initialKind,
  );
  const [title, setTitle] = useState(
    editingVisual?.title ??
      (initialKind === "table" ? "Data Table" : "Bar Chart"),
  );
  const [colSpan, setColSpan] = useState(editingVisual?.layout.colSpan ?? 6);
  const [rowSpan, setRowSpan] = useState(editingVisual?.layout.rowSpan ?? 1);

  const initialDsId = initialConfig?.datasetId ?? datasets[0]?.id ?? "";
  const [datasetId, setDatasetId] = useState(initialDsId);
  const selectedDs = datasets.find((d) => d.id === datasetId) ?? null;
  const isDatasetMissing = datasetId !== "" && selectedDs === null;
  const defaults = deriveDatasetDefaults(selectedDs);

  // Table config state
  const [selectedColumns, setSelectedColumns] = useState<string[]>(
    initialConfig?.kind === "table"
      ? initialConfig.columns
      : defaults.defaultCols,
  );
  const [sortBy, setSortBy] = useState<string>(
    initialConfig?.kind === "table" ? (initialConfig.sortBy ?? "") : "",
  );
  const [sortDirection, setSortDirection] = useState<SortDirection>(
    initialConfig?.sortDirection ?? "desc",
  );
  const [pageSizeInput, setPageSizeInput] = useState<string>(
    String(initialConfig?.kind === "table" ? initialConfig.pageSize : 50),
  );

  // Bar Chart config state
  const [dimension, setDimension] = useState<string>(
    initialConfig?.kind === "barChart"
      ? initialConfig.dimension
      : defaults.defaultDim,
  );
  const [measureColumn, setMeasureColumn] = useState<string>(
    initialConfig?.kind === "barChart"
      ? initialConfig.measureColumn
      : defaults.defaultMeasure,
  );
  const [aggregation, setAggregation] = useState<Aggregation>(
    initialConfig?.kind === "barChart"
      ? initialConfig.aggregation
      : defaults.defaultAgg,
  );
  const [limitInput, setLimitInput] = useState<string>(
    String(initialConfig?.kind === "barChart" ? initialConfig.limit : 25),
  );

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleDatasetChange = (nextId: string) => {
    setDatasetId(nextId);
    const ds = datasets.find((d) => d.id === nextId) ?? null;
    const next = deriveDatasetDefaults(ds);
    setSelectedColumns(next.defaultCols);
    setSortBy("");
    setDimension(next.defaultDim);
    setMeasureColumn(next.defaultMeasure);
    setAggregation(next.defaultAgg);
  };

  const toggleColumn = (colName: string) => {
    setSelectedColumns((prev) =>
      prev.includes(colName)
        ? prev.filter((c) => c !== colName)
        : [...prev, colName],
    );
  };

  const missingSelectedColumns = selectedColumns.filter(
    (col) => !hasColumn(selectedDs, col),
  );
  const isSortByMissing = sortBy !== "" && !hasColumn(selectedDs, sortBy);
  const isDimensionMissing =
    dimension !== "" && !hasColumn(selectedDs, dimension);
  const isMeasureMissing =
    measureColumn !== "" && !hasColumn(selectedDs, measureColumn);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!selectedDs) {
      setError("Select a valid Dataset first.");
      return;
    }

    if (kind === "table") {
      if (selectedDs.columns.length > 0 && selectedColumns.length === 0) {
        setError("Select at least one column for this Table Visual.");
        return;
      }
      if (missingSelectedColumns.length > 0) {
        setError(
          `Remove missing column(s) first: ${missingSelectedColumns.join(", ")}.`,
        );
        return;
      }
      if (isSortByMissing) {
        setError(`Sort column \`${sortBy}\` is missing; pick another column or None.`);
        return;
      }
    } else {
      if (!dimension || isDimensionMissing) {
        setError("Select a valid Dimension column.");
        return;
      }
      if (!measureColumn || isMeasureMissing) {
        setError("Select a valid Measure Field column.");
        return;
      }
      const measureMeta = selectedDs.columns.find(
        (c) => c.name.toLowerCase() === measureColumn.toLowerCase(),
      );
      if (
        aggregation !== "count" &&
        measureMeta &&
        !isNumericType(measureMeta.duckdbType)
      ) {
        setError(
          `${aggregation.toUpperCase()} requires a numeric column, but \`${measureMeta.name}\` has type ${measureMeta.duckdbType}. Switch to COUNT or pick a numeric field.`,
        );
        return;
      }
    }

    const parsedPageSize = Math.min(
      500,
      Math.max(5, Number.parseInt(pageSizeInput, 10) || 50),
    );
    const parsedLimit = Math.min(
      200,
      Math.max(1, Number.parseInt(limitInput, 10) || 25),
    );

    const config: VisualConfig =
      kind === "table"
        ? {
            kind: "table",
            datasetId: selectedDs.id,
            columns: selectedColumns,
            sortBy: sortBy || null,
            sortDirection,
            pageSize: parsedPageSize,
          }
        : {
            kind: "barChart",
            datasetId: selectedDs.id,
            dimension,
            measureColumn,
            aggregation,
            sortDirection,
            limit: parsedLimit,
          };

    setSaving(true);
    try {
      await onSave({
        id: editingVisual?.id ?? null,
        title,
        layout: { colSpan, rowSpan },
        config,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4 rounded-xl border border-sky-500/40 bg-slate-900/90 p-4 text-xs"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-sky-300">
          {editingVisual ? "Edit Visual" : "Add Visual"}
        </h3>
        <button
          type="button"
          onClick={onCancel}
          className="text-slate-400 hover:text-slate-200"
        >
          Cancel
        </button>
      </div>

      <div className="grid gap-3 md:grid-cols-5">
        <label className="flex flex-col gap-1 md:col-span-2">
          <span className="text-slate-400">Title</span>
          <input
            aria-label="Visual Title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-slate-400">Visual Type</span>
          <select
            aria-label="Visual Type"
            value={kind}
            onChange={(e) => setKind(e.target.value as "table" | "barChart")}
            className={SELECT_CLASS}
          >
            <option value="table" className="bg-slate-950 text-slate-100">
              Table
            </option>
            <option value="barChart" className="bg-slate-950 text-slate-100">
              Bar Chart
            </option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-slate-400">Dataset</span>
          <select
            aria-label="Visual Dataset"
            value={datasetId}
            onChange={(e) => handleDatasetChange(e.target.value)}
            className={SELECT_CLASS}
          >
            {isDatasetMissing && (
              <option value={datasetId} className="bg-slate-950 text-amber-300">
                Missing Dataset ({datasetId})
              </option>
            )}
            {datasets.map((ds) => (
              <option
                key={ds.id}
                value={ds.id}
                className="bg-slate-950 text-slate-100"
              >
                {ds.name}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Width</span>
            <select
              aria-label="Visual Width"
              value={colSpan}
              onChange={(e) => setColSpan(Number(e.target.value))}
              className={SELECT_CLASS}
            >
              <option value={4} className="bg-slate-950 text-slate-100">
                1/3 (4)
              </option>
              <option value={6} className="bg-slate-950 text-slate-100">
                1/2 (6)
              </option>
              <option value={8} className="bg-slate-950 text-slate-100">
                2/3 (8)
              </option>
              <option value={12} className="bg-slate-950 text-slate-100">
                Full (12)
              </option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Height</span>
            <select
              aria-label="Visual Height"
              value={rowSpan}
              onChange={(e) => setRowSpan(Number(e.target.value))}
              className={SELECT_CLASS}
            >
              <option value={1} className="bg-slate-950 text-slate-100">
                1×
              </option>
              <option value={2} className="bg-slate-950 text-slate-100">
                2×
              </option>
            </select>
          </label>
        </div>
      </div>

      {kind === "table" ? (
        <div className="space-y-3">
          <div>
            <span className="text-slate-400">Columns</span>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {missingSelectedColumns.map((colName) => (
                <label
                  key={`missing-${colName}`}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-amber-500/60 bg-amber-500/15 px-2 py-1 text-[11px] text-amber-200"
                >
                  <input
                    type="checkbox"
                    checked
                    onChange={() => toggleColumn(colName)}
                    className="accent-amber-500"
                  />
                  <span className="font-mono">{colName} (missing)</span>
                </label>
              ))}
              {(selectedDs?.columns ?? []).map((col) => {
                const checked = selectedColumns.includes(col.name);
                return (
                  <label
                    key={col.name}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                      checked
                        ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                        : "border-slate-800 bg-slate-950 text-slate-400"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleColumn(col.name)}
                      className="accent-sky-500"
                    />
                    <span className="font-mono">{col.name}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-3">
            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Sort By</span>
              <select
                aria-label="Sort By"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
                className={SELECT_CLASS}
              >
                <option value="" className="bg-slate-950 text-slate-400">
                  None
                </option>
                {isSortByMissing && (
                  <option value={sortBy} className="bg-slate-950 text-amber-300">
                    {sortBy} (missing)
                  </option>
                )}
                {(selectedDs?.columns ?? []).map((col) => (
                  <option
                    key={col.name}
                    value={col.name}
                    className="bg-slate-950 text-slate-100"
                  >
                    {col.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Sort Direction</span>
              <select
                aria-label="Table Sort Direction"
                value={sortDirection}
                onChange={(e) =>
                  setSortDirection(e.target.value as SortDirection)
                }
                className={SELECT_CLASS}
              >
                <option value="desc" className="bg-slate-950 text-slate-100">
                  Descending
                </option>
                <option value="asc" className="bg-slate-950 text-slate-100">
                  Ascending
                </option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-slate-400">Rows per Page</span>
              <input
                aria-label="Rows per Page"
                type="number"
                min={5}
                max={500}
                value={pageSizeInput}
                onChange={(e) => setPageSizeInput(e.target.value)}
                className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </label>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-5">
          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Dimension (X-Axis)</span>
            <select
              aria-label="Dimension"
              value={dimension}
              onChange={(e) => setDimension(e.target.value)}
              className={SELECT_CLASS}
            >
              {isDimensionMissing && (
                <option value={dimension} className="bg-slate-950 text-amber-300">
                  {dimension} (missing)
                </option>
              )}
              {(selectedDs?.columns ?? []).map((col) => (
                <option
                  key={col.name}
                  value={col.name}
                  className="bg-slate-950 text-slate-100"
                >
                  {col.name}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Measure Field</span>
            <select
              aria-label="Measure Field"
              value={measureColumn}
              onChange={(e) => setMeasureColumn(e.target.value)}
              className={SELECT_CLASS}
            >
              {isMeasureMissing && (
                <option
                  value={measureColumn}
                  className="bg-slate-950 text-amber-300"
                >
                  {measureColumn} (missing)
                </option>
              )}
              {(selectedDs?.columns ?? []).map((col) => (
                <option
                  key={col.name}
                  value={col.name}
                  className="bg-slate-950 text-slate-100"
                >
                  {col.name} ({col.duckdbType})
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Aggregation</span>
            <select
              aria-label="Aggregation"
              value={aggregation}
              onChange={(e) => setAggregation(e.target.value as Aggregation)}
              className={SELECT_CLASS}
            >
              <option value="sum" className="bg-slate-950 text-slate-100">
                SUM
              </option>
              <option value="count" className="bg-slate-950 text-slate-100">
                COUNT
              </option>
              <option value="avg" className="bg-slate-950 text-slate-100">
                AVG
              </option>
              <option value="min" className="bg-slate-950 text-slate-100">
                MIN
              </option>
              <option value="max" className="bg-slate-950 text-slate-100">
                MAX
              </option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Sort</span>
            <select
              aria-label="Bar Chart Sort Direction"
              value={sortDirection}
              onChange={(e) =>
                setSortDirection(e.target.value as SortDirection)
              }
              className={SELECT_CLASS}
            >
              <option value="desc" className="bg-slate-950 text-slate-100">
                Highest first
              </option>
              <option value="asc" className="bg-slate-950 text-slate-100">
                Lowest first
              </option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-slate-400">Top N Groups</span>
            <input
              aria-label="Top N Groups"
              type="number"
              min={1}
              max={200}
              value={limitInput}
              onChange={(e) => setLimitInput(e.target.value)}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
            />
          </label>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200"
        >
          {error}
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-sky-600 px-4 py-1.5 font-medium text-white hover:bg-sky-500 disabled:opacity-40"
        >
          {editingVisual ? "Save Visual" : "Add to Page"}
        </button>
      </div>
    </form>
  );
}
