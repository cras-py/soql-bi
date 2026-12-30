import { useEffect, useState } from "react";
import { CalculatedColumnBadge } from "./CalculatedColumnBadge";
import {
  columnOptionsFor,
  defaultRelationshipInput,
  MODEL_SELECT_CLASS,
  syncRelationshipFormWithDatasets,
  type DataModelContentProps,
} from "./dataModelShared";
import type {
  CalculatedColumn,
  FilterDirection,
  Measure,
  Relationship,
  RelationshipInput,
  SchemaDriftWarning,
} from "../lib/ipc";

export type DataModelListViewProps = DataModelContentProps;

export function DataModelListView({
  datasets,
  measures,
  calculatedColumns,
  relationships,
  warnings,
  onCreateRelationship,
  onUpdateRelationship,
  onDeleteRelationship,
  onEditDerivedTable,
  onNewMeasure,
  onEditMeasure,
  onDeleteMeasure,
  onNewCalculatedColumn,
  onEditCalculatedColumn,
  onDeleteCalculatedColumn,
}: DataModelListViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<RelationshipInput>(() =>
    defaultRelationshipInput(datasets),
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [measureError, setMeasureError] = useState<string | null>(null);
  const [calcColError, setCalcColError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const datasetById = new Map(datasets.map((d) => [d.id, d]));

  // Keep non-editing form selections synchronized when Datasets are added, refreshed, or deleted.
  useEffect(() => {
    if (editingId) return;
    setForm((prev) =>
      syncRelationshipFormWithDatasets(prev, datasets, datasetById),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datasets, editingId]);

  const fromDataset = datasetById.get(form.fromDatasetId);
  const toDataset = datasetById.get(form.toDatasetId);

  const updateEndpointDataset = (side: "from" | "to", id: string) => {
    const ds = datasetById.get(id);
    const firstCol = ds?.columns[0]?.name ?? "";
    setForm((prev) =>
      side === "from"
        ? { ...prev, fromDatasetId: id, fromColumn: firstCol }
        : { ...prev, toDatasetId: id, toColumn: firstCol },
    );
  };

  const resetForm = () => {
    setEditingId(null);
    setForm(defaultRelationshipInput(datasets));
    setFormError(null);
  };

  const handleStartEdit = (rel: Relationship) => {
    setEditingId(rel.id);
    setForm({
      fromDatasetId: rel.fromDatasetId,
      fromColumn: rel.fromColumn,
      toDatasetId: rel.toDatasetId,
      toColumn: rel.toColumn,
      filterDirection: rel.filterDirection,
    });
    setFormError(null);
  };

  const handleDelete = async (relId: string) => {
    setFormError(null);
    try {
      await onDeleteRelationship(relId);
      if (editingId === relId) {
        resetForm();
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteMeasure = async (measureId: string) => {
    if (!onDeleteMeasure) return;
    setMeasureError(null);
    try {
      await onDeleteMeasure(measureId);
    } catch (err) {
      setMeasureError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteCalculatedColumn = async (calculatedColumnId: string) => {
    if (!onDeleteCalculatedColumn) return;
    setCalcColError(null);
    try {
      await onDeleteCalculatedColumn(calculatedColumnId);
    } catch (err) {
      setCalcColError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      if (editingId) {
        await onUpdateRelationship(editingId, form);
      } else {
        await onCreateRelationship(form);
      }
      resetForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const warningsByRelId = new Map<string, SchemaDriftWarning[]>();
  const warningsByMeasureId = new Map<string, SchemaDriftWarning[]>();
  const warningsByCalcColId = new Map<string, SchemaDriftWarning[]>();
  const brokenColsByDataset = new Map<string, Map<string, string>>();
  for (const w of warnings) {
    if (w.targetKind === "relationship") {
      const list = warningsByRelId.get(w.targetId) ?? [];
      list.push(w);
      warningsByRelId.set(w.targetId, list);
    } else if (w.targetKind === "measure") {
      const list = warningsByMeasureId.get(w.targetId) ?? [];
      list.push(w);
      warningsByMeasureId.set(w.targetId, list);
    } else if (w.targetKind === "calculatedColumn") {
      const list = warningsByCalcColId.get(w.targetId) ?? [];
      list.push(w);
      warningsByCalcColId.set(w.targetId, list);
    }
    if (w.missingColumn) {
      const cols =
        brokenColsByDataset.get(w.datasetId) ?? new Map<string, string>();
      cols.set(w.missingColumn.toLowerCase(), w.missingColumn);
      brokenColsByDataset.set(w.datasetId, cols);
    }
  }

  const linkedColsByDataset = new Map<string, Set<string>>();
  for (const rel of relationships) {
    const fromSet =
      linkedColsByDataset.get(rel.fromDatasetId) ?? new Set<string>();
    fromSet.add(rel.fromColumn.toLowerCase());
    linkedColsByDataset.set(rel.fromDatasetId, fromSet);

    const toSet = linkedColsByDataset.get(rel.toDatasetId) ?? new Set<string>();
    toSet.add(rel.toColumn.toLowerCase());
    linkedColsByDataset.set(rel.toDatasetId, toSet);
  }

  const fromColOpts = columnOptionsFor(fromDataset, form.fromColumn);
  const toColOpts = columnOptionsFor(toDataset, form.toColumn);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 pb-5">
      {/* Relationship Editor */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            {editingId ? "Edit Relationship" : "Add Relationship"}
          </h3>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs text-slate-400 hover:text-slate-200"
            >
              Cancel edit
            </button>
          )}
        </div>

        {datasets.length < 2 ? (
          <p className="text-xs text-slate-400">
            Load at least two Datasets in the Queries tab to define a
            Relationship between them.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3">
            <div className="grid gap-3 md:grid-cols-5">
              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">From Dataset (1)</span>
                <select
                  aria-label="From Dataset"
                  value={form.fromDatasetId}
                  onChange={(e) =>
                    updateEndpointDataset("from", e.target.value)
                  }
                  className={MODEL_SELECT_CLASS}
                >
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

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">From Column</span>
                <select
                  aria-label="From Column"
                  value={form.fromColumn}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, fromColumn: e.target.value }))
                  }
                  className={MODEL_SELECT_CLASS}
                >
                  {fromColOpts.missingSelected && (
                    <option
                      value={fromColOpts.missingSelected}
                      className="bg-slate-950 text-amber-300"
                    >
                      ⚠ {fromColOpts.missingSelected} (missing)
                    </option>
                  )}
                  {fromColOpts.cols.map((col) => (
                    <option
                      key={col.name}
                      value={col.name}
                      className="bg-slate-950 text-slate-100"
                    >
                      {col.name}
                      {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">To Dataset (many)</span>
                <select
                  aria-label="To Dataset"
                  value={form.toDatasetId}
                  onChange={(e) => updateEndpointDataset("to", e.target.value)}
                  className={MODEL_SELECT_CLASS}
                >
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

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">To Column</span>
                <select
                  aria-label="To Column"
                  value={form.toColumn}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, toColumn: e.target.value }))
                  }
                  className={MODEL_SELECT_CLASS}
                >
                  {toColOpts.missingSelected && (
                    <option
                      value={toColOpts.missingSelected}
                      className="bg-slate-950 text-amber-300"
                    >
                      ⚠ {toColOpts.missingSelected} (missing)
                    </option>
                  )}
                  {toColOpts.cols.map((col) => (
                    <option
                      key={col.name}
                      value={col.name}
                      className="bg-slate-950 text-slate-100"
                    >
                      {col.name}
                      {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">Filter Direction</span>
                <select
                  aria-label="Filter Direction"
                  value={form.filterDirection}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      filterDirection: e.target.value as FilterDirection,
                    }))
                  }
                  className={MODEL_SELECT_CLASS}
                >
                  <option
                    value="single"
                    className="bg-slate-950 text-slate-100"
                  >
                    Single (1 → many)
                  </option>
                  <option
                    value="bidirectional"
                    className="bg-slate-950 text-slate-100"
                  >
                    Bidirectional (1 ↔ many)
                  </option>
                </select>
              </label>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {formError}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submitting || !form.fromColumn || !form.toColumn}
                className="rounded-md bg-sky-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              >
                {editingId ? "Update Relationship" : "Add Relationship"}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Defined Relationships List */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Relationships
        </h3>
        {relationships.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
            No Relationships defined yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {relationships.map((rel) => {
              const fromName =
                datasetById.get(rel.fromDatasetId)?.name ?? rel.fromDatasetId;
              const toName =
                datasetById.get(rel.toDatasetId)?.name ?? rel.toDatasetId;
              const relWarnings = warningsByRelId.get(rel.id) ?? [];
              const isBidir = rel.filterDirection === "bidirectional";

              return (
                <li
                  key={rel.id}
                  className={`rounded-xl border p-3.5 text-xs ${
                    relWarnings.length > 0
                      ? "border-amber-500/50 bg-amber-500/5"
                      : "border-slate-800 bg-slate-900/50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-100">
                        {fromName}.{rel.fromColumn}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 font-sans text-[11px] font-medium ${
                          isBidir
                            ? "border border-violet-500/40 bg-violet-500/15 text-violet-200"
                            : "border border-sky-500/40 bg-sky-500/15 text-sky-200"
                        }`}
                      >
                        {isBidir ? "1 ↔ many (Bidirectional)" : "1 → many"}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-100">
                        {toName}.{rel.toColumn}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(rel)}
                        className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(rel.id)}
                        className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  {relWarnings.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-amber-500/30 pt-2 text-[11px] text-amber-200">
                      {relWarnings.map((w, idx) => (
                        <p key={idx}>⚠ {w.message}</p>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Defined Measures List (Grouped by Home Dataset / Derived Table) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Measures ({measures.length})
          </h3>
        </div>
        {measureError && (
          <div
            role="alert"
            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {measureError}
          </div>
        )}
        {measures.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
            No Measures defined yet. Create reusable DuckDB aggregate
            expressions (such as Win Rate or Pipeline Coverage) anchored to any
            Dataset or Derived Table.
          </p>
        ) : (
          <div className="space-y-3">
            {Array.from(
              measures.reduce((groups, m) => {
                const list = groups.get(m.datasetId) ?? [];
                list.push(m);
                groups.set(m.datasetId, list);
                return groups;
              }, new Map<string, Measure[]>()),
            ).map(([homeId, groupMeasures]) => {
              const homeDs = datasetById.get(homeId);
              const homeName = homeDs?.name ?? homeId;
              return (
                <div
                  key={homeId}
                  className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-900/30 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-200">
                        {homeName}
                      </span>
                      {homeDs?.isDerived && (
                        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-200">
                          Derived
                        </span>
                      )}
                      {!homeDs && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                          Missing
                        </span>
                      )}
                    </div>
                    {onNewMeasure && homeDs && (
                      <button
                        type="button"
                        onClick={() => onNewMeasure(homeId)}
                        className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20"
                      >
                        + Measure on {homeName}
                      </button>
                    )}
                  </div>
                  <ul className="space-y-2">
                    {groupMeasures.map((m) => {
                      const mWarnings = warningsByMeasureId.get(m.id) ?? [];
                      return (
                        <li
                          key={m.id}
                          className={`rounded-lg border p-3 text-xs ${
                            mWarnings.length > 0
                              ? "border-amber-500/50 bg-amber-500/5"
                              : "border-slate-800 bg-slate-900/60"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded bg-emerald-500/20 font-mono text-[11px] font-bold text-emerald-300">
                                Σ
                              </span>
                              <span className="font-semibold text-slate-100">
                                {m.name}
                              </span>
                              {m.numberFormat !== "auto" && (
                                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] capitalize text-emerald-200">
                                  {m.numberFormat}
                                  {m.decimals != null
                                    ? ` (${m.decimals}d)`
                                    : ""}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {onEditMeasure && (
                                <button
                                  type="button"
                                  aria-label={`Edit Measure ${m.name}`}
                                  onClick={() => onEditMeasure(m)}
                                  className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                                >
                                  Edit
                                </button>
                              )}
                              {onDeleteMeasure && (
                                <button
                                  type="button"
                                  aria-label={`Delete Measure ${m.name}`}
                                  onClick={() =>
                                    void handleDeleteMeasure(m.id)
                                  }
                                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                          <p className="mt-2 truncate rounded bg-slate-950/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
                            {m.expression}
                          </p>
                          {mWarnings.length > 0 && (
                            <div className="mt-2 space-y-1 border-t border-amber-500/30 pt-2 text-[11px] text-amber-200">
                              {mWarnings.map((w, idx) => (
                                <p key={idx}>⚠ {w.message}</p>
                              ))}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Defined Calculated Columns List (Grouped by Raw Dataset) */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Calculated Columns ({calculatedColumns.length})
          </h3>
        </div>
        {calcColError && (
          <div
            role="alert"
            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {calcColError}
          </div>
        )}
        {calculatedColumns.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
            No Calculated Columns defined yet. Add per-row DuckDB scalar SQL
            columns directly on raw Datasets.
          </p>
        ) : (
          <div className="space-y-3">
            {Array.from(
              calculatedColumns.reduce((groups, cc) => {
                const list = groups.get(cc.datasetId) ?? [];
                list.push(cc);
                groups.set(cc.datasetId, list);
                return groups;
              }, new Map<string, CalculatedColumn[]>()),
            ).map(([dsId, groupCols]) => {
              const homeDs = datasetById.get(dsId);
              const homeName = homeDs?.name ?? dsId;
              return (
                <div
                  key={dsId}
                  className="space-y-2 rounded-xl border border-slate-800/80 bg-slate-900/30 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-slate-200">
                        {homeName}
                      </span>
                      {!homeDs && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                          Missing
                        </span>
                      )}
                    </div>
                    {onNewCalculatedColumn && homeDs && !homeDs.isDerived && (
                      <button
                        type="button"
                        onClick={() => onNewCalculatedColumn(dsId)}
                        className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                      >
                        + Column on {homeName}
                      </button>
                    )}
                  </div>
                  <ul className="space-y-2">
                    {groupCols.map((cc) => {
                      const ccWarnings = warningsByCalcColId.get(cc.id) ?? [];
                      const hasError =
                        Boolean(cc.lastError) || ccWarnings.length > 0;
                      const materializedMeta = homeDs?.columns.find(
                        (c) =>
                          c.isCalculated &&
                          c.name.toLowerCase() === cc.name.toLowerCase(),
                      );
                      return (
                        <li
                          key={cc.id}
                          className={`rounded-lg border p-3 text-xs ${
                            hasError
                              ? "border-amber-500/50 bg-amber-500/5"
                              : "border-slate-800 bg-slate-900/60"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <span className="inline-flex h-5 shrink-0 items-center justify-center rounded bg-cyan-500/20 px-1.5 font-mono text-[10px] font-bold text-cyan-300">
                                fx
                              </span>
                              <span className="font-mono font-semibold text-slate-100">
                                {cc.name}
                              </span>
                              {materializedMeta && (
                                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-200">
                                  {materializedMeta.duckdbType}
                                </span>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {onEditCalculatedColumn && (
                                <button
                                  type="button"
                                  aria-label={`Edit Calculated Column ${cc.name}`}
                                  onClick={() => onEditCalculatedColumn(cc)}
                                  className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                                >
                                  Edit
                                </button>
                              )}
                              {onDeleteCalculatedColumn && (
                                <button
                                  type="button"
                                  aria-label={`Delete Calculated Column ${cc.name}`}
                                  onClick={() =>
                                    void handleDeleteCalculatedColumn(cc.id)
                                  }
                                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-200 hover:bg-rose-500/20"
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>
                          <p className="mt-2 truncate rounded bg-slate-950/80 px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
                            {cc.expression}
                          </p>
                          {hasError && (
                            <div className="mt-2 space-y-1 border-t border-amber-500/30 pt-2 text-[11px] text-amber-200">
                              {ccWarnings.length > 0 ? (
                                ccWarnings.map((w, idx) => (
                                  <p key={idx}>⚠ {w.message}</p>
                                ))
                              ) : (
                                <p>⚠ {cc.lastError}</p>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Dataset Cards */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Datasets &amp; Derived Tables in Model
        </h3>
        {datasets.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
            No Datasets loaded yet.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {datasets.map((ds) => {
              const linkedCols = linkedColsByDataset.get(ds.id) ?? new Set();
              const brokenCols =
                brokenColsByDataset.get(ds.id) ?? new Map<string, string>();

              return (
                <div
                  key={ds.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/60"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {ds.name}
                      </span>
                      {ds.isDerived && (
                        <span className="shrink-0 rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-200">
                          Derived
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {!ds.isDerived && onNewCalculatedColumn && (
                        <button
                          type="button"
                          aria-label={`Add Calculated Column on ${ds.name}`}
                          onClick={() => onNewCalculatedColumn(ds.id)}
                          className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                        >
                          + fx
                        </button>
                      )}
                      {ds.isDerived && onEditDerivedTable && (
                        <button
                          type="button"
                          aria-label={`Edit Derived Table ${ds.name}`}
                          onClick={() => onEditDerivedTable(ds.id)}
                          className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                        >
                          Edit SQL
                        </button>
                      )}
                      <span className="font-mono text-[11px] text-slate-400">
                        {ds.rowCount.toLocaleString()} rows
                      </span>
                    </div>
                  </div>
                  <ul className="max-h-56 divide-y divide-slate-800/60 overflow-y-auto text-xs">
                    {ds.columns.map((col) => {
                      const isLinked = linkedCols.has(col.name.toLowerCase());
                      const matchingCalc = col.isCalculated
                        ? calculatedColumns.find(
                            (cc) =>
                              cc.datasetId === ds.id &&
                              cc.name.toLowerCase() === col.name.toLowerCase(),
                          )
                        : undefined;
                      return (
                        <li
                          key={col.name}
                          className="flex items-center justify-between px-3.5 py-1.5"
                        >
                          <span
                            className={`inline-flex min-w-0 items-center gap-1.5 truncate font-mono ${
                              isLinked
                                ? "font-semibold text-sky-300"
                                : "text-slate-200"
                            }`}
                          >
                            {col.isCalculated && <CalculatedColumnBadge />}
                            <span className="truncate">
                              {isLinked ? "⚷ " : ""}
                              {col.name}
                            </span>
                          </span>
                          <span className="ml-2 flex shrink-0 items-center gap-1.5 font-mono text-[10px] text-slate-400">
                            {matchingCalc && onEditCalculatedColumn && (
                              <button
                                type="button"
                                aria-label={`Edit ${ds.name}.${col.name}`}
                                onClick={() =>
                                  onEditCalculatedColumn(matchingCalc)
                                }
                                className="rounded px-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                              >
                                ✎
                              </button>
                            )}
                            {col.duckdbType}
                          </span>
                        </li>
                      );
                    })}
                    {[...brokenCols.values()].map((missing) => (
                      <li
                        key={`missing-${missing}`}
                        className="flex items-center justify-between bg-amber-500/10 px-3.5 py-1.5 text-amber-200"
                      >
                        <span className="font-mono">⚠ {missing}</span>
                        <span className="text-[10px]">missing</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
