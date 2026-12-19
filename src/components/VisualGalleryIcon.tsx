import type { VisualKind } from "../lib/ipc";

export function VisualGalleryIcon({
  kind,
  className = "h-4 w-4 shrink-0",
}: {
  kind: VisualKind;
  className?: string;
}) {
  switch (kind) {
    case "clusteredColumn":
    case "barChart":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <rect x="2" y="10" width="3.5" height="8" rx="0.8" />
          <rect x="6.5" y="5" width="3.5" height="13" rx="0.8" opacity="0.65" />
          <rect x="11.5" y="7" width="3.5" height="11" rx="0.8" />
          <rect x="16" y="3" width="3" height="15" rx="0.8" opacity="0.65" />
        </svg>
      );
    case "stackedColumn":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <rect x="2.5" y="11" width="4" height="7" rx="0.6" />
          <rect x="2.5" y="6" width="4" height="4" rx="0.6" opacity="0.55" />
          <rect x="8" y="9" width="4" height="9" rx="0.6" />
          <rect x="8" y="3" width="4" height="5" rx="0.6" opacity="0.55" />
          <rect x="13.5" y="12" width="4" height="6" rx="0.6" />
          <rect x="13.5" y="7" width="4" height="4" rx="0.6" opacity="0.55" />
        </svg>
      );
    case "clusteredBar":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <rect x="2" y="2.5" width="14" height="3.2" rx="0.8" />
          <rect x="2" y="6.5" width="9" height="3.2" rx="0.8" opacity="0.65" />
          <rect x="2" y="11.2" width="12" height="3.2" rx="0.8" />
          <rect x="2" y="15.2" width="7" height="3" rx="0.8" opacity="0.65" />
        </svg>
      );
    case "stackedBar":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <rect x="2" y="3" width="8" height="3.8" rx="0.6" />
          <rect x="11" y="3" width="6.5" height="3.8" rx="0.6" opacity="0.55" />
          <rect x="2" y="8.2" width="6" height="3.8" rx="0.6" />
          <rect x="9" y="8.2" width="5" height="3.8" rx="0.6" opacity="0.55" />
          <rect x="2" y="13.4" width="10" height="3.8" rx="0.6" />
          <rect x="13" y="13.4" width="4" height="3.8" rx="0.6" opacity="0.55" />
        </svg>
      );
    case "line":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`${className} fill-none stroke-current`}
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <polyline points="2.5,14.5 7,9.5 11.5,12 17.5,4.5" />
          <circle cx="2.5" cy="14.5" r="1.2" className="fill-current" />
          <circle cx="7" cy="9.5" r="1.2" className="fill-current" />
          <circle cx="11.5" cy="12" r="1.2" className="fill-current" />
          <circle cx="17.5" cy="4.5" r="1.2" className="fill-current" />
        </svg>
      );
    case "area":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <path
            d="M2.5,16 L2.5,12.5 L7.5,8 L12.5,11 L17.5,5 L17.5,16 Z"
            className="fill-current opacity-35"
          />
          <polyline
            points="2.5,12.5 7.5,8 12.5,11 17.5,5"
            className="fill-none stroke-current"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "combo":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <rect x="2.5" y="11" width="3.5" height="6.5" rx="0.7" className="fill-current opacity-65" />
          <rect x="8.2" y="8" width="3.5" height="9.5" rx="0.7" className="fill-current opacity-65" />
          <rect x="14" y="10" width="3.5" height="7.5" rx="0.7" className="fill-current opacity-65" />
          <polyline
            points="4,8.5 10,4.5 15.8,6.5"
            className="fill-none stroke-current"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "kpiCard":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <rect
            x="2"
            y="3.5"
            width="16"
            height="13"
            rx="2"
            className="fill-none stroke-current"
            strokeWidth="1.5"
          />
          <text
            x="10"
            y="12.5"
            textAnchor="middle"
            fontSize="6.5"
            fontWeight="700"
            className="fill-current"
          >
            123
          </text>
        </svg>
      );
    case "pie":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <circle cx="10" cy="10" r="7.2" className="fill-current opacity-40" />
          <path d="M10,10 L10,2.8 A7.2,7.2 0 0,1 17.2,10 Z" className="fill-current" />
        </svg>
      );
    case "donut":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <circle
            cx="10"
            cy="10"
            r="6"
            className="fill-none stroke-current opacity-35"
            strokeWidth="3.2"
          />
          <path
            d="M10,4 A6,6 0 0,1 16,10"
            className="fill-none stroke-current"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "funnel":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <polygon points="2.5,3.5 17.5,3.5 15.2,7 4.8,7" />
          <polygon points="5.2,8.5 14.8,8.5 13,12 7,12" opacity="0.75" />
          <polygon points="7.5,13.5 12.5,13.5 11.4,17 8.6,17" opacity="0.5" />
        </svg>
      );
    case "treemap":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={`${className} fill-current`}>
          <rect x="2.5" y="3" width="8.5" height="9" rx="1" />
          <rect x="12" y="3" width="5.5" height="5" rx="1" opacity="0.7" />
          <rect x="12" y="9" width="5.5" height="8" rx="1" opacity="0.5" />
          <rect x="2.5" y="13" width="8.5" height="4" rx="1" opacity="0.7" />
        </svg>
      );
    case "scatter":
      return (
        <svg aria-hidden="true" viewBox="0 0 20 20" className={className}>
          <polyline
            points="3,3 3,17 17,17"
            className="fill-none stroke-current opacity-60"
            strokeWidth="1.4"
          />
          <circle cx="7" cy="12" r="2" className="fill-current" />
          <circle cx="11.5" cy="8" r="2.6" className="fill-current opacity-75" />
          <circle cx="15" cy="11.5" r="1.6" className="fill-current" />
          <circle cx="14.5" cy="5.5" r="1.8" className="fill-current opacity-60" />
        </svg>
      );
    case "table":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`${className} fill-none stroke-current`}
          strokeWidth="1.5"
        >
          <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" />
          <line x1="2.5" y1="8" x2="17.5" y2="8" />
          <line x1="8" y1="8" x2="8" y2="16.5" />
          <line x1="13" y1="8" x2="13" y2="16.5" />
        </svg>
      );
    case "matrix":
      return (
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          className={`${className} fill-none stroke-current`}
          strokeWidth="1.5"
        >
          <rect x="2.5" y="3.5" width="15" height="13" rx="1.5" />
          <rect x="2.5" y="3.5" width="5" height="4.5" className="fill-current opacity-30" />
          <line x1="2.5" y1="8" x2="17.5" y2="8" />
          <line x1="2.5" y1="12.5" x2="17.5" y2="12.5" />
          <line x1="7.5" y1="3.5" x2="7.5" y2="16.5" />
          <line x1="12.5" y1="8" x2="12.5" y2="16.5" />
        </svg>
      );
  }
}
