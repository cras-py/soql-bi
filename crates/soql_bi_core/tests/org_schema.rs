use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use serde_json::json;
use soql_bi_core::{CliRunner, CoreError, DiscoveredSfOrg, WorkbookSession};

struct MockSchemaServer {
    base_url: String,
    requested_paths: Arc<Mutex<Vec<String>>>,
    shutdown: Arc<AtomicBool>,
}

impl MockSchemaServer {
    fn start(routes: HashMap<String, (u16, String)>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        listener.set_nonblocking(true).expect("nonblocking");

        let requested_paths = Arc::new(Mutex::new(Vec::new()));
        let paths_clone = Arc::clone(&requested_paths);
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_clone = Arc::clone(&shutdown);

        thread::spawn(move || {
            while !shutdown_clone.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).ok();
                        let mut reader = BufReader::new(&stream);
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_err() {
                            continue;
                        }
                        let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                        loop {
                            let mut h = String::new();
                            if reader.read_line(&mut h).is_err() || h.trim().is_empty() {
                                break;
                            }
                        }
                        paths_clone.lock().unwrap().push(path.clone());
                        let (status, body) = routes
                            .get(&path)
                            .cloned()
                            .unwrap_or((404, r#"[{"message":"not found"}]"#.to_string()));
                        let status_text = if status == 200 { "OK" } else { "Not Found" };
                        let resp = format!(
                            "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        Self {
            base_url: format!("http://{addr}"),
            requested_paths,
            shutdown,
        }
    }

    fn paths(&self) -> Vec<String> {
        self.requested_paths.lock().unwrap().clone()
    }
}

impl Drop for MockSchemaServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }
}

struct MockCli {
    instance_url: String,
}

impl CliRunner for MockCli {
    fn run_sf(&self, args: &[&str]) -> Result<String, CoreError> {
        match args {
            ["org", "display", "-o", _, "--json"] => Ok(json!({
                "status": 0,
                "result": {
                    "accessToken": "tok-123",
                    "instanceUrl": self.instance_url,
                    "apiVersion": "64.0"
                }
            })
            .to_string()),
            other => Err(CoreError::SfCli(format!("unexpected: {other:?}"))),
        }
    }
}

#[test]
fn lists_queryable_sobjects_and_describes_fields_with_per_connection_caching() {
    let mut routes = HashMap::new();
    routes.insert(
        "/services/data/v64.0/sobjects".to_string(),
        (
            200,
            json!({
                "sobjects": [
                    { "name": "Opportunity", "label": "Opportunity", "queryable": true, "custom": false },
                    { "name": "Account", "label": "Account", "queryable": true, "custom": false },
                    { "name": "NonQueryableFeed", "label": "Internal Feed", "queryable": false, "custom": false },
                    { "name": "Custom_Metric__c", "label": "Custom Metric", "queryable": true, "custom": true }
                ]
            })
            .to_string(),
        ),
    );
    routes.insert(
        "/services/data/v64.0/sobjects/Opportunity/describe".to_string(),
        (
            200,
            json!({
                "name": "Opportunity",
                "fields": [
                    { "name": "Id", "label": "Opportunity ID", "type": "id" },
                    { "name": "Amount", "label": "Amount", "type": "currency", "precision": 18, "scale": 2 },
                    { "name": "AccountId", "label": "Account ID", "type": "reference", "relationshipName": "Account", "referenceTo": ["Account"] }
                ]
            })
            .to_string(),
        ),
    );

    let server = MockSchemaServer::start(routes);
    let cli = MockCli {
        instance_url: server.base_url.clone(),
    };
    let mut session = WorkbookSession::open_in_memory().expect("session opens");
    let conn = session.import_org_connection(
        Some("Dev".to_string()),
        DiscoveredSfOrg {
            alias: Some("my-dev".to_string()),
            username: "analyst@example.com".to_string(),
            org_id: "00D1".to_string(),
            instance_url: server.base_url.clone(),
            api_version: "64.0".to_string(),
            is_sandbox: false,
            connected_status: Some("Connected".to_string()),
        },
    );

    let sobjects = session
        .list_queryable_sobjects(&cli, &conn.id)
        .expect("sobjects fetch");
    let names: Vec<&str> = sobjects.iter().map(|s| s.name.as_str()).collect();
    assert_eq!(names, vec!["Account", "Custom_Metric__c", "Opportunity"]);
    assert!(
        sobjects
            .iter()
            .find(|s| s.name == "Custom_Metric__c")
            .unwrap()
            .custom
    );

    // Second call must hit cache (only 1 HTTP request to /sobjects)
    let _ = session
        .list_queryable_sobjects(&cli, &conn.id)
        .expect("cached sobjects");
    assert_eq!(
        server
            .paths()
            .iter()
            .filter(|p| p.ends_with("/sobjects"))
            .count(),
        1
    );

    let schema = session
        .describe_sobject(&cli, &conn.id, "Opportunity")
        .expect("describe opportunity");
    assert_eq!(schema.name, "Opportunity");
    assert_eq!(schema.fields.len(), 3);
    let acct_ref = schema
        .fields
        .iter()
        .find(|f| f.name == "AccountId")
        .unwrap();
    assert_eq!(acct_ref.relationship_name.as_deref(), Some("Account"));
    assert_eq!(acct_ref.reference_to, vec!["Account"]);
    assert_eq!(acct_ref.label, "Account ID");

    // Case-insensitive cache hit
    let _ = session
        .describe_sobject(&cli, &conn.id, "opportunity")
        .expect("cached describe");
    assert_eq!(
        server
            .paths()
            .iter()
            .filter(|p| p.ends_with("/Opportunity/describe"))
            .count(),
        1
    );
}
