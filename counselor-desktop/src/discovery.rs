// Only query loopback model catalogs. No generation request, case data or API keys.
use serde_json::{json, Value};
use std::time::Duration;
async fn catalog(client: &reqwest::Client, port: u16, path: &str) -> Vec<String> {
    let Ok(mut response) = client
        .get(format!("http://127.0.0.1:{port}{path}"))
        .timeout(Duration::from_millis(1600))
        .send()
        .await
    else {
        return vec![];
    };
    if !response.status().is_success() {
        return vec![];
    }
    let mut bytes = vec![];
    while let Ok(Some(chunk)) = response.chunk().await {
        if bytes.len() + chunk.len() > 1024 * 1024 {
            return vec![];
        }
        bytes.extend_from_slice(&chunk);
    }
    let Ok(data) = serde_json::from_slice::<Value>(&bytes) else {
        return vec![];
    };
    let Some(items) = data["data"]
        .as_array()
        .or_else(|| data["models"].as_array())
    else {
        return vec![];
    };
    let mut names = vec![];
    for item in items.iter().take(150) {
        if let Some(id) = item["id"]
            .as_str()
            .or_else(|| item["model"].as_str())
            .or_else(|| item["name"].as_str())
        {
            let id = id.trim();
            let lower = id.to_ascii_lowercase();
            if !id.is_empty()
                && id.len() <= 200
                && !id.chars().any(char::is_control)
                && !lower.contains("embed")
                && !lower.contains("rerank")
                && !names.iter().any(|n| n == id)
            {
                names.push(id.to_owned());
            }
        }
    }
    names
}
#[tauri::command]
pub async fn discover_models(extra: Option<u16>) -> Result<Vec<Value>, String> {
    let http = super::provider::client()?;
    let mut ports = vec![11434, 1234, 8080, 8000, 1337, 5001];
    if let Some(p) = extra.filter(|p| *p > 0) {
        if !ports.contains(&p) {
            ports.push(p)
        }
    }
    let tags_client = http.clone();
    let tags =
        tauri::async_runtime::spawn(async move { catalog(&tags_client, 11434, "/api/tags").await });
    let mut tasks = vec![];
    for port in ports {
        let client = http.clone();
        tasks.push(tauri::async_runtime::spawn(async move {
            let ollama = if port == 11434 {
                let c = client.clone();
                Some(tauri::async_runtime::spawn(async move {
                    catalog(&c, port, "/api/ps").await
                }))
            } else {
                None
            };
            let mut names = catalog(&client, port, "/v1/models").await;
            let mut loaded = vec![];
            if let Some(task) = ollama {
                loaded = task.await.unwrap_or_default();

                for n in &loaded {
                    if !names.contains(n) {
                        names.push(n.clone())
                    }
                }
            }
            names
                .into_iter()
                .map(|name| json!({"model":name,"port":port,"loaded":loaded.contains(&name)}))
                .collect::<Vec<_>>()
        }));
    }
    let mut all = vec![];
    for task in tasks {
        if let Ok(models) = task.await {
            all.extend(models)
        }
    }
    for name in tags.await.unwrap_or_default() {
        if !all.iter().any(|m| m["port"] == 11434 && m["model"] == name) {
            all.push(json!({"model":name,"port":11434,"loaded":false}));
        }
    }
    all.sort_by_key(|m| m["loaded"] != true);
    Ok(all)
}
