use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{Emitter, Manager};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, Option<oneshot::Sender<()>>>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TransportEvent {
    request_id: String,
    #[serde(rename = "type")]
    kind: &'static str,
    data: Value,
}

fn emit(app: &tauri::AppHandle, id: &str, kind: &'static str, data: Value) {
    let _ = app.emit(
        "openai-event",
        TransportEvent {
            request_id: id.to_owned(),
            kind,
            data,
        },
    );
}

#[cfg(windows)]
mod credentials {
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_NOT_FOUND},
        Security::Credentials::*,
    };
    const TARGET: &str = "TutorPoint/OpenAI";
    fn target() -> Vec<u16> {
        TARGET.encode_utf16().chain(Some(0)).collect()
    }
    pub fn read() -> Result<Option<String>, String> {
        unsafe {
            let mut ptr = std::ptr::null_mut();
            if CredReadW(target().as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                return if GetLastError() == ERROR_NOT_FOUND {
                    Ok(None)
                } else {
                    Err("Unable to read Windows Credential Manager.".into())
                };
            }
            let credential = &*ptr;
            if credential.CredentialBlob.is_null() || credential.CredentialBlobSize == 0 {
                CredFree(ptr.cast());
                return Err("Stored credential is invalid.".into());
            }
            let bytes = std::slice::from_raw_parts(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            );
            let result = String::from_utf8(bytes.to_vec())
                .map(Some)
                .map_err(|_| "Stored credential is invalid.".to_owned());
            CredFree(ptr.cast());
            result
        }
    }
    pub fn set(key: &str) -> Result<(), String> {
        if key.trim().is_empty() || key.len() > 2560 || key.bytes().any(|c| c <= 32 || c >= 127) {
            return Err("Enter a valid OpenAI API key.".into());
        }
        unsafe {
            let mut target = target();
            let mut credential: CREDENTIALW = std::mem::zeroed();
            credential.Type = CRED_TYPE_GENERIC;
            credential.TargetName = target.as_mut_ptr();
            credential.CredentialBlob = key.as_ptr() as *mut u8;
            credential.CredentialBlobSize = key.len() as u32;
            credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
            if CredWriteW(&credential, 0) == 0 {
                Err("Unable to save to Windows Credential Manager.".into())
            } else {
                Ok(())
            }
        }
    }
    pub fn delete() -> Result<(), String> {
        unsafe {
            if CredDeleteW(target().as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                || GetLastError() == ERROR_NOT_FOUND
            {
                Ok(())
            } else {
                Err("Unable to remove Windows credential.".into())
            }
        }
    }
}
#[cfg(not(windows))]
mod credentials {
    pub fn read() -> Result<Option<String>, String> {
        Err("Windows Credential Manager is unavailable on this platform.".into())
    }
    pub fn set(_: &str) -> Result<(), String> {
        Err("Windows Credential Manager is unavailable on this platform.".into())
    }
    pub fn delete() -> Result<(), String> {
        Err("Windows Credential Manager is unavailable on this platform.".into())
    }
}

#[tauri::command]
pub fn ai_key_status() -> Result<bool, String> {
    Ok(credentials::read()?.is_some())
}
#[tauri::command]
pub fn ai_set_key(key: String) -> Result<(), String> {
    credentials::set(&key)
}
#[tauri::command]
pub fn ai_remove_key() -> Result<(), String> {
    credentials::delete()
}

fn citation_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid citation URL.")?;
    let authority = url
        .split_once("://")
        .map(|(_, rest)| rest.split(['/', '\\', '?', '#']).next().unwrap_or(""));
    if url.chars().any(char::is_control)
        || authority.map_or(true, |value| value.contains('@'))
        || !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Invalid citation URL.".into());
    }
    Ok(parsed)
}

#[tauri::command]
pub fn open_citation(url: String) -> Result<(), String> {
    let url = citation_url(&url)?;
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let wide: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                wide.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (result as isize) <= 32 {
            return Err("Unable to open citation.".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("Opening citations is only supported on Windows.".into())
    }
}

#[derive(Debug, Serialize)]
struct SafeError {
    code: &'static str,
    message: &'static str,
}
impl SafeError {
    fn new(code: &'static str, message: &'static str) -> Self {
        Self { code, message }
    }
}

fn classify_error(status: Option<u16>, error: &Value) -> SafeError {
    let code = error.get("code").and_then(Value::as_str).unwrap_or("");
    let kind = error.get("type").and_then(Value::as_str).unwrap_or("");
    let param = error.get("param").and_then(Value::as_str).unwrap_or("");
    match (code, kind, param, status) {
        ("insufficient_quota", _, _, _) | (_, "insufficient_quota", _, _) => SafeError::new(
            "quota",
            "OpenAI quota is exhausted. Check billing and usage.",
        ),
        ("model_not_found" | "model_not_available", _, _, _) => SafeError::new(
            "model_unavailable",
            "The selected model is unavailable or inaccessible.",
        ),
        ("context_length_exceeded", _, _, _) => SafeError::new(
            "context_length_exceeded",
            "The conversation exceeds the model context limit.",
        ),
        (
            "image_too_large"
            | "image_too_small"
            | "image_size_exceeded"
            | "too_many_images"
            | "image_count_exceeded",
            _,
            _,
            _,
        ) => SafeError::new(
            "image_limit",
            "The image size or count exceeds the allowed limit.",
        ),
        (_, _, "reasoning.effort", _) => SafeError::new(
            "unsupported_reasoning_effort",
            "This model does not support the selected thinking level. Choose another level in Settings.",
        ),
        ("web_search_failed" | "web_search_error", _, _, _) => SafeError::new(
            "web_search_failed",
            "OpenAI web search failed.",
        ),
        (_, _, _, Some(401 | 403)) => SafeError::new(
            "auth",
            "OpenAI authentication or access failed. Check your API key and permissions.",
        ),
        (_, _, _, Some(429)) | ("rate_limit_exceeded", _, _, _) => {
            SafeError::new("rate_limit", "OpenAI rate limit reached. Try again later.")
        }
        (_, _, _, Some(413)) => SafeError::new(
            "image_limit",
            "The request is too large. Try a shorter prompt or fewer or smaller images.",
        ),
        _ => SafeError::new(
            "provider_error",
            "OpenAI could not complete the request. Check your settings and try again.",
        ),
    }
}

fn prepare(endpoint: &str, mut body: Value) -> Result<Value, String> {
    if endpoint != "responses" && endpoint != "responses/compact" {
        return Err("Unsupported OpenAI endpoint.".into());
    }
    let object = body
        .as_object_mut()
        .ok_or("Request body must be an object.")?;
    if !matches!(
        object.get("model").and_then(Value::as_str),
        Some("gpt-6-luna" | "gpt-6.1-terra" | "gpt-6.2-sol")
    ) {
        return Err("Choose a supported OpenAI model in Settings.".into());
    }
    if let Some(tools) = object.get("tools") {
        let search_only = tools.as_array().is_some_and(|items| {
            items
                .iter()
                .all(|item| item.get("type").and_then(Value::as_str) == Some("web_search"))
        });
        if !search_only {
            return Err("Unsupported AI tool.".into());
        }
    }
    if endpoint == "responses" {
        if !matches!(
            object
                .get("reasoning")
                .and_then(|value| value.get("effort"))
                .and_then(Value::as_str),
            Some("low" | "medium" | "high")
        ) {
            return Err("Choose a supported thinking level in Settings.".into());
        }
        object.insert("store".into(), json!(false));
        object.insert("stream".into(), json!(true));
    } else {
        object.remove("store");
        object.remove("stream");
    }
    Ok(body)
}

#[tauri::command]
pub fn openai_start(
    app: tauri::AppHandle,
    request_id: String,
    endpoint: String,
    body: Value,
    requests: tauri::State<'_, Requests>,
) -> Result<(), String> {
    let body = prepare(&endpoint, body)?;
    let key =
        credentials::read()?.ok_or("No OpenAI API key configured. Open Settings to add one.")?;
    let (tx, rx) = oneshot::channel();
    {
        let mut active = requests
            .0
            .lock()
            .map_err(|_| "Request registry unavailable.")?;
        if request_id.is_empty() || active.contains_key(&request_id) {
            return Err("Invalid or duplicate request ID.".into());
        }
        active.insert(request_id.clone(), Some(tx));
    }
    tauri::async_runtime::spawn(async move {
        let outcome = tokio::select! {
            biased;
            _ = rx => ("cancelled", Value::Null),
            result = send(&app, &request_id, &endpoint, body, key) => match result {
                Ok(()) => ("done", Value::Null),
                Err(error) => ("error", json!(error)),
            }
        };
        // Remove before emitting the terminal event so the ID can safely be reused afterwards.
        if let Ok(mut active) = app.state::<Requests>().0.lock() {
            active.remove(&request_id);
        }
        emit(&app, &request_id, outcome.0, outcome.1);
    });
    Ok(())
}

#[tauri::command]
pub fn openai_cancel(
    request_id: String,
    requests: tauri::State<'_, Requests>,
) -> Result<(), String> {
    let mut active = requests
        .0
        .lock()
        .map_err(|_| "Request registry unavailable.")?;
    if let Some(sender) = active.get_mut(&request_id).and_then(Option::take) {
        let _ = sender.send(());
    }
    Ok(())
}

async fn send(
    app: &tauri::AppHandle,
    id: &str,
    endpoint: &str,
    body: Value,
    key: String,
) -> Result<(), SafeError> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| SafeError::new("transport", "Unable to initialize the OpenAI connection."))?;
    let response = client
        .post(format!("https://api.openai.com/v1/{endpoint}"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(|_| {
            SafeError::new(
                "transport",
                "Unable to connect to OpenAI or the request timed out.",
            )
        })?;
    let status = response.status();
    if !status.is_success() {
        let data: Value = response.json().await.unwrap_or(Value::Null);
        return Err(classify_error(
            Some(status.as_u16()),
            data.get("error").unwrap_or(&Value::Null),
        ));
    }
    if endpoint == "responses/compact" {
        let data: Value = response.json().await.map_err(|_| {
            SafeError::new(
                "invalid_response",
                "Invalid compaction response from OpenAI.",
            )
        })?;
        if let Some(error) = data.get("error").filter(|v| !v.is_null()) {
            return Err(classify_error(None, error));
        }
        emit(app, id, "event", data);
        return Ok(());
    }
    let mut stream = response.bytes_stream();
    let mut parser = SseParser::default();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| {
            SafeError::new(
                "transport",
                "OpenAI response stream was interrupted or timed out.",
            )
        })?;
        for data in parser
            .push(&chunk)
            .map_err(|_| SafeError::new("invalid_response", "Invalid OpenAI stream encoding."))?
        {
            if data == "[DONE]" {
                return Ok(());
            }
            let event: Value = serde_json::from_str(&data)
                .map_err(|_| SafeError::new("invalid_response", "Invalid OpenAI stream event."))?;
            match event.get("type").and_then(Value::as_str) {
                Some("error") => return Err(classify_error(None, &event)),
                Some("response.failed") => {
                    return Err(classify_error(
                        None,
                        event.pointer("/response/error").unwrap_or(&Value::Null),
                    ))
                }
                Some("response.incomplete") => {
                    return Err(SafeError::new(
                        "response_incomplete",
                        "OpenAI could not complete the response.",
                    ))
                }
                Some("response.completed") => {
                    emit(app, id, "event", event);
                    return Ok(());
                }
                _ => emit(app, id, "event", event),
            }
        }
    }
    Err(SafeError::new(
        "transport",
        "OpenAI response stream ended unexpectedly.",
    ))
}

#[derive(Default)]
struct SseParser {
    buffer: Vec<u8>,
    data: Vec<String>,
}
impl SseParser {
    fn push(&mut self, bytes: &[u8]) -> Result<Vec<String>, String> {
        self.buffer.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=end).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = std::str::from_utf8(&line).map_err(|_| "Invalid OpenAI stream encoding.")?;
            if line.is_empty() {
                if !self.data.is_empty() {
                    events.push(self.data.join("\n"));
                    self.data.clear();
                }
            } else if let Some(data) = line.strip_prefix("data:") {
                self.data
                    .push(data.strip_prefix(' ').unwrap_or(data).to_owned());
            }
        }
        Ok(events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_errors_and_citation_urls() {
        assert_eq!(
            classify_error(
                Some(429),
                &json!({"code":"insufficient_quota", "message":"secret"})
            )
            .code,
            "quota"
        );
        assert_eq!(classify_error(Some(429), &json!({})).code, "rate_limit");
        assert_eq!(
            classify_error(Some(400), &json!({"param":"reasoning.effort"})).code,
            "unsupported_reasoning_effort"
        );
        assert_eq!(
            classify_error(Some(400), &json!({"code":"context_length_exceeded"})).code,
            "context_length_exceeded"
        );
        assert_eq!(
            classify_error(Some(404), &json!({"code":"model_not_found"})).code,
            "model_unavailable"
        );
        assert_eq!(
            classify_error(Some(400), &json!({"code":"too_many_images"})).code,
            "image_limit"
        );
        assert!(
            !serde_json::to_string(&classify_error(None, &json!({"message":"secret"})))
                .unwrap()
                .contains("secret")
        );
        assert!(citation_url("https://example.com/path?q=1").is_ok());
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:pass@example.com",
            "https://user@example.com",
            "https://@example.com",
        ] {
            assert!(citation_url(url).is_err(), "{url}");
        }
    }
    #[test]
    fn request_policy() {
        let body = prepare(
            "responses",
            json!({"model":"gpt-6-luna","reasoning":{"effort":"high"},"store":true,"stream":false,"tools":[{"type":"web_search"}]}),
        )
        .unwrap();
        assert_eq!(body["store"], false);
        assert_eq!(body["stream"], true);
        assert_eq!(body["tools"][0]["type"], "web_search");
        let compact = prepare(
            "responses/compact",
            json!({"model":"gpt-6.1-terra","store":true,"stream":true,"input":[]}),
        )
        .unwrap();
        assert!(compact.get("store").is_none());
        assert!(compact.get("stream").is_none());
        assert!(prepare("../other", json!({})).is_err());
        assert!(prepare(
            "responses",
            json!({"model":"gpt-6.2-sol","reasoning":{"effort":"max"}})
        )
        .is_err());
        assert!(prepare("responses", json!({"model":"gpt-6.2-sol","reasoning":{"effort":"low"},"tools":[{"type":"computer_use"}]})).is_err());
    }
    #[test]
    fn sse_fragmentation_and_citations() {
        let mut parser = SseParser::default();
        assert!(parser
            .push(b"data: {\"type\":\"response.output_text.annotation.added\",")
            .unwrap()
            .is_empty());
        let events = parser
            .push(b"\"annotation\":{\"url\":\"https://example.com\"}}\r\n\r\ndata: [DONE]\n\n")
            .unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(
            serde_json::from_str::<Value>(&events[0]).unwrap()["annotation"]["url"],
            "https://example.com"
        );
        assert_eq!(events[1], "[DONE]");
    }
}
