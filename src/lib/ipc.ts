import { invoke } from "@tauri-apps/api/core";

export interface EngineHealth {
  duckdbVersion: string;
}

export async function getEngineHealth(): Promise<EngineHealth> {
  return invoke<EngineHealth>("get_engine_health");
}
