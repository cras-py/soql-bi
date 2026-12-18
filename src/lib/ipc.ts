import { invoke } from "@tauri-apps/api/core";

export interface EngineHealth {
  appVersion: string;
  duckdbVersion: string;
  ready: boolean;
}

export async function getEngineHealth(): Promise<EngineHealth> {
  return invoke<EngineHealth>("get_engine_health");
}
