import { useEffect, useMemo, useRef, useState } from "react";
import { CodeMirrorSqlEditor } from "./CodeMirrorSqlEditor";
import { createCalculatedColumnCompletionSource } from "../lib/calculatedColumnCompletion";
import { quoteSqlIdentIfNeeded } from "../lib/duckdbSqlCompletion";
import {
  validateCalculatedColumn,
  type CalculatedColumn,
  type CalculatedColumnValidationResult,
  type DatasetSummary,
  type SaveCalculatedColumnInput,
} from "../lib/ipc";

interface CalculatedColumnModalProps {
  open: boolean;
  editingColumn: CalculatedColumn | null;
  initialDatasetId?: string;
  datasets: DatasetSummary[];
  onClose: () => void;
  onSave: (input: SaveCalculatedColumnInput) => Promise<void>;
  onDelete?: (calculatedColumnId: string) => Promise<void>;
}

export function CalculatedColumnModal({
  open,
  editingColumn,
  initialDatasetId,
  datasets,
  onClose,
  onSave,
  onDelete,
}: CalculatedColumnModalProps) {
  const rawDatasets = useMemo(
    () => datasets.filter((d) => !d.isDerived),
    [datasets],
  );

  const [name, setName] = useState("");
  const [datasetId, setDatasetId] = useState("");
  const [expression, setExpression] = useState("");
  const [validation, setValidation] =
    useState<CalculatedColumnValidationResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const validateSeqRef = useRef(0);
  const rawDatasetsRef = useRef(rawDatasets);
  rawDatasetsRef.current = rawDatasets;

  // Initialize only on open or switching edited column so background refreshes never wipe edits.
  useEffect(() => {
    if (!open) return;
    validateSeqRef.current += 1;
    const currentRaw = rawDatasetsRef.current;
    const preferredInitial =
      initialDatasetId && currentRaw.some((d) => d.id === initialDatasetId)
        ? initialDatasetId
        : undefined;
    setName(editingColumn?.name ?? "");
    setDatasetId(
      editingColumn?.datasetId ??
        preferredInitial ??
        currentRaw.find((d) => d.columns.length > 0)?.id ??
        currentRaw[0]?.id ??
        "",
    );
    setExpression(editingColumn?.expression ?? "");
    setValidation(null);
    setValidating(false);
    setError(null);
  }, [open, editingColumn?.id, initialDatasetId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onClose]);

  const targetDataset = rawDatasets.find((d) => d.id === datasetId) ?? null;
  const missingTargetDataset = Boolean(datasetId) && !targetDataset;

  const availableColumns = useMemo(() => {
    if (!targetDataset) return [];
    const editingNameLower = editingColumn?.name.toLowerCase();
    return targetDataset.columns.filter(
      (col) =>
        !(
          editingColumn &&
          col.isCalculated &&
          col.name.toLowerCase() === editingNameLower
        ),
    );
  }, [targetDataset, editingColumn]);

  const columnsRef = useRef(availableColumns);
  columnsRef.current = availableColumns;

  const completionSource = useMemo(
    () => createCalculatedColumnCompletionSource(() => columnsRef.current),
    [],
  );

  // Live debounced validation while editing a non-empty expression.
  useEffect(() => {
    if (!open || !datasetId || !expression.trim()) return;
    const seq = ++validateSeqRef.current;
    const timer = window.setTimeout(() => {
      setValidating(true);
      validateCalculatedColumn({
        id: editingColumn?.id ?? null,
        datasetId,
        name: name.trim(),
        expression,
      })
        .then((res) => {
          if (validateSeqRef.current === seq) {
            setValidation(res);
          }
        })
        .catch((err: unknown) => {
          if (validateSeqRef.current === seq) {
            setValidation({
              valid: false,
              duckdbType: null,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })
        .finally(() => {
          if (validateSeqRef.current === seq) {
            setValidating(false);
          }
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, editingColumn?.id, datasetId, name, expression]);

  if (!open) return null;

  const clearValidation = () => {
    validateSeqRef.current += 1;
    setValidation(null);
    setValidating(false);
  };

  const buildInput = (): SaveCalculatedColumnInput => ({
    id: editingColumn?.id ?? null,
    datasetId,
    name: name.trim(),
    expression,
  });

  const handleValidate = async () => {
    if (!datasetId || !expression.trim()) return;
    const seq = ++validateSeqRef.current;
    setValidating(true);
    setError(null);
    try {
      const res = await validateCalculatedColumn(buildInput());
      if (validateSeqRef.current !== seq) return;
      setValidation(res);
    } catch (err) {
      if (validateSeqRef.current !== seq) return;
      setValidation({
        valid: false,
        duckdbType: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (validateSeqRef.current === seq) {
        setValidating(false);
      }
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving || !name.trim() || !datasetId || !expression.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(buildInput());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingColumn || !onDelete || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onDelete(editingColumn.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSafeClose = () => {
    if (!saving) onClose();
  };

  const appendSnippet = (snippet: string) => {
    clearValidation();
    setExpression((prev) =>
      prev.length === 0 || /[\s(,+*/-]$/.test(prev)
        ? `${prev}${snippet}`
        : `${prev} ${snippet}`,
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={
        editingColumn ? "Edit Calculated Column" : "New Calculated Column"
      }
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-xs"
      onClick={handleSafeClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-2xl flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 text-xs shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              {editingColumn
                ? "Edit Calculated Column"
                : "New Calculated Column"}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Add a per-row DuckDB scalar SQL column materialized onto a raw
              Dataset. Use Derived Tables for cross-table transforms or Measures
              for aggregations.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            aria-label="Close Calculated Column editor"
            onClick={handleSafeClose}
            className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          >
            ×
          </button>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Column Name
            </span>
            <input
              aria-label="Calculated Column Name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearValidation();
              }}
              placeholder="e.g. DealTier"
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Target Raw Dataset
            </span>
            <select
              aria-label="Target Dataset"
              value={datasetId}
              disabled={Boolean(editingColumn)}
              onChange={(e) => {
                setDatasetId(e.target.value);
                clearValidation();
              }}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              {missingTargetDataset && (
                <option
                  value={datasetId}
                  className="bg-slate-950 text-amber-300"
                >
                  ⚠ {datasetId} (missing)
                </option>
              )}
              {rawDatasets.map((ds) => (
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
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              DuckDB Scalar Expression
            </span>
            <span className="text-[10px] text-slate-500">
              Press Ctrl/Cmd+Enter to validate
            </span>
          </div>

          <CodeMirrorSqlEditor
            value={expression}
            onChange={(next) => {
              setExpression(next);
              clearValidation();
            }}
            onRunShortcut={() => void handleValidate()}
            ariaLabel="Calculated Column SQL Expression"
            completionSource={completionSource}
            heightClassName="h-28"
          />

          {availableColumns.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px]">
              <span className="text-slate-500">Columns:</span>
              {availableColumns.slice(0, 10).map((col) => (
                <button
                  key={col.name}
                  type="button"
                  onClick={() => appendSnippet(quoteSqlIdentIfNeeded(col.name))}
                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono hover:text-white ${
                    col.isCalculated
                      ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
                      : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-600"
                  }`}
                >
                  {col.isCalculated && (
                    <span className="text-[9px] font-semibold text-cyan-300">
                      fx
                    </span>
                  )}
                  {col.name}
                </button>
              ))}
              {availableColumns.length > 10 && (
                <span className="text-slate-500">
                  +{availableColumns.length - 10} more
                </span>
              )}
            </div>
          )}
        </div>

        {editingColumn?.lastError && !validation && (
          <div
            role="alert"
            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
          >
            Last refresh error: {editingColumn.lastError}
          </div>
        )}

        {validation && (
          <div
            role={validation.valid ? "status" : "alert"}
            className={`rounded-lg border px-3 py-2 text-[11px] ${
              validation.valid
                ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-100"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {validation.valid ? (
              <span>
                Valid scalar expression
                {validation.duckdbType ? (
                  <>
                    {" "}
                    · Inferred type:{" "}
                    <code className="rounded bg-cyan-500/20 px-1.5 py-0.5 font-mono text-cyan-200">
                      {validation.duckdbType}
                    </code>
                  </>
                ) : null}
              </span>
            ) : (
              <span>
                {validation.error ?? "Invalid Calculated Column expression"}
              </span>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-3">
          <div>
            {editingColumn && onDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDelete()}
                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
              >
                Delete Column
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={validating || !datasetId || !expression.trim()}
              onClick={() => void handleValidate()}
              className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
            >
              {validating ? "Validating…" : "Validate"}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSafeClose}
              className="rounded-md border border-slate-800 px-3 py-1.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                saving || !name.trim() || !datasetId || !expression.trim()
              }
              className="rounded-md bg-cyan-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving
                ? "Saving…"
                : editingColumn
                  ? "Update Column"
                  : "Save Column"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
