import { useEffect, useRef } from "react";
import type { Page } from "../lib/ipc";

interface DrillThroughContextMenuProps {
  x: number;
  y: number;
  datumLabel: string;
  targets: Page[];
  onSelectTarget: (targetPage: Page) => void;
  onClose: () => void;
}

export function DrillThroughContextMenu({
  x,
  y,
  datumLabel,
  targets,
  onSelectTarget,
  onClose,
}: DrillThroughContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onCloseRef.current();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onCloseRef.current();
      }
    };
    const handleDismiss = () => onCloseRef.current();

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("scroll", handleDismiss, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("scroll", handleDismiss, true);
    };
  }, []);

  if (targets.length === 0) return null;

  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  const clampedLeft = Math.max(8, Math.min(x, viewportW - 260));
  const clampedTop = Math.max(8, Math.min(y, viewportH - (targets.length * 36 + 52)));

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Drill-through actions"
      style={{ left: clampedLeft, top: clampedTop }}
      className="fixed z-50 min-w-56 max-w-xs rounded-xl border border-slate-700 bg-slate-900 p-1.5 text-xs text-slate-100 shadow-2xl"
    >
      <div className="truncate border-b border-slate-800 px-2.5 py-1.5 text-[10px] font-medium text-slate-400">
        {datumLabel}
      </div>
      <div className="mt-1 space-y-0.5">
        {targets.map((target) => (
          <button
            key={target.id}
            type="button"
            role="menuitem"
            onClick={() => {
              onSelectTarget(target);
              onClose();
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-amber-100 hover:bg-amber-500/20"
          >
            <span className="truncate">Drill through → {target.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
