use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};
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
pub fn credential_status() -> Result<bool, String> {
    Ok(credentials::read()?.is_some())
}
#[tauri::command]
pub fn credential_set(key: String) -> Result<(), String> {
    credentials::set(&key)
}
#[tauri::command]
pub fn credential_delete() -> Result<(), String> {
    credentials::delete()
}

fn prepare(endpoint: &str, mut body: Value) -> Result<Value, String> {
    if endpoint != "responses" && endpoint != "responses/compact" {
        return Err("Unsupported OpenAI endpoint.".into());
    }
    let object = body
        .as_object_mut()
        .ok_or("Request body must be an object.")?;
    if endpoint == "responses" {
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
) -> Result<(), String> {
    let response = reqwest::Client::new()
        .post(format!("https://api.openai.com/v1/{endpoint}"))
        .bearer_auth(key)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Unable to connect to OpenAI. Check your connection.".to_owned())?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "OpenAI request failed (HTTP {}). Check your key, model access, limits, and settings.",
            status.as_u16()
        ));
    }
    if endpoint == "responses/compact" {
        let data: Value = response
            .json()
            .await
            .map_err(|_| "Invalid compaction response from OpenAI.".to_owned())?;
        emit(app, id, "event", data);
        return Ok(());
    }
    let mut stream = response.bytes_stream();
    let mut parser = SseParser::default();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "OpenAI response stream was interrupted.".to_owned())?;
        for data in parser.push(&chunk)? {
            if data == "[DONE]" {
                return Ok(());
            }
            let event: Value = serde_json::from_str(&data)
                .map_err(|_| "Invalid OpenAI stream event.".to_owned())?;
            emit(app, id, "event", event);
        }
    }
    Err("OpenAI response stream ended unexpectedly.".into())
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
    fn request_policy() {
        let body = prepare(
            "responses",
            json!({"store":true,"stream":false,"tools":[{"type":"web_search"}]}),
        )
        .unwrap();
        assert_eq!(body["store"], false);
        assert_eq!(body["stream"], true);
        assert_eq!(body["tools"][0]["type"], "web_search");
        let compact = prepare(
            "responses/compact",
            json!({"store":true,"stream":true,"input":[]}),
        )
        .unwrap();
        assert!(compact.get("store").is_none());
        assert!(compact.get("stream").is_none());
        assert!(prepare("../other", json!({})).is_err());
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
