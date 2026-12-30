import { useEffect, useState } from "react";
import { VisualGalleryIcon } from "./VisualGalleryIcon";
import {
  BarChartInspectorSection,
  CartesianInspectorSection,
  ComboInspectorSection,
  DistributionInspectorSection,
  ScatterInspectorSection,
} from "./inspector/ChartInspectorSections";
import { LayoutControls } from "./inspector/InspectorWells";
import { VisualFiltersSection } from "./inspector/VisualFiltersSection";
import {
  KpiCardInspectorSection,
  MatrixInspectorSection,
  TableInspectorSection,
} from "./inspector/SummaryAndTabularSections";
import type {
  DatasetSummary,
  FiscalCalendar,
  GridLayout,
  Measure,
  Visual,
  VisualConfig,
  VisualFilter,
  VisualKind,
} from "../lib/ipc";
import {
  GALLERY_VISUAL_KINDS,
  isCartesianConfig,
  isDistributionConfig,
  type ActiveWell,
} from "../lib/visualFields";

interface VisualInspectorPaneProps {
  visual: Visual | null;
  datasets: DatasetSummary[];
  measures: Measure[];
  brokenMeasureIds?: ReadonlySet<string>;
  dataVersion: number;
  fiscalCalendar?: FiscalCalendar;
  activeWell: ActiveWell;
  onSelectWell: (well: ActiveWell) => void;
  onPickVisualKind: (kind: VisualKind) => void;
  onUpdateVisual: (patch: {
    title?: string;
    layout?: GridLayout;
    config?: VisualConfig;
    filters?: VisualFilter[];
  }) => void;
}

export function VisualInspectorPane({
  visual,
  datasets,
  measures,
  brokenMeasureIds,
  dataVersion,
  fiscalCalendar,
  activeWell,
  onSelectWell,
  onPickVisualKind,
  onUpdateVisual,
}: VisualInspectorPaneProps) {
  const [titleDraft, setTitleDraft] = useState(visual?.title ?? "");

  useEffect(() => {
    setTitleDraft(visual?.title ?? "");
  }, [visual?.id, visual?.title]);

  const commitTitle = () => {
    if (!visual) return;
    const clean = titleDraft.trim();
    if (clean && clean !== visual.title) {
      onUpdateVisual({ title: clean });
    } else {
      setTitleDraft(visual.title);
    }
  };

  const galleryDisabled = !visual && datasets.length === 0;
  const updateConfig = (config: VisualConfig) => onUpdateVisual({ config });

  return (
    <aside
      aria-label="Visualizations and Build Visual"
      className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-slate-800 bg-slate-900/50 text-xs"
    >
      {/* Power BI-Style Visualizations Gallery */}
      <section className="border-b border-slate-800 p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Visualizations
          </h3>
          <span className="text-[10px] text-slate-500">
            {GALLERY_VISUAL_KINDS.length} types
          </span>
        </div>
        <div
          role="group"
          aria-label="Visualizations gallery"
          className="mt-2 grid grid-cols-3 gap-1.5"
        >
          {GALLERY_VISUAL_KINDS.map((meta) => {
            const isSelected =
              visual?.config.kind === meta.kind ||
              (visual?.config.kind === "barChart" &&
                meta.kind === "clusteredColumn");
            return (
              <button
                key={meta.kind}
                type="button"
                disabled={galleryDisabled}
                title={meta.label}
                aria-label={meta.label}
                aria-pressed={isSelected}
                onClick={() => onPickVisualKind(meta.kind)}
                className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-1.5 text-center transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  isSelected
                    ? "border-sky-500 bg-sky-500/15 text-sky-200"
                    : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700 hover:text-slate-100"
                }`}
              >
                <VisualGalleryIcon
                  kind={meta.kind}
                  className="h-4 w-4 shrink-0"
                />
                <span className="w-full truncate text-[9px] font-medium leading-tight">
                  {meta.shortBadge}
                </span>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[10px] text-slate-500">
          {visual
            ? "Click any Visual type to switch while preserving bound fields."
            : "Click a Visual type to add it to this Page."}
        </p>
      </section>

      {/* Build Visual Field Wells */}
      {!visual ? (
        <div className="flex flex-1 flex-col items-center justify-center p-5 text-center text-slate-500">
          <p className="font-medium text-slate-300">No Visual selected</p>
          <p className="mt-1 text-[11px]">
            Select a Visual on the Page or click any field in the Data pane to
            start building.
          </p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-3.5 p-3">
          {/* Title */}
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Visual Title
            </span>
            <input
              aria-label="Visual Title"
              type="text"
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                }
              }}
              className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </label>

          {renderInspectorSection(
            visual,
            datasets,
            measures,
            brokenMeasureIds,
            activeWell,
            onSelectWell,
            updateConfig,
          )}

          <VisualFiltersSection
            visualId={visual.id}
            filters={visual.filters ?? []}
            datasets={datasets}
            measures={measures}
            brokenMeasureIds={brokenMeasureIds}
            dataVersion={dataVersion}
            fiscalCalendar={fiscalCalendar}
            onChange={(filters) => onUpdateVisual({ filters })}
          />

          <LayoutControls
            layout={visual.layout}
            onChange={(layout) => onUpdateVisual({ layout })}
          />
        </div>
      )}
    </aside>
  );
}

function renderInspectorSection(
  visual: Visual,
  datasets: DatasetSummary[],
  measures: Measure[],
  brokenMeasureIds: ReadonlySet<string> | undefined,
  activeWell: ActiveWell,
  onSelectWell: (well: ActiveWell) => void,
  onUpdateConfig: (config: VisualConfig) => void,
) {
  const cfg = visual.config;
  const common = {
    visualId: visual.id,
    datasets,
    measures,
    brokenMeasureIds,
    activeWell,
    onSelectWell,
    onUpdateConfig,
  };

  if (isCartesianConfig(cfg)) {
    return <CartesianInspectorSection {...common} config={cfg} />;
  }
  if (isDistributionConfig(cfg)) {
    return <DistributionInspectorSection {...common} config={cfg} />;
  }

  switch (cfg.kind) {
    case "barChart":
      return <BarChartInspectorSection {...common} config={cfg} />;
    case "combo":
      return <ComboInspectorSection {...common} config={cfg} />;
    case "kpiCard":
      return <KpiCardInspectorSection {...common} config={cfg} />;
    case "scatter":
      return <ScatterInspectorSection {...common} config={cfg} />;
    case "matrix":
      return <MatrixInspectorSection {...common} config={cfg} />;
    case "table":
      return (
        <TableInspectorSection
          visualId={visual.id}
          config={cfg}
          datasets={datasets}
          onUpdateConfig={onUpdateConfig}
        />
      );
  }
}
