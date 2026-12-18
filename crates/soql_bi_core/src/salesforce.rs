use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Deserialize;
use serde_json::Value;

use crate::sf_cli::SfAuthSession;
use crate::{CoreError, QueryProgress};

const QUERY_ENCODE_SET: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DescribeField {
    pub name: String,
    pub label: Option<String>,
    #[serde(rename = "type")]
    pub field_type: String,
    pub precision: Option<u8>,
    pub scale: Option<u8>,
    pub relationship_name: Option<String>,
    #[serde(default)]
    pub reference_to: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SObjectDescribe {
    pub name: Option<String>,
    pub fields: Vec<DescribeField>,
}

#[derive(Debug, Deserialize)]
struct DescribeGlobalResponse {
    #[serde(default)]
    sobjects: Vec<RawGlobalSObject>,
}

#[derive(Debug, Deserialize)]
struct RawGlobalSObject {
    name: String,
    label: String,
    #[serde(default)]
    queryable: bool,
    #[serde(default)]
    custom: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueryPageResponse {
    total_size: Option<usize>,
    done: bool,
    next_records_url: Option<String>,
    #[serde(default)]
    records: Vec<Value>,
}

pub struct SalesforceClient {
    agent: ureq::Agent,
    auth: SfAuthSession,
}

impl SalesforceClient {
    pub fn new(auth: SfAuthSession) -> Self {
        let config = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build();
        Self {
            agent: ureq::Agent::new_with_config(config),
            auth,
        }
    }

    pub fn execute_soql<F>(
        &self,
        dataset_name: &str,
        soql: &str,
        max_rows: usize,
        cancel: &Arc<AtomicBool>,
        mut on_progress: F,
    ) -> Result<Vec<Value>, CoreError>
    where
        F: FnMut(QueryProgress),
    {
        let encoded_q = utf8_percent_encode(soql, QUERY_ENCODE_SET).to_string();
        let mut next_path = format!(
            "/services/data/v{}/query?q={encoded_q}",
            self.auth.api_version
        );
        let mut all_records: Vec<Value> = Vec::new();
        let mut page_num: usize = 0;

        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(CoreError::Cancelled);
            }

            page_num += 1;
            let page: QueryPageResponse = self.get_json(&next_path)?;

            if cancel.load(Ordering::SeqCst) {
                return Err(CoreError::Cancelled);
            }

            all_records.extend(page.records);

            if all_records.len() > max_rows || (all_records.len() == max_rows && !page.done) {
                return Err(CoreError::RowLimitExceeded {
                    limit: max_rows,
                    fetched: all_records.len(),
                });
            }

            let is_done = page.done || page.next_records_url.is_none();
            on_progress(QueryProgress {
                dataset_name: dataset_name.to_string(),
                rows_fetched: all_records.len(),
                total_size: page.total_size,
                page: page_num,
                done: is_done,
            });

            if cancel.load(Ordering::SeqCst) {
                return Err(CoreError::Cancelled);
            }

            if is_done {
                break;
            }

            next_path = page.next_records_url.unwrap();
        }

        Ok(all_records)
    }

    pub fn list_queryable_sobjects(&self) -> Result<Vec<crate::SObjectSummary>, CoreError> {
        let path = format!("/services/data/v{}/sobjects", self.auth.api_version);
        let response: DescribeGlobalResponse = self.get_json(&path)?;
        let mut sobjects: Vec<crate::SObjectSummary> = response
            .sobjects
            .into_iter()
            .filter(|s| s.queryable)
            .map(|s| crate::SObjectSummary {
                name: s.name,
                label: s.label,
                custom: s.custom,
            })
            .collect();
        sobjects.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(sobjects)
    }

    pub fn describe_sobject_schema(
        &self,
        sobject: &str,
    ) -> Result<crate::SObjectSchema, CoreError> {
        let path = format!(
            "/services/data/v{}/sobjects/{sobject}/describe",
            self.auth.api_version
        );
        let describe: SObjectDescribe = self.get_json(&path)?;
        let fields = describe
            .fields
            .into_iter()
            .map(|f| crate::SObjectFieldSummary {
                label: f.label.unwrap_or_else(|| f.name.clone()),
                name: f.name,
                field_type: f.field_type,
                relationship_name: f.relationship_name,
                reference_to: f.reference_to,
            })
            .collect();
        Ok(crate::SObjectSchema {
            name: describe.name.unwrap_or_else(|| sobject.to_string()),
            fields,
        })
    }

    pub fn resolve_column_describes(
        &self,
        primary_sobject: &str,
        columns: &[String],
        cancel: &Arc<AtomicBool>,
    ) -> Result<HashMap<String, DescribeField>, CoreError> {
        let mut cache: HashMap<String, Option<SObjectDescribe>> = HashMap::new();
        let mut resolved = HashMap::new();

        for col in columns {
            if cancel.load(Ordering::SeqCst) {
                return Err(CoreError::Cancelled);
            }
            let parts: Vec<&str> = col.split('.').collect();
            if let Some(field) = self.resolve_path(primary_sobject, &parts, &mut cache, cancel)? {
                resolved.insert(col.clone(), field);
            }
        }

        Ok(resolved)
    }

    fn resolve_path(
        &self,
        sobject: &str,
        path: &[&str],
        cache: &mut HashMap<String, Option<SObjectDescribe>>,
        cancel: &Arc<AtomicBool>,
    ) -> Result<Option<DescribeField>, CoreError> {
        if path.is_empty() {
            return Ok(None);
        }

        let Some(describe) = self.get_describe_cached(sobject, cache, cancel)? else {
            return Ok(None);
        };

        if path.len() == 1 {
            let target = path[0];
            return Ok(describe
                .fields
                .iter()
                .find(|f| f.name.eq_ignore_ascii_case(target))
                .cloned());
        }

        let rel_name = path[0];
        let Some(next_sobject) = describe
            .fields
            .iter()
            .find(|f| {
                f.relationship_name
                    .as_deref()
                    .is_some_and(|r| r.eq_ignore_ascii_case(rel_name))
            })
            .and_then(|f| f.reference_to.first())
            .cloned()
        else {
            return Ok(None);
        };

        self.resolve_path(&next_sobject, &path[1..], cache, cancel)
    }

    fn get_describe_cached(
        &self,
        sobject: &str,
        cache: &mut HashMap<String, Option<SObjectDescribe>>,
        cancel: &Arc<AtomicBool>,
    ) -> Result<Option<SObjectDescribe>, CoreError> {
        let key = sobject.to_ascii_lowercase();
        if let Some(existing) = cache.get(&key) {
            return Ok(existing.clone());
        }
        if cancel.load(Ordering::SeqCst) {
            return Err(CoreError::Cancelled);
        }
        let path = format!(
            "/services/data/v{}/sobjects/{sobject}/describe",
            self.auth.api_version
        );
        let fetched = self.get_json::<SObjectDescribe>(&path).ok();
        if cancel.load(Ordering::SeqCst) {
            return Err(CoreError::Cancelled);
        }
        cache.insert(key, fetched.clone());
        Ok(fetched)
    }

    fn get_json<T: for<'de> Deserialize<'de>>(&self, path: &str) -> Result<T, CoreError> {
        let url = if path.starts_with("http://") || path.starts_with("https://") {
            path.to_string()
        } else {
            format!("{}{path}", self.auth.instance_url)
        };

        let mut response = self
            .agent
            .get(&url)
            .header(
                "Authorization",
                &format!("Bearer {}", self.auth.access_token),
            )
            .header("Accept", "application/json")
            .call()
            .map_err(|err| CoreError::SalesforceApi {
                status: 0,
                message: format!("HTTP request failed: {err}"),
            })?;

        let status = response.status().as_u16();
        let body =
            response
                .body_mut()
                .read_to_string()
                .map_err(|err| CoreError::SalesforceApi {
                    status,
                    message: format!("failed reading response body: {err}"),
                })?;

        if !(200..300).contains(&status) {
            let message = extract_salesforce_error(&body);
            return Err(CoreError::SalesforceApi { status, message });
        }

        serde_json::from_str::<T>(&body).map_err(|err| CoreError::SalesforceApi {
            status,
            message: format!("failed parsing Salesforce JSON response: {err}"),
        })
    }
}

fn extract_salesforce_error(body: &str) -> String {
    if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = items
            .first()
            .and_then(|item| item.get("message"))
            .and_then(Value::as_str)
        {
            return msg.to_string();
        }
    }
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = obj
            .get("message")
            .or_else(|| obj.get("error_description"))
            .and_then(Value::as_str)
        {
            return msg.to_string();
        }
    }
    body.trim().to_string()
}
