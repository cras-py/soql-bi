import { useId } from "react";

interface BrandLogoProps {
  className?: string;
}

export function BrandLogo({ className = "h-8 w-8" }: BrandLogoProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `${uid}-bg`;
  const rimId = `${uid}-rim`;
  const cloudStrokeId = `${uid}-cloud-stroke`;
  const cloudFillId = `${uid}-cloud-fill`;
  const bar1Id = `${uid}-bar1`;
  const bar2Id = `${uid}-bar2`;
  const bar3Id = `${uid}-bar3`;
  const dotId = `${uid}-dot`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="256"
          y1="24"
          x2="256"
          y2="488"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#19253b" />
          <stop offset="52%" stopColor="#111a2e" />
          <stop offset="100%" stopColor="#0b1120" />
        </linearGradient>
        <linearGradient
          id={rimId}
          x1="256"
          y1="24"
          x2="256"
          y2="488"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.45" />
          <stop offset="45%" stopColor="#475569" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#64748b" stopOpacity="0.32" />
        </linearGradient>
        <linearGradient
          id={cloudStrokeId}
          x1="94"
          y1="358"
          x2="418"
          y2="162"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#3b82f6" />
          <stop offset="35%" stopColor="#38bdf8" />
          <stop offset="72%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
        <linearGradient
          id={cloudFillId}
          x1="256"
          y1="158"
          x2="256"
          y2="358"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.25" />
        </linearGradient>
        <linearGradient
          id={bar1Id}
          x1="198"
          y1="274"
          x2="198"
          y2="346"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#0284c7" />
        </linearGradient>
        <linearGradient
          id={bar2Id}
          x1="256"
          y1="244"
          x2="256"
          y2="346"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#22d3ee" />
          <stop offset="100%" stopColor="#0891b2" />
        </linearGradient>
        <linearGradient
          id={bar3Id}
          x1="314"
          y1="214"
          x2="314"
          y2="346"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
        <radialGradient
          id={dotId}
          cx="310"
          cy="182"
          r="20"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#fef08a" />
          <stop offset="55%" stopColor="#fbbf24" />
          <stop offset="100%" stopColor="#f59e0b" />
        </radialGradient>
      </defs>

      <rect x="24" y="24" width="464" height="464" rx="108" fill={`url(#${bgId})`} />
      <rect
        x="26"
        y="26"
        width="460"
        height="460"
        rx="106"
        stroke={`url(#${rimId})`}
        strokeWidth="4"
      />

      <g transform="translate(12, 8)">
        <path
          d="M 154 358 L 354 358 C 394 358 424 328 424 290 C 424 256 399 229 366 224 C 359 172 315 134 262 134 C 221 134 185 158 168 193 C 162 191 155 190 148 190 C 117 190 94 214 94 244 C 94 248 94.5 251.5 95.3 255 C 76 266 64 287 64 310 C 64 337 86 358 114 358 Z"
          fill={`url(#${cloudFillId})`}
        />
        <path
          d="M 178 350 L 178 296 C 178 285 187 276 198 276 C 209 276 218 285 218 296 L 218 350 Z"
          fill={`url(#${bar1Id})`}
        />
        <path
          d="M 236 350 L 236 266 C 236 255 245 246 256 246 C 267 246 276 255 276 266 L 276 350 Z"
          fill={`url(#${bar2Id})`}
        />
        <path
          d="M 294 350 L 294 236 C 294 225 303 216 314 216 C 325 216 334 225 334 236 L 334 350 Z"
          fill={`url(#${bar3Id})`}
        />
        <circle cx="314" cy="186" r="14.5" fill={`url(#${dotId})`} />
        <path
          d="M 114 358 L 354 358 C 394 358 424 328 424 290 C 424 256 399 229 366 224 C 359 172 315 134 262 134 C 221 134 185 158 168 193 C 162 191 155 190 148 190 C 117 190 94 214 94 244 C 94 248 94.5 251.5 95.3 255 C 76 266 64 287 64 310 C 64 337 86 358 114 358 Z"
          stroke={`url(#${cloudStrokeId})`}
          strokeWidth="18"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
