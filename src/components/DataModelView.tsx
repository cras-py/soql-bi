import { useEffect, useState } from "react";
import type {
  DatasetSummary,
  FilterDirection,
  Relationship,
  RelationshipInput,
  SchemaDriftWarning,
} from "../lib/ipc";

interface DataModelViewProps {
  datasets: DatasetSummary[];
  relationships: Relationship[];
  warnings: SchemaDriftWarning[];
  onCreateRelationship: (input: RelationshipInput) => Promise<void>;
  onUpdateRelationship: (
    relationshipId: string,
    input: RelationshipInput,
  ) => Promise<void>;
  onDeleteRelationship: (relationshipId: string) => Promise<void>;
}

const SELECT_CLASS =
  "w-full appearance-none rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-2.5 pr-7 text-xs text-slate-100 focus:border-sky-500 focus:outline-none";

export function DataModelView({
  datasets,
  relationships,
  warnings,
  onCreateRelationship,
  onUpdateRelationship,
  onDeleteRelationship,
}: DataModelViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [fromDatasetId, setFromDatasetId] = useState<string>("");
  const [fromColumn, setFromColumn] = useState<string>("");
  const [toDatasetId, setToDatasetId] = useState<string>("");
  const [toColumn, setToColumn] = useState<string>("");
  const [filterDirection, setFilterDirection] =
    useState<FilterDirection>("single");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const datasetById = new Map(datasets.map((d) => [d.id, d]));

  useEffect(() => {
    if (datasets.length >= 2 && !fromDatasetId && !toDatasetId) {
      setFromDatasetId(datasets[0].id);
      setFromColumn(datasets[0].columns[0]?.name ?? "");
      setToDatasetId(datasets[1].id);
      setToColumn(datasets[1].columns[0]?.name ?? "");
    }
  }, [datasets, fromDatasetId, toDatasetId]);

  const fromDataset = datasetById.get(fromDatasetId);
  const toDataset = datasetById.get(toDatasetId);

  const handleFromDatasetChange = (id: string) => {
    setFromDatasetId(id);
    const ds = datasetById.get(id);
    setFromColumn(ds?.columns[0]?.name ?? "");
  };

  const handleToDatasetChange = (id: string) => {
    setToDatasetId(id);
    const ds = datasetById.get(id);
    setToColumn(ds?.columns[0]?.name ?? "");
  };

  const resetForm = () => {
    setEditingId(null);
    setFilterDirection("single");
    setFormError(null);
    if (datasets.length >= 2) {
      setFromDatasetId(datasets[0].id);
      setFromColumn(datasets[0].columns[0]?.name ?? "");
      setToDatasetId(datasets[1].id);
      setToColumn(datasets[1].columns[0]?.name ?? "");
    }
  };

  const handleStartEdit = (rel: Relationship) => {
    setEditingId(rel.id);
    setFromDatasetId(rel.fromDatasetId);
    setFromColumn(rel.fromColumn);
    setToDatasetId(rel.toDatasetId);
    setToColumn(rel.toColumn);
    setFilterDirection(rel.filterDirection);
    setFormError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    const input: RelationshipInput = {
      fromDatasetId,
      fromColumn,
      toDatasetId,
      toColumn,
      filterDirection,
    };
    try {
      if (editingId) {
        await onUpdateRelationship(editingId, input);
      } else {
        await onCreateRelationship(input);
      }
      resetForm();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const warningsByRelId = new Map<string, SchemaDriftWarning[]>();
  const brokenColsByDataset = new Map<string, Set<string>>();
  for (const w of warnings) {
    if (w.targetKind === "relationship") {
      const list = warningsByRelId.get(w.targetId) ?? [];
      list.push(w);
      warningsByRelId.set(w.targetId, list);
    }
    const cols = brokenColsByDataset.get(w.datasetId) ?? new Set<string>();
    cols.add(w.missingColumn.toLowerCase());
    brokenColsByDataset.set(w.datasetId, cols);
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

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-100">Data Model</h2>
          <p className="text-xs text-slate-400">
            Define directed Relationships between local Datasets. Filter
            propagation defaults to single-direction (1 → many) with opt-in
            acyclic bidirectional propagation.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300">
            {datasets.length} Datasets
          </span>
          <span className="rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300">
            {relationships.length} Relationships
          </span>
          {warnings.length > 0 && (
            <span className="rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 font-medium text-amber-200">
              {warnings.length} Schema Drift{" "}
              {warnings.length === 1 ? "Warning" : "Warnings"}
            </span>
          )}
        </div>
      </div>

      {warnings.length > 0 && (
        <section
          role="alert"
          className="space-y-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200"
        >
          <h3 className="font-semibold text-amber-100">
            Schema Drift Detected
          </h3>
          <ul className="list-disc space-y-1 pl-4">
            {warnings.map((w, idx) => (
              <li key={`${w.targetId}-${w.missingColumn}-${idx}`}>
                {w.message}
              </li>
            ))}
          </ul>
        </section>
      )}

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
                  value={fromDatasetId}
                  onChange={(e) => handleFromDatasetChange(e.target.value)}
                  className={SELECT_CLASS}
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
                  value={fromColumn}
                  onChange={(e) => setFromColumn(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {(fromDataset?.columns ?? []).map((col) => (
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

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">To Dataset (many)</span>
                <select
                  aria-label="To Dataset"
                  value={toDatasetId}
                  onChange={(e) => handleToDatasetChange(e.target.value)}
                  className={SELECT_CLASS}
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
                  value={toColumn}
                  onChange={(e) => setToColumn(e.target.value)}
                  className={SELECT_CLASS}
                >
                  {(toDataset?.columns ?? []).map((col) => (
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

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-slate-400">Filter Direction</span>
                <select
                  aria-label="Filter Direction"
                  value={filterDirection}
                  onChange={(e) =>
                    setFilterDirection(e.target.value as FilterDirection)
                  }
                  className={SELECT_CLASS}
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
                disabled={submitting || !fromColumn || !toColumn}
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
                        onClick={() => onDeleteRelationship(rel.id)}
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

      {/* Dataset Cards */}
      <section className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Datasets in Model
        </h3>
        {datasets.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 p-4 text-xs text-slate-500">
            No Datasets loaded yet.
          </p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {datasets.map((ds) => {
              const linkedCols = linkedColsByDataset.get(ds.id) ?? new Set();
              const brokenCols = brokenColsByDataset.get(ds.id) ?? new Set();

              return (
                <div
                  key={ds.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/60"
                >
                  <div className="flex items-center justify-between border-b border-slate-800 px-3.5 py-2.5">
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {ds.name}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {ds.rowCount.toLocaleString()} rows
                    </span>
                  </div>
                  <ul className="max-h-56 divide-y divide-slate-800/60 overflow-y-auto text-xs">
                    {ds.columns.map((col) => {
                      const isLinked = linkedCols.has(col.name.toLowerCase());
                      return (
                        <li
                          key={col.name}
                          className="flex items-center justify-between px-3.5 py-1.5"
                        >
                          <span
                            className={`truncate font-mono ${
                              isLinked
                                ? "font-semibold text-sky-300"
                                : "text-slate-200"
                            }`}
                          >
                            {isLinked ? "⚷ " : ""}
                            {col.name}
                          </span>
                          <span className="ml-2 shrink-0 font-mono text-[10px] text-slate-400">
                            {col.duckdbType}
                          </span>
                        </li>
                      );
                    })}
                    {[...brokenCols].map((missing) => (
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
