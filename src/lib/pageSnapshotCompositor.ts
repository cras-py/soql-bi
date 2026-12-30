import type {
  CrossFilter,
  DatasetSummary,
  DrillThroughFilter,
  MatrixValueSpec,
  Measure,
  PageSlicer,
  Visual,
  VisualData,
} from "./ipc";
import { formatDrillThroughFilterLabel } from "./drillThrough";
import {
  formatSlicerSummary,
  isSlicerSelectionActive,
} from "./slicerPresets";
import {
  formatMeasureNumber,
  formatVisualFilterSummary,
  getVisualKindMeta,
  isNumericDuckDbType,
  isVisualFilterActive,
  MAX_TOP_N_COUNT,
  resolvedDateGranularityLabel,
  resolveFieldMeta,
} from "./visualFields";

export const PAGE_SNAPSHOT_WIDTH = 1440;
export const PAGE_SNAPSHOT_PIXEL_RATIO = 2;
export const SNAPSHOT_CARD_HEADER_HEIGHT = 38;

const GRID_COLUMNS = 12;
const OUTER_PADDING = 32;
const GRID_GAP = 16;
const BASE_ROW_HEIGHT = 280;
const CARD_HEADER_HEIGHT = SNAPSHOT_CARD_HEADER_HEIGHT;
const TITLE_BLOCK_HEIGHT = 50;
const CHIP_ROW_HEIGHT = 26;
const HEADER_BOTTOM_GAP = 18;
const MAX_CANVAS_PIXELS = 16_384;
const IMAGE_LOAD_TIMEOUT_MS = 5_000;
const FONT_SANS =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const FONT_MONO =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

export interface VisualSnapshotSource {
  visual: Visual;
  data: VisualData | null;
  error?: string | null;
  getChartDataUrl: () => string | null;
}

export interface SnapshotChip {
  label: string;
  kind: "slicer" | "crossFilter" | "drillThrough";
}

export interface SnapshotCardRect {
  visual: Visual;
  colStart: number;
  colSpan: number;
  rowStart: number;
  rowSpan: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageSnapshotLayout {
  width: number;
  height: number;
  headerHeight: number;
  reportName: string;
  pageName: string;
  timestampLabel: string;
  pageNumber?: number;
  totalPages?: number;
  chips: SnapshotChip[];
  cards: SnapshotCardRect[];
}

export interface ComposePageSnapshotInput {
  reportName: string;
  pageName: string;
  visuals: Visual[];
  sources: Map<string, VisualSnapshotSource>;
  slicers: PageSlicer[];
  crossFilters: CrossFilter[];
  drillThroughFilters?: DrillThroughFilter[];
  datasets: DatasetSummary[];
  measures?: Measure[];
  format: "png" | "jpeg";
  pixelRatio?: number;
  exportedAt?: Date;
  pageNumber?: number;
  totalPages?: number;
  loadImage?: (src: string) => Promise<CanvasImageSource | null>;
  createCanvas?: (width: number, height: number) => HTMLCanvasElement;
}

export interface ComposedPageSnapshot {
  dataUrl: string;
  width: number;
  height: number;
  layout: PageSnapshotLayout;
}

export function formatExportTimestamp(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const mins = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${mins}`;
}

export function buildSnapshotFilterChips(
  slicers: PageSlicer[],
  crossFilters: CrossFilter[],
  datasets: DatasetSummary[],
  drillThroughFilters: DrillThroughFilter[] = [],
): SnapshotChip[] {
  const chips: SnapshotChip[] = [];

  for (const dt of drillThroughFilters) {
    chips.push({
      kind: "drillThrough",
      label: `Drill-Through: ${formatDrillThroughFilterLabel(dt, datasets)}`,
    });
  }

  for (const slicer of slicers) {
    if (!isSlicerSelectionActive(slicer.selection)) continue;
    chips.push({
      kind: "slicer",
      label: `${slicer.title}: ${formatSlicerSummary(slicer)}`,
    });
  }

  for (const filter of crossFilters) {
    const meta = resolveFieldMeta(datasets, filter.field);
    const granLabel = resolvedDateGranularityLabel(meta, filter.field);
    const fieldDisplay = granLabel
      ? `${meta.columnName} (${granLabel})`
      : meta.columnName;
    const valLabel = filter.value ?? "(Blank)";
    chips.push({
      kind: "crossFilter",
      label: `${meta.datasetName}.${fieldDisplay} = ${valLabel}`,
    });
  }

  return chips;
}

function estimateChipWidth(label: string): number {
  return Math.min(340, Math.max(84, Math.ceil(label.length * 7.8) + 24));
}

function countChipRows(chips: SnapshotChip[], maxWidth: number): number {
  if (chips.length === 0) return 0;
  let rows = 1;
  let x = 0;
  for (const chip of chips) {
    const w = estimateChipWidth(chip.label);
    if (x > 0 && x + w > maxWidth) {
      rows += 1;
      x = w + 8;
    } else {
      x += w + 8;
    }
  }
  return rows;
}

export function computePageSnapshotLayout(params: {
  reportName: string;
  pageName: string;
  visuals: Visual[];
  slicers: PageSlicer[];
  crossFilters: CrossFilter[];
  drillThroughFilters?: DrillThroughFilter[];
  datasets: DatasetSummary[];
  exportedAt?: Date;
  pageNumber?: number;
  totalPages?: number;
  width?: number;
}): PageSnapshotLayout {
  const width = params.width ?? PAGE_SNAPSHOT_WIDTH;
  const contentWidth = width - OUTER_PADDING * 2;
  const chips = buildSnapshotFilterChips(
    params.slicers,
    params.crossFilters,
    params.datasets,
    params.drillThroughFilters ?? [],
  );
  const chipRows = countChipRows(chips, contentWidth);
  const headerHeight =
    TITLE_BLOCK_HEIGHT +
    (chipRows > 0 ? chipRows * CHIP_ROW_HEIGHT + 8 : 0) +
    HEADER_BOTTOM_GAP;

  const colWidth = (contentWidth - GRID_GAP * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
  const gridTop = OUTER_PADDING + headerHeight;

  // Dense occupancy grid matching live Page canvas `grid-cols-12 grid-flow-dense`.
  const occupied: boolean[][] = [];
  const ensureRow = (r: number) => {
    while (occupied.length <= r) {
      occupied.push(Array<boolean>(GRID_COLUMNS).fill(false));
    }
  };
  const fitsAt = (row: number, col: number, colSpan: number, rowSpan: number) => {
    if (col + colSpan > GRID_COLUMNS) return false;
    for (let r = row; r < row + rowSpan; r++) {
      ensureRow(r);
      for (let c = col; c < col + colSpan; c++) {
        if (occupied[r][c]) return false;
      }
    }
    return true;
  };
  const markOccupied = (
    row: number,
    col: number,
    colSpan: number,
    rowSpan: number,
  ) => {
    for (let r = row; r < row + rowSpan; r++) {
      ensureRow(r);
      for (let c = col; c < col + colSpan; c++) {
        occupied[r][c] = true;
      }
    }
  };

  let maxRowEnd = 0;
  const cards: SnapshotCardRect[] = [];

  for (const visual of params.visuals) {
    const colSpan = Math.min(
      GRID_COLUMNS,
      Math.max(3, Math.round(visual.layout.colSpan || 6)),
    );
    const rowSpan = Math.min(3, Math.max(1, Math.round(visual.layout.rowSpan || 1)));

    let placedRow = 0;
    let placedCol = 0;
    while (!fitsAt(placedRow, placedCol, colSpan, rowSpan)) {
      placedCol += 1;
      if (placedCol + colSpan > GRID_COLUMNS) {
        placedRow += 1;
        placedCol = 0;
      }
    }

    markOccupied(placedRow, placedCol, colSpan, rowSpan);

    const rowEnd = placedRow + rowSpan;
    if (rowEnd > maxRowEnd) maxRowEnd = rowEnd;

    const x = OUTER_PADDING + placedCol * (colWidth + GRID_GAP);
    const y = gridTop + placedRow * (BASE_ROW_HEIGHT + GRID_GAP);
    const cardWidth = colSpan * colWidth + (colSpan - 1) * GRID_GAP;
    const cardHeight = rowSpan * BASE_ROW_HEIGHT + (rowSpan - 1) * GRID_GAP;

    cards.push({
      visual,
      colStart: placedCol,
      colSpan,
      rowStart: placedRow,
      rowSpan,
      x,
      y,
      width: cardWidth,
      height: cardHeight,
    });
  }

  const gridHeight =
    maxRowEnd > 0
      ? maxRowEnd * BASE_ROW_HEIGHT + (maxRowEnd - 1) * GRID_GAP
      : 160;
  const height = OUTER_PADDING + headerHeight + gridHeight + OUTER_PADDING;

  return {
    width,
    height,
    headerHeight,
    reportName: params.reportName,
    pageName: params.pageName,
    timestampLabel: formatExportTimestamp(params.exportedAt),
    pageNumber: params.pageNumber,
    totalPages: params.totalPages,
    chips,
    cards,
  };
}

function defaultLoadImage(src: string): Promise<CanvasImageSource | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value: CanvasImageSource | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), IMAGE_LOAD_TIMEOUT_MS);
    const img = new Image();
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo <= 0 ? ellipsis : text.slice(0, lo) + ellipsis;
}

function renderHeader(
  ctx: CanvasRenderingContext2D,
  layout: PageSnapshotLayout,
) {
  const x = OUTER_PADDING;
  const contentWidth = layout.width - OUTER_PADDING * 2;
  let y = OUTER_PADDING;

  // Measure export timestamp (plus optional Page X of Y badge for multi-Page PDFs)
  // and Page badge first so Report name never collides with either.
  const timestampText =
    layout.pageNumber != null &&
    layout.totalPages != null &&
    layout.totalPages > 1
      ? `Page ${layout.pageNumber} of ${layout.totalPages} · Exported ${layout.timestampLabel}`
      : `Exported ${layout.timestampLabel}`;
  ctx.font = `500 12px ${FONT_MONO}`;
  const timestampW = Math.ceil(ctx.measureText(timestampText).width);

  ctx.font = `600 12px ${FONT_SANS}`;
  const pageBadgeText = layout.pageName;
  const badgeW = Math.min(200, Math.ceil(ctx.measureText(pageBadgeText).width) + 20);

  const maxTitleWidth = Math.max(120, contentWidth - timestampW - badgeW - 36);

  // Report title
  ctx.fillStyle = "#f8fafc";
  ctx.font = `700 22px ${FONT_SANS}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  const fittedReportTitle = truncateText(ctx, layout.reportName, maxTitleWidth);
  ctx.fillText(fittedReportTitle, x, y);

  // Page badge immediately after rendered Report name
  const renderedTitleW = Math.min(
    ctx.measureText(fittedReportTitle).width,
    maxTitleWidth,
  );
  ctx.font = `600 12px ${FONT_SANS}`;
  const badgeX = x + renderedTitleW + 14;
  drawRoundedRect(ctx, badgeX, y + 3, badgeW, 22, 6);
  ctx.fillStyle = "#1e293b";
  ctx.fill();
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = "#7dd3fc";
  ctx.fillText(
    truncateText(ctx, pageBadgeText, badgeW - 16),
    badgeX + 10,
    y + 8,
  );

  // Export timestamp on right
  ctx.fillStyle = "#94a3b8";
  ctx.font = `500 12px ${FONT_MONO}`;
  ctx.textAlign = "right";
  ctx.fillText(timestampText, layout.width - OUTER_PADDING, y + 7);
  ctx.textAlign = "left";

  y += TITLE_BLOCK_HEIGHT;

  // Active Slicer & cross-filter chips (clipped safely above header divider)
  const dividerY = OUTER_PADDING + layout.headerHeight - 8;
  if (layout.chips.length > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, contentWidth, Math.max(0, dividerY - y - 4));
    ctx.clip();

    let chipX = x;
    let chipY = y;
    const maxX = layout.width - OUTER_PADDING;
    ctx.font = `500 11px ${FONT_SANS}`;

    for (const chip of layout.chips) {
      const label = truncateText(ctx, chip.label, 310);
      const chipW = Math.min(330, Math.ceil(ctx.measureText(label).width) + 20);
      if (chipX > x && chipX + chipW > maxX) {
        chipX = x;
        chipY += CHIP_ROW_HEIGHT;
      }
      if (chipY + 20 > dividerY - 2) break;
      drawRoundedRect(ctx, chipX, chipY, chipW, 20, 10);
      if (chip.kind === "drillThrough") {
        ctx.fillStyle = "rgba(245, 158, 11, 0.18)";
        ctx.fill();
        ctx.strokeStyle = "rgba(251, 191, 36, 0.55)";
        ctx.stroke();
        ctx.fillStyle = "#fde68a";
      } else if (chip.kind === "slicer") {
        ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
        ctx.fill();
        ctx.strokeStyle = "rgba(52, 211, 153, 0.45)";
        ctx.stroke();
        ctx.fillStyle = "#a7f3d0";
      } else {
        ctx.fillStyle = "rgba(14, 165, 233, 0.18)";
        ctx.fill();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
        ctx.stroke();
        ctx.fillStyle = "#bae6fd";
      }
      ctx.fillText(label, chipX + 10, chipY + 5);
      chipX += chipW + 8;
    }
    ctx.restore();
  }

  // Subtle horizontal divider
  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, dividerY);
  ctx.lineTo(layout.width - OUTER_PADDING, dividerY);
  ctx.stroke();
}

export function formatSnapshotCardFilterBadge(
  visual: Visual,
  datasets?: DatasetSummary[],
  measures?: Measure[],
): string | null {
  const activeFilters = (visual.filters ?? []).filter(isVisualFilterActive);
  if (activeFilters.length === 0) return null;

  const topNFilters = activeFilters.filter((f) => f.condition.kind === "topN");
  if (topNFilters.length === 0) {
    return activeFilters.length === 1
      ? "1 Visual Filter"
      : `${activeFilters.length} Visual Filters`;
  }

  if (activeFilters.length === 1) {
    return formatVisualFilterSummary(topNFilters[0], datasets, measures);
  }

  const topLabels = topNFilters.map((f) =>
    f.condition.kind === "topN"
      ? `${f.condition.direction === "bottom" ? "Bottom" : "Top"} ${Math.min(MAX_TOP_N_COUNT, f.condition.count)}`
      : "",
  );
  const otherCount = activeFilters.length - topNFilters.length;
  const joinedTop = topLabels.join(" & ");
  if (otherCount === 0) {
    return joinedTop;
  }
  return `${joinedTop} · +${otherCount} ${otherCount === 1 ? "filter" : "filters"}`;
}

function renderCardChromeFreeHeader(
  ctx: CanvasRenderingContext2D,
  card: SnapshotCardRect,
  datasets?: DatasetSummary[],
  measures?: Measure[],
) {
  const { visual, x, y, width } = card;
  const kindMeta = getVisualKindMeta(visual.config.kind);
  const vfBadge = formatSnapshotCardFilterBadge(visual, datasets, measures);

  ctx.save();
  // Header bottom border
  ctx.strokeStyle = "#1e293b";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y + CARD_HEADER_HEIGHT);
  ctx.lineTo(x + width, y + CARD_HEADER_HEIGHT);
  ctx.stroke();

  // Short kind badge
  ctx.font = `600 10px ${FONT_SANS}`;
  const badgeText = kindMeta.shortBadge.toUpperCase();
  const badgeW = Math.max(30, ctx.measureText(badgeText).width + 12);
  drawRoundedRect(ctx, x + 14, y + 10, badgeW, 18, 4);
  ctx.fillStyle = "#1e293b";
  ctx.fill();
  ctx.fillStyle = "#94a3b8";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(badgeText, x + 14 + badgeW / 2, y + 19);

  // Reserve space for Visual Filter pill if present
  let rightReserved = 14;
  if (vfBadge) {
    ctx.font = `500 10px ${FONT_SANS}`;
    const maxPillTextW = Math.max(70, Math.min(220, Math.floor(width * 0.45)) - 16);
    const vfText = truncateText(ctx, vfBadge, maxPillTextW);
    const pillW = ctx.measureText(vfText).width + 16;
    const pillX = x + width - 14 - pillW;
    drawRoundedRect(ctx, pillX, y + 10, pillW, 18, 9);
    ctx.fillStyle = "rgba(139, 92, 246, 0.22)";
    ctx.fill();
    ctx.fillStyle = "#ddd6fe";
    ctx.textAlign = "center";
    ctx.fillText(vfText, pillX + pillW / 2, y + 19);
    rightReserved = pillW + 24;
  }

  // Visual title
  const titleX = x + 14 + badgeW + 8;
  const maxTitleW = Math.max(40, width - (titleX - x) - rightReserved);
  ctx.font = `600 13px ${FONT_SANS}`;
  ctx.fillStyle = "#f1f5f9";
  ctx.textAlign = "left";
  ctx.fillText(truncateText(ctx, visual.title, maxTitleW), titleX, y + 19);
  ctx.restore();
}

function renderKpiBody(
  ctx: CanvasRenderingContext2D,
  data: Extract<VisualData, { kind: "kpiCard" }>,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const formatted = formatMeasureNumber(
    data.value,
    data.format,
    data.decimals,
    data.prefix,
    data.suffix,
  );
  const cx = x + w / 2;
  const cy = y + h / 2;

  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  ctx.font = `600 12px ${FONT_SANS}`;
  ctx.fillStyle = "#94a3b8";
  ctx.fillText(
    truncateText(ctx, data.valueLabel.toUpperCase(), w - 32),
    cx,
    cy - 36,
  );

  ctx.font = `700 42px ${FONT_MONO}`;
  ctx.fillStyle = "#7dd3fc";
  ctx.fillText(truncateText(ctx, formatted, w - 24), cx, cy + 4);

  ctx.font = `500 12px ${FONT_SANS}`;
  ctx.fillStyle = "#64748b";
  const countLabel = `${data.recordCount.toLocaleString()} ${
    data.recordCount === 1 ? "record" : "records"
  }`;
  ctx.fillText(countLabel, cx, cy + 40);
  ctx.restore();
}

function renderTableBody(
  ctx: CanvasRenderingContext2D,
  data: Extract<VisualData, { kind: "table" }>,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const pad = 12;
  const innerX = x + pad;
  const innerY = y + 8;
  const innerW = w - pad * 2;
  const footerH = 22;
  const headerH = 26;
  const rowH = 22;
  const hasTotals = Array.isArray(data.totals) && data.totals.length > 0;
  const totalsH = hasTotals ? 24 : 0;
  const bodyH = Math.max(0, h - 16 - headerH - totalsH - footerH);
  const maxVisibleRows = Math.max(0, Math.floor(bodyH / rowH));

  const visibleCols = data.columns.slice(0, 8);
  if (visibleCols.length === 0) {
    renderPlaceholderBody(ctx, "No columns configured.", x, y, w, h);
    return;
  }
  const colW = innerW / visibleCols.length;
  const numericFlags = visibleCols.map((c) => isNumericDuckDbType(c.duckdbType));

  ctx.save();
  // Header row
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(innerX, innerY, innerW, headerH);
  ctx.strokeStyle = "#334155";
  ctx.beginPath();
  ctx.moveTo(innerX, innerY + headerH);
  ctx.lineTo(innerX + innerW, innerY + headerH);
  ctx.stroke();

  ctx.font = `600 11px ${FONT_SANS}`;
  ctx.fillStyle = "#cbd5e1";
  ctx.textBaseline = "middle";
  for (let c = 0; c < visibleCols.length; c++) {
    const cx = innerX + c * colW;
    ctx.textAlign = numericFlags[c] ? "right" : "left";
    const tx = numericFlags[c] ? cx + colW - 8 : cx + 8;
    ctx.fillText(
      truncateText(ctx, visibleCols[c].label, colW - 14),
      tx,
      innerY + headerH / 2,
    );
  }

  // Data rows
  const shownRows = data.rows.slice(0, maxVisibleRows);
  for (let r = 0; r < shownRows.length; r++) {
    const ry = innerY + headerH + r * rowH;
    if (r % 2 === 1) {
      ctx.fillStyle = "rgba(30, 41, 59, 0.4)";
      ctx.fillRect(innerX, ry, innerW, rowH);
    }
    const row = shownRows[r];
    for (let c = 0; c < visibleCols.length; c++) {
      const val = row[c];
      const cx = innerX + c * colW;
      const isNum = numericFlags[c];
      ctx.textAlign = isNum ? "right" : "left";
      const tx = isNum ? cx + colW - 8 : cx + 8;
      if (val === null || val === undefined) {
        ctx.font = `italic 11px ${FONT_SANS}`;
        ctx.fillStyle = "#64748b";
        ctx.fillText("NULL", tx, ry + rowH / 2);
      } else {
        ctx.font = `400 11px ${FONT_MONO}`;
        ctx.fillStyle = "#e2e8f0";
        ctx.fillText(
          truncateText(ctx, String(val), colW - 14),
          tx,
          ry + rowH / 2,
        );
      }
    }
  }

  // Totals row
  if (hasTotals && data.totals) {
    const ty = innerY + headerH + shownRows.length * rowH;
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(innerX, ty, innerW, totalsH);
    ctx.strokeStyle = "#334155";
    ctx.beginPath();
    ctx.moveTo(innerX, ty);
    ctx.lineTo(innerX + innerW, ty);
    ctx.stroke();

    const firstTextIdx = numericFlags.findIndex((f) => !f);
    ctx.font = `700 11px ${FONT_MONO}`;
    ctx.fillStyle = "#f8fafc";
    for (let c = 0; c < visibleCols.length; c++) {
      const cx = innerX + c * colW;
      const isNum = numericFlags[c];
      ctx.textAlign = isNum ? "right" : "left";
      const tx = isNum ? cx + colW - 8 : cx + 8;
      const val = data.totals[c];
      const text =
        val !== null && val !== undefined
          ? String(val)
          : c === firstTextIdx
            ? "Total"
            : "";
      if (text) {
        ctx.fillText(truncateText(ctx, text, colW - 14), tx, ty + totalsH / 2);
      }
    }
  }

  // Subtle footer caption
  const fy = y + h - footerH / 2 - 2;
  ctx.font = `500 10px ${FONT_SANS}`;
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "left";
  const colNote =
    data.columns.length > visibleCols.length
      ? ` · ${visibleCols.length}/${data.columns.length} cols`
      : "";
  ctx.fillText(
    `Showing ${shownRows.length} of ${data.totalRows.toLocaleString()} rows${colNote}`,
    innerX + 4,
    fy,
  );
  ctx.restore();
}

function formatMatrixCell(
  value: number | null | undefined,
  spec?: MatrixValueSpec,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  if (spec?.numberFormat && spec.numberFormat !== "auto") {
    return formatMeasureNumber(value, spec.numberFormat, spec.decimals ?? null);
  }
  return formatMeasureNumber(
    value,
    "number",
    spec?.decimals ?? (Number.isInteger(value) ? 0 : 2),
  );
}

function renderMatrixBody(
  ctx: CanvasRenderingContext2D,
  data: Extract<VisualData, { kind: "matrix" }>,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const pad = 12;
  const innerX = x + pad;
  const innerY = y + 8;
  const innerW = w - pad * 2;
  const headerH = 26;
  const rowH = 22;

  if (data.rows.length === 0) {
    renderPlaceholderBody(ctx, "No rows returned for Matrix.", x, y, w, h);
    return;
  }

  const hasColPivot = data.columnKeys.length > 0;
  const multiVal = data.valueSpecs.length > 1;
  const headers: Array<{ label: string; isNumeric: boolean }> =
    data.rowLabels.map((lbl) => ({ label: lbl, isNumeric: false }));

  if (hasColPivot) {
    for (const ck of data.columnKeys) {
      const ckLabel = ck.join(" · ");
      for (const vs of data.valueSpecs) {
        headers.push({
          label: multiVal ? `${ckLabel} (${vs.label})` : ckLabel,
          isNumeric: true,
        });
      }
    }
    if (data.showRowTotals) {
      for (const vs of data.valueSpecs) {
        headers.push({
          label: multiVal ? `Total (${vs.label})` : "Total",
          isNumeric: true,
        });
      }
    }
  } else {
    for (const vs of data.valueSpecs) {
      headers.push({ label: vs.label, isNumeric: true });
    }
  }

  const flatRows: string[][] = data.rows.map((mrow) => {
    const row: string[] = [...mrow.rowKeys];
    for (const colSlice of mrow.cells) {
      colSlice.forEach((v, vIdx) =>
        row.push(formatMatrixCell(v, data.valueSpecs[vIdx])),
      );
    }
    if (hasColPivot && data.showRowTotals) {
      mrow.rowTotals.forEach((v, vIdx) =>
        row.push(formatMatrixCell(v, data.valueSpecs[vIdx])),
      );
    }
    return row;
  });

  const hasColTotals =
    data.showColumnTotals && data.rowLabels.length > 0 && flatRows.length > 0;
  const totalsRow: string[] | null = hasColTotals
    ? (() => {
        const row: string[] = ["Total"];
        for (let i = 1; i < data.rowLabels.length; i++) row.push("");
        if (hasColPivot) {
          for (const colTot of data.columnTotals) {
            colTot.forEach((v, vIdx) =>
              row.push(formatMatrixCell(v, data.valueSpecs[vIdx])),
            );
          }
          if (data.showRowTotals) {
            data.grandTotals.forEach((v, vIdx) =>
              row.push(formatMatrixCell(v, data.valueSpecs[vIdx])),
            );
          }
        } else {
          data.grandTotals.forEach((v, vIdx) =>
            row.push(formatMatrixCell(v, data.valueSpecs[vIdx])),
          );
        }
        return row;
      })()
    : null;

  const visibleCols = headers.slice(0, 9);
  const colW = innerW / Math.max(1, visibleCols.length);
  const totalsH = totalsRow ? 24 : 0;
  const isTruncatedCols = headers.length > visibleCols.length;
  const maxRowsWithFooter = Math.max(
    0,
    Math.floor((h - 38 - headerH - totalsH) / rowH),
  );
  const needsFooter = isTruncatedCols || flatRows.length > maxRowsWithFooter;
  const maxVisibleRows = needsFooter
    ? maxRowsWithFooter
    : Math.max(0, Math.floor((h - 24 - headerH - totalsH) / rowH));

  ctx.save();
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(innerX, innerY, innerW, headerH);
  ctx.strokeStyle = "#334155";
  ctx.beginPath();
  ctx.moveTo(innerX, innerY + headerH);
  ctx.lineTo(innerX + innerW, innerY + headerH);
  ctx.stroke();

  ctx.font = `600 11px ${FONT_SANS}`;
  ctx.fillStyle = "#cbd5e1";
  ctx.textBaseline = "middle";
  visibleCols.forEach((col, c) => {
    const cx = innerX + c * colW;
    ctx.textAlign = col.isNumeric ? "right" : "left";
    const tx = col.isNumeric ? cx + colW - 8 : cx + 8;
    ctx.fillText(
      truncateText(ctx, col.label, colW - 14),
      tx,
      innerY + headerH / 2,
    );
  });

  const shownRows = flatRows.slice(0, maxVisibleRows);
  shownRows.forEach((row, r) => {
    const ry = innerY + headerH + r * rowH;
    if (r % 2 === 1) {
      ctx.fillStyle = "rgba(30, 41, 59, 0.4)";
      ctx.fillRect(innerX, ry, innerW, rowH);
    }
    visibleCols.forEach((col, c) => {
      const cx = innerX + c * colW;
      ctx.textAlign = col.isNumeric ? "right" : "left";
      const tx = col.isNumeric ? cx + colW - 8 : cx + 8;
      ctx.font = col.isNumeric ? `400 11px ${FONT_MONO}` : `500 11px ${FONT_SANS}`;
      ctx.fillStyle = col.isNumeric ? "#e2e8f0" : "#cbd5e1";
      ctx.fillText(
        truncateText(ctx, row[c] ?? "", colW - 14),
        tx,
        ry + rowH / 2,
      );
    });
  });

  if (totalsRow) {
    const ty = innerY + headerH + shownRows.length * rowH;
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(innerX, ty, innerW, totalsH);
    ctx.strokeStyle = "#334155";
    ctx.beginPath();
    ctx.moveTo(innerX, ty);
    ctx.lineTo(innerX + innerW, ty);
    ctx.stroke();

    ctx.font = `700 11px ${FONT_MONO}`;
    ctx.fillStyle = "#f8fafc";
    visibleCols.forEach((col, c) => {
      const cx = innerX + c * colW;
      ctx.textAlign = col.isNumeric ? "right" : "left";
      const tx = col.isNumeric ? cx + colW - 8 : cx + 8;
      ctx.fillText(
        truncateText(ctx, totalsRow[c] ?? "", colW - 14),
        tx,
        ty + totalsH / 2,
      );
    });
  }

  if (needsFooter) {
    const colNote = isTruncatedCols
      ? ` · ${visibleCols.length}/${headers.length} cols`
      : "";
    ctx.font = `500 10px ${FONT_SANS}`;
    ctx.fillStyle = "#64748b";
    ctx.textAlign = "left";
    ctx.fillText(
      `Showing ${shownRows.length} of ${flatRows.length.toLocaleString()} rows${colNote}`,
      innerX + 4,
      y + h - 12,
    );
  }
  ctx.restore();
}

function renderPlaceholderBody(
  ctx: CanvasRenderingContext2D,
  message: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.save();
  ctx.strokeStyle = "#334155";
  ctx.setLineDash([4, 4]);
  drawRoundedRect(ctx, x + 16, y + 16, w - 32, h - 32, 8);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = `500 12px ${FONT_SANS}`;
  ctx.fillStyle = "#64748b";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(truncateText(ctx, message, w - 56), x + w / 2, y + h / 2);
  ctx.restore();
}

function renderChartFallbackBody(
  ctx: CanvasRenderingContext2D,
  data: VisualData,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  if (data.kind === "barChart") {
    const items = data.categories.slice(0, 6).map((cat, idx) => ({
      label: cat,
      value: data.values[idx] ?? 0,
    }));
    if (items.length === 0) {
      renderPlaceholderBody(ctx, "No rows returned for Bar Chart.", x, y, w, h);
      return;
    }
    const maxVal = Math.max(1, ...items.map((i) => Math.abs(i.value)));
    ctx.save();
    ctx.font = `500 11px ${FONT_SANS}`;
    items.forEach((item, idx) => {
      const ry = y + 18 + idx * 32;
      if (ry + 24 > y + h - 8) return;
      ctx.fillStyle = "#cbd5e1";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(truncateText(ctx, item.label, 120), x + 16, ry + 10);
      const barMaxW = Math.max(40, w - 236);
      const barW = Math.max(4, (Math.abs(item.value) / maxVal) * barMaxW);
      drawRoundedRect(ctx, x + 144, ry + 3, barW, 14, 3);
      ctx.fillStyle = "#38bdf8";
      ctx.fill();
      ctx.fillStyle = "#94a3b8";
      ctx.font = `500 10px ${FONT_MONO}`;
      const valX = x + 150 + barW;
      const maxValW = Math.max(24, x + w - 12 - valX);
      ctx.fillText(
        truncateText(ctx, item.value.toLocaleString(), maxValW),
        valX,
        ry + 10,
      );
      ctx.font = `500 11px ${FONT_SANS}`;
    });
    ctx.restore();
    return;
  }

  renderPlaceholderBody(
    ctx,
    data.kind === "seriesChart"
      ? `${data.series.length} series across ${data.categories.length} categories`
      : data.kind === "scatter"
        ? `${data.series.reduce((sum, s) => sum + s.points.length, 0)} scatter points`
        : "Visual snapshot unavailable",
    x,
    y,
    w,
    h,
  );
}

export async function composePageSnapshot(
  input: ComposePageSnapshotInput,
): Promise<ComposedPageSnapshot> {
  const requestedRatio = input.pixelRatio ?? PAGE_SNAPSHOT_PIXEL_RATIO;
  const layout = computePageSnapshotLayout({
    reportName: input.reportName,
    pageName: input.pageName,
    visuals: input.visuals,
    slicers: input.slicers,
    crossFilters: input.crossFilters,
    drillThroughFilters: input.drillThroughFilters,
    datasets: input.datasets,
    exportedAt: input.exportedAt,
    pageNumber: input.pageNumber,
    totalPages: input.totalPages,
  });

  // Clamp pixelRatio so tall Pages never exceed browser or Rust 16,384 px limits.
  const maxRatioW = MAX_CANVAS_PIXELS / Math.max(1, layout.width);
  const maxRatioH = MAX_CANVAS_PIXELS / Math.max(1, layout.height);
  const pixelRatio = Math.min(requestedRatio, maxRatioW, maxRatioH);

  const pixelWidth = Math.max(1, Math.round(layout.width * pixelRatio));
  const pixelHeight = Math.max(1, Math.round(layout.height * pixelRatio));

  const canvas = input.createCanvas
    ? input.createCanvas(pixelWidth, pixelHeight)
    : (() => {
        const el = document.createElement("canvas");
        el.width = pixelWidth;
        el.height = pixelHeight;
        return el;
      })();

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Unable to initialize 2D canvas context for Page snapshot");
  }

  const loadImage = input.loadImage ?? defaultLoadImage;

  ctx.save();
  ctx.scale(pixelRatio, pixelRatio);

  // Solid opaque dark slate background (critical for both PNG and JPEG PDF)
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, layout.width, layout.height);

  renderHeader(ctx, layout);

  if (layout.cards.length === 0) {
    renderPlaceholderBody(
      ctx,
      "No Visuals on this Page",
      OUTER_PADDING,
      OUTER_PADDING + layout.headerHeight,
      layout.width - OUTER_PADDING * 2,
      160,
    );
  }

  for (const card of layout.cards) {
    // Card container (no selection highlight or hover buttons)
    drawRoundedRect(ctx, card.x, card.y, card.width, card.height, 12);
    ctx.fillStyle = "#111827";
    ctx.fill();
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    ctx.stroke();

    renderCardChromeFreeHeader(ctx, card, input.datasets, input.measures);

    const bodyX = card.x + 1;
    const bodyY = card.y + CARD_HEADER_HEIGHT + 1;
    const bodyW = card.width - 2;
    const bodyH = card.height - CARD_HEADER_HEIGHT - 2;

    const source = input.sources.get(card.visual.id);
    const data = source?.data ?? null;

    ctx.save();
    ctx.beginPath();
    ctx.rect(bodyX, bodyY, bodyW, bodyH);
    ctx.clip();

    if (source?.error) {
      renderPlaceholderBody(
        ctx,
        `Unable to render Visual: ${source.error}`,
        bodyX,
        bodyY,
        bodyW,
        bodyH,
      );
    } else if (!data) {
      renderPlaceholderBody(
        ctx,
        "Visual data still loading…",
        bodyX,
        bodyY,
        bodyW,
        bodyH,
      );
    } else if (data.kind === "incomplete") {
      renderPlaceholderBody(ctx, data.message, bodyX, bodyY, bodyW, bodyH);
    } else if (data.kind === "kpiCard") {
      renderKpiBody(ctx, data, bodyX, bodyY, bodyW, bodyH);
    } else if (data.kind === "table") {
      renderTableBody(ctx, data, bodyX, bodyY, bodyW, bodyH);
    } else if (data.kind === "matrix") {
      renderMatrixBody(ctx, data, bodyX, bodyY, bodyW, bodyH);
    } else {
      // ECharts-backed Visuals (barChart, seriesChart, scatter)
      const chartUrl = source?.getChartDataUrl() ?? null;
      const img = chartUrl ? await loadImage(chartUrl) : null;
      if (img) {
        const pad = 10;
        const availW = bodyW - pad * 2;
        const availH = bodyH - pad * 2;
        const natW =
          "naturalWidth" in img &&
          typeof img.naturalWidth === "number" &&
          img.naturalWidth > 0
            ? img.naturalWidth
            : availW;
        const natH =
          "naturalHeight" in img &&
          typeof img.naturalHeight === "number" &&
          img.naturalHeight > 0
            ? img.naturalHeight
            : availH;
        const scale = Math.min(availW / natW, availH / natH);
        const drawW = natW * scale;
        const drawH = natH * scale;
        const drawX = bodyX + pad + (availW - drawW) / 2;
        const drawY = bodyY + pad + (availH - drawH) / 2;
        ctx.drawImage(img, drawX, drawY, drawW, drawH);
      } else {
        renderChartFallbackBody(ctx, data, bodyX, bodyY, bodyW, bodyH);
      }
    }

    ctx.restore();
  }

  ctx.restore();

  const dataUrl =
    input.format === "png"
      ? canvas.toDataURL("image/png")
      : canvas.toDataURL("image/jpeg", 0.96);

  if (!dataUrl || dataUrl === "data:,") {
    throw new Error("Canvas failed to encode Page snapshot image");
  }

  return {
    dataUrl,
    width: pixelWidth,
    height: pixelHeight,
    layout,
  };
}
