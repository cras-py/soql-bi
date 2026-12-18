use duckdb::Connection;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("analytical engine error: {0}")]
    Engine(#[from] duckdb::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub app_version: String,
    pub duckdb_version: String,
    pub ready: bool,
}

pub struct WorkbookSession {
    conn: Connection,
}

impl WorkbookSession {
    pub fn open_in_memory() -> Result<Self, CoreError> {
        let conn = Connection::open_in_memory()?;
        Ok(Self { conn })
    }

    pub fn engine_health(&self) -> Result<EngineHealth, CoreError> {
        let duckdb_version: String = self
            .conn
            .query_row("SELECT version()", [], |row| row.get(0))?;

        Ok(EngineHealth {
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            duckdb_version,
            ready: true,
        })
    }
}
