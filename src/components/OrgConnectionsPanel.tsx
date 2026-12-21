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
  onRemap: (orgConnectionId: string, org: DiscoveredSfOrg) => void;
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
  onRemap,
}: OrgConnectionsPanelProps) {
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [remappingConnId, setRemappingConnId] = useState<string | null>(null);

  const remappingConn =
    orgConnections.find(
      (c) => c.id === remappingConnId && c.authStatus === "unauthenticated",
    ) ?? null;

  const startRemap = (connId: string) => {
    setRemappingConnId(connId);
    if (discoveredOrgs.length === 0) {
      onDiscover();
    }
  };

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
            const isUnauthenticated = conn.authStatus === "unauthenticated";
            const isRemapping = remappingConnId === conn.id;

            return (
              <li
                key={conn.id}
                className={`rounded-lg border transition ${
                  isSelected
                    ? "border-sky-500/60 bg-sky-500/10"
                    : isUnauthenticated
                      ? "border-amber-500/40 bg-amber-500/5 hover:border-amber-500/60"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectOrg(conn.id)}
                  className="w-full px-3 py-2 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-slate-100">
                      {conn.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      {isUnauthenticated && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          Unauthenticated
                        </span>
                      )}
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        v{conn.apiVersion}
                      </span>
                    </div>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {conn.username || (
                      <span className="italic text-amber-200/70">
                        Template Org Connection — map to a local sf org
                      </span>
                    )}
                  </p>
                </button>

                {isUnauthenticated && (
                  <div className="flex items-center justify-between gap-2 border-t border-amber-500/20 px-3 py-1.5 text-[10px]">
                    <span className="text-amber-200/80">
                      {conn.orgId
                        ? "Cached Datasets · remap to refresh"
                        : "No data loaded · remap to refresh"}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        isRemapping
                          ? setRemappingConnId(null)
                          : startRemap(conn.id)
                      }
                      className="shrink-0 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 font-medium text-amber-200 hover:bg-amber-500/25"
                    >
                      {isRemapping ? "Cancel" : "Remap…"}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {remappingConn && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-200">
          <div className="flex items-center justify-between gap-2">
            <span>
              Select a connected local sf CLI org below to remap{" "}
              <span className="font-semibold">{remappingConn.name}</span>.
            </span>
            <button
              type="button"
              onClick={() => setRemappingConnId(null)}
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-amber-100 hover:bg-amber-500/20"
            >
              Cancel
            </button>
          </div>
          {discoveredOrgs.length === 0 && !discovering && (
            <p className="mt-1 text-[10px] text-amber-200/80">
              No local sf CLI orgs found yet. Authenticate with{" "}
              <code className="font-mono">sf org login web</code> then click
              Discover sf Orgs.
            </p>
          )}
        </div>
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

                  {remappingConn ? (
                    <button
                      type="button"
                      disabled={!isConnected}
                      title={
                        isConnected
                          ? `Remap ${remappingConn.name} to ${org.username}`
                          : "Authenticate this org with `sf org login web` first"
                      }
                      onClick={() => {
                        onRemap(remappingConn.id, org);
                        setRemappingConnId(null);
                      }}
                      className="w-full rounded border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isConnected
                        ? `Use for ${remappingConn.name}`
                        : "Reconnect in sf CLI first"}
                    </button>
                  ) : (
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
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
