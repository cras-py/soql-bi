import { useEffect, useMemo, useRef, useState } from "react";
import { CodeMirrorSqlEditor } from "./CodeMirrorSqlEditor";
import { NUMBER_FORMATS } from "./inspector/InspectorWells";
import { quoteSqlIdentIfNeeded } from "../lib/duckdbSqlCompletion";
import {
  validateMeasure,
  type DatasetSummary,
  type Measure,
  type MeasureValidationResult,
  type NumberFormat,
  type SaveMeasureInput,
} from "../lib/ipc";
import { createMeasureSqlCompletionSource } from "../lib/measureSqlCompletion";

interface MeasureEditorModalProps {
  open: boolean;
  editingMeasure: Measure | null;
  initialDatasetId?: string;
  datasets: DatasetSummary[];
  measures: Measure[];
  onClose: () => void;
  onSave: (input: SaveMeasureInput, editingId: string | null) => Promise<void>;
  onDelete?: (measureId: string) => Promise<void>;
}

const DECIMAL_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: "Auto" },
  { value: 0, label: "0" },
  { value: 1, label: "1" },
  { value: 2, label: "2" },
];

export function MeasureEditorModal({
  open,
  editingMeasure,
  initialDatasetId,
  datasets,
  measures,
  onClose,
  onSave,
  onDelete,
}: MeasureEditorModalProps) {
  const [name, setName] = useState("");
  const [datasetId, setDatasetId] = useState("");
  const [expression, setExpression] = useState("");
  const [numberFormat, setNumberFormat] = useState<NumberFormat>("auto");
  const [decimals, setDecimals] = useState<number | null>(null);
  const [validation, setValidation] = useState<MeasureValidationResult | null>(
    null,
  );
  const [validating, setValidating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const validateSeqRef = useRef(0);
  const datasetsRef = useRef(datasets);
  datasetsRef.current = datasets;

  // Initialize form only when opening or switching the edited Measure (never wipe edits on background dataset refreshes).
  useEffect(() => {
    if (!open) return;
    validateSeqRef.current += 1;
    const currentDatasets = datasetsRef.current;
    setName(editingMeasure?.name ?? "");
    setDatasetId(
      editingMeasure?.datasetId ??
        initialDatasetId ??
        currentDatasets.find((d) => d.columns.length > 0)?.id ??
        currentDatasets[0]?.id ??
        "",
    );
    setExpression(editingMeasure?.expression ?? "");
    setNumberFormat(editingMeasure?.numberFormat ?? "auto");
    setDecimals(editingMeasure?.decimals ?? null);
    setValidation(null);
    setValidating(false);
    setError(null);
  }, [open, editingMeasure?.id, initialDatasetId]);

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

  const homeDataset = datasets.find((d) => d.id === datasetId) ?? null;
  const missingHomeDataset = Boolean(datasetId) && !homeDataset;

  const sameTableMeasures = useMemo(
    () =>
      measures.filter(
        (m) => m.datasetId === datasetId && m.id !== editingMeasure?.id,
      ),
    [measures, datasetId, editingMeasure?.id],
  );

  const completionCtxRef = useRef({
    columns: homeDataset?.columns ?? [],
    sameTableMeasures,
  });
  completionCtxRef.current = {
    columns: homeDataset?.columns ?? [],
    sameTableMeasures,
  };

  const completionSource = useMemo(
    () => createMeasureSqlCompletionSource(() => completionCtxRef.current),
    [],
  );

  if (!open) return null;

  const clearValidation = () => {
    validateSeqRef.current += 1;
    setValidation(null);
    setValidating(false);
  };

  const buildInput = (): SaveMeasureInput => ({
    name,
    datasetId,
    expression,
    numberFormat,
    decimals,
  });

  const handleValidate = async () => {
    if (!datasetId || !expression.trim()) return;
    const seq = ++validateSeqRef.current;
    setValidating(true);
    setError(null);
    try {
      const res = await validateMeasure(
        {
          ...buildInput(),
          name: name.trim(),
        },
        editingMeasure?.id ?? null,
      );
      if (validateSeqRef.current !== seq) return;
      setValidation(res);
    } catch (err) {
      if (validateSeqRef.current !== seq) return;
      setValidation({
        valid: false,
        resolvedSql: null,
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
      await onSave(buildInput(), editingMeasure?.id ?? null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingMeasure || !onDelete || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onDelete(editingMeasure.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSafeClose = () => {
    if (!saving) {
      onClose();
    }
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
      aria-label={editingMeasure ? "Edit Measure" : "New Measure"}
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
              {editingMeasure ? "Edit Measure" : "New Measure"}
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Define a reusable DuckDB SQL aggregate expression anchored to a
              home Dataset or Derived Table.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            aria-label="Close Measure editor"
            onClick={handleSafeClose}
            className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40"
          >
            ×
          </button>
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Measure Name
            </span>
            <input
              aria-label="Measure Name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearValidation();
              }}
              placeholder="e.g. Win Rate"
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Home Dataset / Derived Table
            </span>
            <select
              aria-label="Home Dataset or Derived Table"
              value={datasetId}
              onChange={(e) => {
                setDatasetId(e.target.value);
                clearValidation();
              }}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {missingHomeDataset && (
                <option
                  value={datasetId}
                  className="bg-slate-950 text-amber-300"
                >
                  ⚠ {datasetId} (missing)
                </option>
              )}
              {datasets.map((ds) => (
                <option
                  key={ds.id}
                  value={ds.id}
                  className="bg-slate-950 text-slate-100"
                >
                  {ds.name}
                  {ds.isDerived ? " (Derived Table)" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              DuckDB Aggregate Expression
            </span>
            <span className="text-[10px] text-slate-500">
              Compose same-table Measures with{" "}
              <code className="font-mono text-emerald-300">
                {"{{Measure Name}}"}
              </code>
            </span>
          </div>

          <CodeMirrorSqlEditor
            value={expression}
            onChange={(next) => {
              setExpression(next);
              clearValidation();
            }}
            onRunShortcut={() => void handleValidate()}
            ariaLabel="Measure SQL Expression"
            completionSource={completionSource}
            heightClassName="h-28"
          />

          {homeDataset && homeDataset.columns.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px]">
              <span className="text-slate-500">Columns:</span>
              {homeDataset.columns.slice(0, 8).map((col) => (
                <button
                  key={col.name}
                  type="button"
                  onClick={() => appendSnippet(quoteSqlIdentIfNeeded(col.name))}
                  className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-slate-300 hover:border-slate-600 hover:text-white"
                >
                  {col.name}
                </button>
              ))}
              {homeDataset.columns.length > 8 && (
                <span className="text-slate-500">
                  +{homeDataset.columns.length - 8} more
                </span>
              )}
            </div>
          )}

          {sameTableMeasures.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[10px]">
              <span className="text-slate-500">Measures:</span>
              {sameTableMeasures.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => appendSnippet(`{{${m.name}}}`)}
                  className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-200 hover:bg-emerald-500/20"
                >
                  {`{{${m.name}}}`}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3 md:grid-cols-2">
          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Default Format
            </span>
            <div
              role="group"
              aria-label="Measure Format"
              className="grid grid-cols-5 gap-1"
            >
              {NUMBER_FORMATS.map((fmt) => (
                <button
                  key={fmt.value}
                  type="button"
                  aria-pressed={numberFormat === fmt.value}
                  onClick={() => setNumberFormat(fmt.value)}
                  className={`rounded py-1 text-[10px] font-medium transition ${
                    numberFormat === fmt.value
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  }`}
                >
                  {fmt.label}
                </button>
              ))}
            </div>
            {numberFormat === "percent" && (
              <p className="text-[10px] text-slate-500">
                Percent renders on a 0–100 scale (e.g.{" "}
                <code className="font-mono">
                  100.0 * {"{{Won}}"} / NULLIF({"{{Total}}"}, 0)
                </code>
                ).
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Default Decimals
            </span>
            <div
              role="group"
              aria-label="Measure Decimals"
              className="grid grid-cols-4 gap-1"
            >
              {DECIMAL_OPTIONS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  aria-pressed={decimals === opt.value}
                  onClick={() => setDecimals(opt.value)}
                  className={`rounded py-1 text-[10px] font-medium transition ${
                    decimals === opt.value
                      ? "bg-emerald-600 text-white"
                      : "bg-slate-900 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {validation && (
          <div
            role={validation.valid ? "status" : "alert"}
            className={`rounded-lg border px-3 py-2 text-[11px] ${
              validation.valid
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
            }`}
          >
            {validation.valid ? (
              <span>
                Valid DuckDB aggregate expression
                {validation.resolvedSql ? (
                  <>
                    :{" "}
                    <code className="font-mono text-emerald-100">
                      {validation.resolvedSql}
                    </code>
                  </>
                ) : null}
              </span>
            ) : (
              <span>{validation.error ?? "Invalid Measure expression"}</span>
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
            {editingMeasure && onDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDelete()}
                className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
              >
                Delete Measure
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
              className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving
                ? "Saving…"
                : editingMeasure
                  ? "Update Measure"
                  : "Save Measure"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
