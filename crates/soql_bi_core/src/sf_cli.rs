use std::collections::HashSet;
use std::process::Command;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::CoreError;

pub const DEFAULT_API_VERSION: &str = "62.0";

pub trait CliRunner: Send + Sync {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError>;
}

pub struct SystemSfCliRunner;

impl CliRunner for SystemSfCliRunner {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        let program = if cfg!(target_os = "windows") {
            "sf.cmd"
        } else {
            "sf"
        };

        let output = Command::new(program).args(args).output().map_err(|err| {
            CoreError::SfCli(format!(
                "failed to execute `{program}` CLI (is Salesforce CLI installed and on PATH?): {err}"
            ))
        })?;

        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();

        if !output.status.success() && stdout.trim().is_empty() {
            return Err(CoreError::SfCli(format!(
                "`sf {}` exited with {}: {}",
                args.join(" "),
                output.status,
                stderr.trim()
            )));
        }

        Ok(stdout)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSfOrg {
    pub alias: Option<String>,
    pub username: String,
    pub org_id: String,
    pub instance_url: String,
    pub api_version: String,
    pub is_sandbox: bool,
    pub connected_status: Option<String>,
}

#[derive(Debug, Clone)]
pub struct SfAuthSession {
    pub access_token: String,
    pub instance_url: String,
    pub api_version: String,
}

#[derive(Debug, Deserialize)]
struct SfCliEnvelope<T> {
    status: i32,
    message: Option<String>,
    result: Option<T>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SfOrgListResult {
    #[serde(default)]
    other: Vec<RawSfOrg>,
    #[serde(default)]
    non_scratch_orgs: Vec<RawSfOrg>,
    #[serde(default)]
    sandboxes: Vec<RawSfOrg>,
    #[serde(default)]
    dev_hubs: Vec<RawSfOrg>,
    #[serde(default)]
    scratch_orgs: Vec<RawSfOrg>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSfOrg {
    alias: Option<String>,
    username: Option<String>,
    org_id: Option<String>,
    instance_url: Option<String>,
    instance_api_version: Option<String>,
    connected_status: Option<String>,
    #[serde(default)]
    is_sandbox: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SfOrgDisplayResult {
    access_token: Option<String>,
    instance_url: Option<String>,
    api_version: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SfAccessTokenResult {
    access_token: Option<String>,
}

pub fn discover_sf_orgs(cli: &dyn CliRunner) -> Result<Vec<DiscoveredSfOrg>, CoreError> {
    let raw = cli.run_sf(&["org", "list", "--json"])?;
    let envelope: SfCliEnvelope<SfOrgListResult> = parse_sf_json(&raw, "sf org list")?;

    if envelope.status != 0 {
        return Err(CoreError::SfCli(envelope.message.unwrap_or_else(|| {
            format!("sf org list returned status {}", envelope.status)
        })));
    }

    let result = envelope.result.unwrap_or(SfOrgListResult {
        other: vec![],
        non_scratch_orgs: vec![],
        sandboxes: vec![],
        dev_hubs: vec![],
        scratch_orgs: vec![],
    });

    let mut seen = HashSet::new();
    let mut orgs = Vec::new();

    let all_entries = result
        .other
        .into_iter()
        .chain(result.non_scratch_orgs)
        .chain(result.sandboxes)
        .chain(result.dev_hubs)
        .chain(result.scratch_orgs);

    for raw_org in all_entries {
        let (Some(org_id), Some(username), Some(instance_url)) =
            (raw_org.org_id, raw_org.username, raw_org.instance_url)
        else {
            continue;
        };

        let key = (org_id.clone(), username.clone());
        if !seen.insert(key) {
            continue;
        }

        let api_version = raw_org
            .instance_api_version
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_API_VERSION.to_string());

        orgs.push(DiscoveredSfOrg {
            alias: raw_org.alias.filter(|a| !a.trim().is_empty()),
            username,
            org_id,
            instance_url: instance_url.trim_end_matches('/').to_string(),
            api_version,
            is_sandbox: raw_org.is_sandbox,
            connected_status: raw_org.connected_status,
        });
    }

    Ok(orgs)
}

pub fn resolve_sf_auth(
    cli: &dyn CliRunner,
    target_org: &str,
    fallback_instance_url: &str,
    fallback_api_version: &str,
) -> Result<SfAuthSession, CoreError> {
    let display_raw = cli.run_sf(&["org", "display", "-o", target_org, "--json"])?;
    let display: SfCliEnvelope<SfOrgDisplayResult> = parse_sf_json(&display_raw, "sf org display")?;

    if display.status != 0 {
        return Err(CoreError::SfCli(display.message.unwrap_or_else(|| {
            format!(
                "sf org display failed for {target_org} (status {})",
                display.status
            )
        })));
    }

    let result = display.result.ok_or_else(|| {
        CoreError::SfCli(format!(
            "sf org display returned no result for {target_org}"
        ))
    })?;

    let instance_url = result
        .instance_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| fallback_instance_url.to_string())
        .trim_end_matches('/')
        .to_string();

    let api_version = result
        .api_version
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| fallback_api_version.to_string());

    let access_token = match result.access_token {
        Some(token) if !token.trim().is_empty() && !token.starts_with("[REDACTED]") => token,
        _ => {
            let token_raw = cli.run_sf(&[
                "org",
                "auth",
                "show-access-token",
                "-o",
                target_org,
                "--json",
            ])?;
            let token_env: SfCliEnvelope<SfAccessTokenResult> =
                parse_sf_json(&token_raw, "sf org auth show-access-token")?;

            if token_env.status != 0 {
                return Err(CoreError::SfCli(token_env.message.unwrap_or_else(|| {
                    format!(
                        "sf org auth show-access-token failed for {target_org} (status {})",
                        token_env.status
                    )
                })));
            }

            token_env
                .result
                .and_then(|r| r.access_token)
                .filter(|t| !t.trim().is_empty() && !t.starts_with("[REDACTED]"))
                .ok_or_else(|| {
                    CoreError::SfCli(format!(
                        "could not obtain an access token for {target_org}; try re-authenticating with `sf org login web`"
                    ))
                })?
        }
    };

    Ok(SfAuthSession {
        access_token,
        instance_url,
        api_version,
    })
}

fn parse_sf_json<T: for<'de> Deserialize<'de>>(raw: &str, cmd: &str) -> Result<T, CoreError> {
    // Some sf CLI builds emit warnings before the JSON payload; find the JSON object start.
    let trimmed = raw.trim();
    let json_slice = trimmed
        .find('{')
        .map(|idx| &trimmed[idx..])
        .unwrap_or(trimmed);

    serde_json::from_str::<T>(json_slice).map_err(|err| {
        let preview = serde_json::from_str::<Value>(json_slice)
            .ok()
            .and_then(|v| v.get("message").and_then(Value::as_str).map(str::to_string));
        match preview {
            Some(msg) => CoreError::SfCli(format!("{cmd}: {msg}")),
            None => CoreError::SfCli(format!("failed to parse `{cmd}` JSON output: {err}")),
        }
    })
}
