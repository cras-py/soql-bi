import { useState } from "react";
import { DataModelCanvas } from "./DataModelCanvas";
import { DataModelListView } from "./DataModelListView";
import type { DataModelContentProps } from "./dataModelShared";
import { FiscalCalendarControl } from "./FiscalCalendarControl";
import {
  DEFAULT_FISCAL_CALENDAR,
  type FiscalCalendar,
  type NodePosition,
} from "../lib/ipc";

export type DataModelViewMode = "diagram" | "list";

interface DataModelViewProps
  extends Omit<DataModelContentProps, "measures" | "calculatedColumns"> {
  measures?: DataModelContentProps["measures"];
  calculatedColumns?: DataModelContentProps["calculatedColumns"];
  fiscalCalendar?: FiscalCalendar;
  modelLayout?: Record<string, NodePosition>;
  onSaveModelLayout?: (layout: Record<string, NodePosition>) => Promise<void>;
  onSaveFiscalCalendar?: (calendar: FiscalCalendar) => Promise<void>;
  onNewDerivedTable?: () => void;
}

export function DataModelView({
  datasets,
  measures = [],
  calculatedColumns = [],
  relationships,
  warnings,
  fiscalCalendar = DEFAULT_FISCAL_CALENDAR,
  modelLayout,
  onSaveModelLayout,
  onSaveFiscalCalendar,
  onCreateRelationship,
  onUpdateRelationship,
  onDeleteRelationship,
  onNewDerivedTable,
  onEditDerivedTable,
  onNewMeasure,
  onEditMeasure,
  onDeleteMeasure,
  onNewCalculatedColumn,
  onEditCalculatedColumn,
  onDeleteCalculatedColumn,
}: DataModelViewProps) {
  const [viewMode, setViewMode] = useState<DataModelViewMode>("diagram");

  const derivedCount = datasets.filter((d) => d.isDerived).length;
  const soqlDatasetCount = datasets.length - derivedCount;

  const contentProps: DataModelContentProps = {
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
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden pt-5">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Data Model
            </h2>
            <p className="text-xs text-slate-400">
              Define directed Relationships between local Datasets. Filter
              propagation defaults to single-direction (1 → many) with opt-in
              acyclic bidirectional propagation.
            </p>
          </div>

          <div
            role="group"
            aria-label="Data Model view mode"
            className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900/80 p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={viewMode === "diagram"}
              onClick={() => setViewMode("diagram")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                viewMode === "diagram"
                  ? "bg-sky-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              Diagram
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
              className={`rounded-md px-2.5 py-1 font-medium transition ${
                viewMode === "list"
                  ? "bg-sky-600 text-white"
                  : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              List
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {onSaveFiscalCalendar && (
            <FiscalCalendarControl
              fiscalCalendar={fiscalCalendar}
              onSaveFiscalCalendar={onSaveFiscalCalendar}
            />
          )}
          {onNewDerivedTable && (
            <button
              type="button"
              onClick={onNewDerivedTable}
              className="rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 font-medium text-violet-200 hover:bg-violet-500/25"
            >
              + New Derived Table
            </button>
          )}
          {onNewMeasure && (
            <button
              type="button"
              disabled={datasets.length === 0}
              onClick={() => onNewMeasure()}
              className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              + New Measure
            </button>
          )}
          {onNewCalculatedColumn && (
            <button
              type="button"
              disabled={soqlDatasetCount === 0}
              onClick={() => onNewCalculatedColumn()}
              className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              + New Calculated Column
            </button>
          )}
          <span className="rounded-md border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-300">
            {soqlDatasetCount} Datasets
          </span>
          {calculatedColumns.length > 0 && (
            <span className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-cyan-200">
              {calculatedColumns.length}{" "}
              {calculatedColumns.length === 1
                ? "Calculated Column"
                : "Calculated Columns"}
            </span>
          )}
          {derivedCount > 0 && (
            <span className="rounded-md border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-violet-200">
              {derivedCount}{" "}
              {derivedCount === 1 ? "Derived Table" : "Derived Tables"}
            </span>
          )}
          {measures.length > 0 && (
            <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-emerald-200">
              {measures.length} {measures.length === 1 ? "Measure" : "Measures"}
            </span>
          )}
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
          className="mx-5 shrink-0 space-y-1 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
        >
          <h3 className="font-semibold text-amber-100">
            Schema Drift Detected
          </h3>
          <ul className="max-h-20 list-disc space-y-0.5 overflow-y-auto pl-4">
            {warnings.map((w, idx) => (
              <li key={`${w.targetId}-${w.missingColumn}-${idx}`}>
                {w.message}
              </li>
            ))}
          </ul>
        </section>
      )}

      {viewMode === "diagram" ? (
        <DataModelCanvas
          {...contentProps}
          modelLayout={modelLayout}
          onSaveModelLayout={onSaveModelLayout}
        />
      ) : (
        <DataModelListView {...contentProps} />
      )}
    </div>
  );
}
