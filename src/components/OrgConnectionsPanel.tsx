import { useState } from "react";
import type { DiscoveredSfOrg, OrgConnection } from "../lib/ipc";

interface OrgConnectionsPanelProps {
  orgConnections: OrgConnection[];
  selectedOrgId: string;
  discoveredOrgs: DiscoveredSfOrg[];
  discovering: boolean;
  error: string | null;
  onSelectOrg: (id: string) => void;
  onDiscover: () => void;
  onImport: (org: DiscoveredSfOrg, customName?: string) => void;
}

export function OrgConnectionsPanel({
  orgConnections,
  selectedOrgId,
  discoveredOrgs,
  discovering,
  error,
  onSelectOrg,
  onDiscover,
  onImport,
}: OrgConnectionsPanelProps) {
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Org Connections
        </h2>
        <button
          type="button"
          onClick={onDiscover}
          disabled={discovering}
          className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {discovering ? "Scanning…" : "Discover sf Orgs"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      {orgConnections.length === 0 ? (
        <p className="text-xs text-slate-400">
          No Org Connections imported yet. Click{" "}
          <span className="text-slate-200">Discover sf Orgs</span> to import a
          local Salesforce CLI org.
        </p>
      ) : (
        <ul className="space-y-1.5">
          {orgConnections.map((conn) => {
            const isSelected = conn.id === selectedOrgId;
            return (
              <li key={conn.id}>
                <button
                  type="button"
                  onClick={() => onSelectOrg(conn.id)}
                  className={`w-full rounded-lg border px-3 py-2 text-left transition ${
                    isSelected
                      ? "border-sky-500/60 bg-sky-500/10"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-100">
                      {conn.name}
                    </span>
                    <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      v{conn.apiVersion}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {conn.username}
                  </p>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {discoveredOrgs.length > 0 && (
        <div className="space-y-2 border-t border-slate-800 pt-3">
          <p className="text-[11px] font-medium text-slate-400">
            Local Salesforce CLI Orgs
          </p>
          <ul className="space-y-2">
            {discoveredOrgs.map((org) => {
              const key = `${org.orgId}-${org.username}`;
              const alreadyImported = orgConnections.some(
                (c) => c.orgId === org.orgId && c.username === org.username,
              );
              const defaultName = org.alias ?? org.username;
              const draftName = nameDrafts[key] ?? defaultName;
              const isConnected =
                !org.connectedStatus ||
                org.connectedStatus.toLowerCase() === "connected";

              return (
                <li
                  key={key}
                  className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-xs font-medium text-slate-100">
                        {defaultName}
                      </p>
                      {org.connectedStatus && (
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                            isConnected
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {org.connectedStatus}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-[11px] text-slate-400">
                      {org.username}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                      {org.orgId} · v{org.apiVersion}
                      {org.isSandbox ? " · Sandbox" : ""}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      aria-label={`Connection name for ${defaultName}`}
                      type="text"
                      value={draftName}
                      onChange={(e) =>
                        setNameDrafts((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }))
                      }
                      placeholder="Connection name"
                      className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => onImport(org, draftName)}
                      className="shrink-0 rounded border border-sky-500/50 bg-sky-500/15 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25"
                    >
                      {alreadyImported ? "Re-import" : "Import"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
