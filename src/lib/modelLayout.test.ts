import { describe, expect, it } from "vitest";
import type { DatasetSummary, NodePosition, Relationship } from "./ipc";
import {
  autoArrangeNodes,
  computeColumnPortOffsetY,
  computeEdgeGeometry,
  computeFitToView,
  estimateNodeSize,
  MAX_ZOOM,
  MIN_ZOOM,
  NODE_HEADER_HEIGHT,
  NODE_WIDTH,
  resolveNodePositions,
  zoomAroundPoint,
  type NodeRect,
} from "./modelLayout";

function makeDataset(
  id: string,
  name: string,
  columnNames: string[],
  isDerived = false,
): DatasetSummary {
  return {
    id,
    name,
    orgConnectionId: isDerived ? "" : "org-1",
    soql: isDerived ? "" : `SELECT ${columnNames.join(", ")} FROM ${name}`,
    maxRows: isDerived ? 0 : 150_000,
    rowCount: 100,
    isDerived,
    columns: columnNames.map((col) => ({
      name: col,
      duckdbType: "VARCHAR",
      salesforceType: isDerived ? null : "string",
    })),
  };
}

function makeRel(
  id: string,
  fromDatasetId: string,
  fromColumn: string,
  toDatasetId: string,
  toColumn: string,
  filterDirection: "single" | "bidirectional" = "single",
): Relationship {
  return {
    id,
    fromDatasetId,
    fromColumn,
    toDatasetId,
    toColumn,
    filterDirection,
  };
}

function rectsOverlap(a: NodeRect, b: NodeRect, minGap = 0): boolean {
  return !(
    a.x + a.width + minGap <= b.x ||
    b.x + b.width + minGap <= a.x ||
    a.y + a.height + minGap <= b.y ||
    b.y + b.height + minGap <= a.y
  );
}

describe("modelLayout", () => {
  it("produces deterministic, non-overlapping layered coordinates for connected components and isolated tables", () => {
    const datasets = [
      makeDataset("ds-acc", "Accounts", ["Id", "Name", "Industry"]),
      makeDataset("ds-opp", "Opportunities", [
        "Id",
        "AccountId",
        "OwnerId",
        "Amount",
        "StageName",
      ]),
      makeDataset("ds-usr", "Users", ["Id", "Name", "Region"]),
      makeDataset("ds-case", "Cases", ["Id", "AccountId", "Status"]),
      makeDataset("ds-prod", "Products", ["Id", "Name", "Family"]),
      makeDataset("dt-kpi", "MonthlyKPIs", ["Month", "Target"], true),
    ];
    const relationships = [
      makeRel("r1", "ds-acc", "Id", "ds-opp", "AccountId"),
      makeRel("r2", "ds-acc", "Id", "ds-case", "AccountId"),
      makeRel("r3", "ds-usr", "Id", "ds-opp", "OwnerId"),
    ];

    const first = autoArrangeNodes(datasets, relationships);
    const second = autoArrangeNodes(datasets, [...relationships].reverse());

    // Exact determinism regardless of relationship ordering.
    expect(first).toEqual(second);
    expect(Object.keys(first).sort()).toEqual(datasets.map((d) => d.id).sort());

    // Parent (1-side) Accounts should sit to the left of its children Opportunities & Cases.
    expect(first["ds-acc"].x).toBeLessThan(first["ds-opp"].x);
    expect(first["ds-acc"].x).toBeLessThan(first["ds-case"].x);

    // No two node cards overlap (with at least 20px breathing room).
    const rects: NodeRect[] = datasets.map((ds) => {
      const size = estimateNodeSize(ds);
      const pos = first[ds.id];
      return { x: pos.x, y: pos.y, width: size.width, height: size.height };
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(rectsOverlap(rects[i], rects[j], 20)).toBe(false);
      }
    }
  });

  it("scales cleanly without overlaps for 20+ Datasets", () => {
    const datasets = Array.from({ length: 22 }, (_, i) =>
      makeDataset(`ds-${i}`, `Table_${String(i).padStart(2, "0")}`, [
        "Id",
        "ParentId",
        "Name",
        "Amount",
        "CreatedDate",
      ]),
    );
    const relationships = [
      makeRel("r1", "ds-0", "Id", "ds-1", "ParentId"),
      makeRel("r2", "ds-0", "Id", "ds-2", "ParentId"),
      makeRel("r3", "ds-1", "Id", "ds-3", "ParentId"),
      makeRel("r4", "ds-4", "Id", "ds-5", "ParentId"),
      makeRel("r5", "ds-5", "Id", "ds-6", "ParentId"),
    ];

    const layout = autoArrangeNodes(datasets, relationships);
    const rects: NodeRect[] = datasets.map((ds) => {
      const size = estimateNodeSize(ds);
      return { ...layout[ds.id], ...size };
    });

    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(rectsOverlap(rects[i], rects[j], 16)).toBe(false);
      }
    }
  });

  it("preserves persisted node coordinates and places newly added tables without overlapping existing ones", () => {
    const dsAcc = makeDataset("ds-acc", "Accounts", ["Id", "Name"]);
    const dsOpp = makeDataset("ds-opp", "Opportunities", ["Id", "AccountId"]);
    const dsNew = makeDataset("ds-new", "Contacts", ["Id", "AccountId"]);

    const persisted: Record<string, NodePosition> = {
      "ds-acc": { x: 100, y: 150 },
      "ds-opp": { x: 520, y: 180 },
      "deleted-ds": { x: 999, y: 999 },
    };

    const resolved = resolveNodePositions(
      [dsAcc, dsOpp, dsNew],
      [makeRel("r1", "ds-acc", "Id", "ds-opp", "AccountId")],
      persisted,
    );

    expect(resolved["ds-acc"]).toEqual({ x: 100, y: 150 });
    expect(resolved["ds-opp"]).toEqual({ x: 520, y: 180 });
    expect(resolved["deleted-ds"]).toBeUndefined();
    expect(resolved["ds-new"]).toBeDefined();

    const accRect = { ...resolved["ds-acc"], ...estimateNodeSize(dsAcc) };
    const oppRect = { ...resolved["ds-opp"], ...estimateNodeSize(dsOpp) };
    const newRect = { ...resolved["ds-new"], ...estimateNodeSize(dsNew) };
    expect(rectsOverlap(newRect, accRect, 16)).toBe(false);
    expect(rectsOverlap(newRect, oppRect, 16)).toBe(false);
  });

  it("computes Fit-to-View transform that places all nodes inside viewport bounds and clamps zoom", () => {
    expect(computeFitToView([], 1000, 600)).toEqual({ x: 0, y: 0, zoom: 1 });

    // Large bounding box requires zooming out so every corner fits inside viewport with padding.
    const wideRects: NodeRect[] = [
      { x: 0, y: 0, width: NODE_WIDTH, height: 240 },
      { x: 1600, y: 900, width: NODE_WIDTH, height: 240 },
    ];
    const vpW = 1000;
    const vpH = 600;
    const pad = 40;
    const fit = computeFitToView(wideRects, vpW, vpH, pad);

    expect(fit.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(fit.zoom).toBeLessThan(1);

    for (const r of wideRects) {
      const screenLeft = fit.x + r.x * fit.zoom;
      const screenRight = fit.x + (r.x + r.width) * fit.zoom;
      const screenTop = fit.y + r.y * fit.zoom;
      const screenBottom = fit.y + (r.y + r.height) * fit.zoom;
      expect(screenLeft).toBeGreaterThanOrEqual(pad - 1);
      expect(screenRight).toBeLessThanOrEqual(vpW - pad + 1);
      expect(screenTop).toBeGreaterThanOrEqual(pad - 1);
      expect(screenBottom).toBeLessThanOrEqual(vpH - pad + 1);
    }

    // Single small card does not over-zoom above 1.0.
    const smallFit = computeFitToView(
      [{ x: 40, y: 40, width: NODE_WIDTH, height: 180 }],
      1200,
      800,
      40,
    );
    expect(smallFit.zoom).toBe(1);
  });

  it("zooms around a cursor pivot point without shifting the world coordinate under the cursor", () => {
    const start = { x: 120, y: 80, zoom: 1 };
    const pivotX = 400;
    const pivotY = 300;
    const worldBeforeX = (pivotX - start.x) / start.zoom;
    const worldBeforeY = (pivotY - start.y) / start.zoom;

    const zoomed = zoomAroundPoint(start, 1.5, pivotX, pivotY);
    expect(zoomed.zoom).toBe(1.5);

    const worldAfterX = (pivotX - zoomed.x) / zoomed.zoom;
    const worldAfterY = (pivotY - zoomed.y) / zoomed.zoom;
    expect(worldAfterX).toBeCloseTo(worldBeforeX, 5);
    expect(worldAfterY).toBeCloseTo(worldBeforeY, 5);

    // Clamps to MIN_ZOOM / MAX_ZOOM
    expect(zoomAroundPoint(start, 10, pivotX, pivotY).zoom).toBe(MAX_ZOOM);
    expect(zoomAroundPoint(start, 0.01, pivotX, pivotY).zoom).toBe(MIN_ZOOM);
  });

  it("computes column port offsets and smooth cubic-bezier edge geometry anchored to matching sides", () => {
    const cols = ["Id", "Name", "AccountId", "Amount"];
    const idY = computeColumnPortOffsetY(cols, "Id", false);
    const accIdY = computeColumnPortOffsetY(cols, "accountid", false); // case-insensitive
    const collapsedY = computeColumnPortOffsetY(cols, "AccountId", true);

    expect(idY).toBeGreaterThan(NODE_HEADER_HEIGHT);
    expect(accIdY).toBeGreaterThan(idY);
    expect(collapsedY).toBe(NODE_HEADER_HEIGHT / 2);

    const leftCard: NodeRect = { x: 40, y: 60, width: NODE_WIDTH, height: 220 };
    const rightCard: NodeRect = {
      x: 460,
      y: 120,
      width: NODE_WIDTH,
      height: 220,
    };

    const edge = computeEdgeGeometry(leftCard, rightCard, idY, accIdY);
    expect(edge.startSide).toBe("right");
    expect(edge.endSide).toBe("left");
    expect(edge.startX).toBe(leftCard.x + leftCard.width);
    expect(edge.endX).toBe(rightCard.x);
    expect(edge.pathD.startsWith("M ")).toBe(true);
    expect(edge.pathD).toContain(" C ");
    expect(edge.midX).toBeGreaterThan(edge.startX);
    expect(edge.midX).toBeLessThan(edge.endX);
  });
});
