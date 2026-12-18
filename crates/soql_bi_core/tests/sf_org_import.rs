use soql_bi_core::{discover_sf_orgs, CliRunner, CoreError, WorkbookSession};

struct MockSfCli {
    org_list_json: String,
}

impl CliRunner for MockSfCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        match args {
            ["org", "list", "--json"] => Ok(self.org_list_json.clone()),
            other => Err(CoreError::SfCli(format!("unexpected sf args: {other:?}"))),
        }
    }
}

#[test]
fn discovers_and_deduplicates_sf_cli_orgs_and_imports_without_secrets() {
    let cli = MockSfCli {
        org_list_json: r#"{
          "status": 0,
          "result": {
            "other": [
              {
                "alias": "my-dev",
                "username": "analyst@example.com",
                "orgId": "00D000000000001AAA",
                "instanceUrl": "https://acme-dev.my.salesforce.com",
                "instanceApiVersion": "68.0",
                "connectedStatus": "Connected",
                "isSandbox": false,
                "accessToken": "SUPER_SECRET_TOKEN_DO_NOT_STORE"
              }
            ],
            "nonScratchOrgs": [
              {
                "alias": "my-dev",
                "username": "analyst@example.com",
                "orgId": "00D000000000001AAA",
                "instanceUrl": "https://acme-dev.my.salesforce.com",
                "instanceApiVersion": "68.0",
                "connectedStatus": "Connected",
                "isSandbox": false
              }
            ],
            "sandboxes": [
              {
                "username": "analyst@example.com.uat",
                "orgId": "00D000000000002BBB",
                "instanceUrl": "https://acme--uat.sandbox.my.salesforce.com",
                "connectedStatus": "Connected",
                "isSandbox": true
              }
            ],
            "devHubs": [],
            "scratchOrgs": []
          }
        }"#
        .to_string(),
    };

    let orgs = discover_sf_orgs(&cli).expect("discover succeeds");

    assert_eq!(
        orgs.len(),
        2,
        "duplicate org across buckets must be deduped"
    );
    assert_eq!(orgs[0].alias.as_deref(), Some("my-dev"));
    assert_eq!(orgs[0].api_version, "68.0");
    assert!(!orgs[0].is_sandbox);

    assert_eq!(orgs[1].org_id, "00D000000000002BBB");
    assert!(orgs[1].is_sandbox);
    assert_eq!(
        orgs[1].api_version, "62.0",
        "fallback API version when absent"
    );

    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let imported = session.import_org_connection(Some("Production".to_string()), orgs[0].clone());
    assert_eq!(imported.name, "Production");
    assert_eq!(imported.org_id, "00D000000000001AAA");
    assert_eq!(session.list_org_connections().len(), 1);

    let serialized = serde_json::to_string(&imported).expect("serializes");
    assert!(!serialized.contains("SUPER_SECRET_TOKEN"));
}
