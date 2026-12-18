import { useEffect, useState } from "react";
import { getEngineHealth, type EngineHealth } from "./lib/ipc";

type HealthState =
  | { status: "loading" }
  | { status: "ready"; health: EngineHealth }
  | { status: "error"; message: string };

export function App() {
  const [healthState, setHealthState] = useState<HealthState>({
    status: "loading",
  });

  useEffect(() => {
    let active = true;

    getEngineHealth()
      .then((health) => {
        if (active) {
          setHealthState({ status: "ready", health });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          const message =
            error instanceof Error ? error.message : String(error);
          setHealthState({ status: "error", message });
        }
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <header className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/20 font-semibold text-sky-400">
            SB
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight">soql-bi</h1>
            <p className="text-xs text-slate-400">
              Local SOQL Data Model &amp; Reporting
            </p>
          </div>
        </div>

        <div className="text-xs">
          {healthState.status === "loading" && (
            <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-slate-300">
              Starting analytical engine…
            </span>
          )}
          {healthState.status === "ready" && (
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              DuckDB {healthState.health.duckdbVersion} · Ready
            </span>
          )}
          {healthState.status === "error" && (
            <span
              role="alert"
              className="inline-flex items-center gap-2 rounded-full border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-rose-300"
            >
              Engine error: {healthState.message}
            </span>
          )}
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col justify-center gap-6 px-6 py-12">
        <section className="space-y-2">
          <h2 className="text-2xl font-semibold tracking-tight">
            Untitled Workbook
          </h2>
          <p className="text-sm text-slate-400">
            Connect a Salesforce organization, load SOQL Queries into local
            Datasets, link them with Relationships, and explore interactive
            Reports.
          </p>
        </section>

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              title: "Org Connections",
              detail: "Import a local Salesforce CLI org to begin.",
            },
            {
              title: "Queries",
              detail: "Run read-only SOQL queries into local Datasets.",
            },
            {
              title: "Data Model",
              detail: "Link Datasets with directed Relationships.",
            },
            {
              title: "Reports",
              detail: "Arrange interactive Visuals on snap-to-grid Pages.",
            },
          ].map((card) => (
            <div
              key={card.title}
              className="rounded-xl border border-slate-800 bg-slate-900/60 p-4"
            >
              <h3 className="text-sm font-medium text-slate-100">
                {card.title}
              </h3>
              <p className="mt-1 text-xs text-slate-400">{card.detail}</p>
            </div>
          ))}
        </section>
      </main>
    </div>
  );
}
