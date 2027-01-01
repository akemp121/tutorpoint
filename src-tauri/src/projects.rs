use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

fn project_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("projects.json"))
        .map_err(|e| e.to_string())
}

static STORE_LOCK: Mutex<()> = Mutex::new(());
static INITIALIZED_ROOTS: OnceLock<Mutex<HashMap<PathBuf, fs::File>>> = OnceLock::new();

fn initialize(root: &Path) -> Result<(), String> {
    let mut roots = INITIALIZED_ROOTS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .map_err(|e| e.to_string())?;
    if roots.contains_key(root) {
        return Ok(());
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("captures.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|e| format!("Capture storage is in use: {e}"))?;
    let refs = match fs::read_to_string(root.join("projects.json")) {
        Ok(data) => references(&serde_json::from_str(&data).map_err(|e| e.to_string())?)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => References::new(),
        Err(e) => return Err(e.to_string()),
    };
    recover_removed(root, &refs)?;
    cleanup_unreferenced(root, &refs)?;
    roots.insert(root.to_path_buf(), lock);
    Ok(())
}

fn removed_path(file: &Path) -> PathBuf {
    let mut name = file.as_os_str().to_os_string();
    name.push(".removed");
    PathBuf::from(name)
}

fn recover_removed(root: &Path, refs: &References) -> Result<(), String> {
    let dirs = match fs::read_dir(root.join("captures")) {
        Ok(dirs) => dirs,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for dir in dirs {
        let dir = dir.map_err(|e| e.to_string())?;
        if !dir.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        let name = dir.file_name();
        let Some(name) = name.to_str() else { continue };
        let scope = if name == "_blank" {
            None
        } else if safe_id(name) {
            Some(name.to_string())
        } else {
            continue;
        };
        for entry in fs::read_dir(dir.path()).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
                continue;
            }
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".png.removed")) else {
                continue;
            };
            if !safe_id(id) {
                continue;
            }
            if refs.get(&scope).is_some_and(|ids| ids.contains(id)) {
                let dest = capture_path(root, scope.as_deref(), id)?;
                if dest.exists() {
                    return Err(format!(
                        "Cannot restore {}: destination exists",
                        dest.display()
                    ));
                }
                fs::rename(entry.path(), dest).map_err(|e| e.to_string())?;
            } else {
                fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

fn prompt_membership_unchanged(old: &Value, new: &Value, project_id: &str, id: &str) -> bool {
    fn prompts(state: &Value, project_id: &str) -> Vec<Value> {
        state
            .get("projects")
            .and_then(Value::as_array)
            .and_then(|ps| {
                ps.iter()
                    .find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))
            })
            .and_then(|p| p.get("prompts"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    }
    fn pending(state: &Value, project_id: &str) -> Option<Value> {
        state
            .get("pendingFirst")
            .and_then(Value::as_array)
            .and_then(|ps| {
                ps.iter()
                    .find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))
            })
            .and_then(|p| p.get("prompt"))
            .cloned()
    }
    fn has(prompt: &Value, id: &str) -> bool {
        prompt
            .get("attachments")
            .and_then(Value::as_array)
            .is_some_and(|a| {
                a.iter()
                    .any(|v| v.get("id").and_then(Value::as_str) == Some(id))
            })
    }
    let old_prompts = prompts(old, project_id);
    prompts(new, project_id)
        .iter()
        .enumerate()
        .all(|(i, p)| !has(p, id) || old_prompts.get(i).is_some_and(|p| has(p, id)))
        && !pending(new, project_id).as_ref().is_some_and(|p| {
            has(p, id)
                && !pending(old, project_id)
                    .as_ref()
                    .is_some_and(|p| has(p, id))
        })
}

fn cleanup_unreferenced(root: &Path, refs: &References) -> Result<(), String> {
    let dirs = match fs::read_dir(root.join("captures")) {
        Ok(dirs) => dirs,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    for dir in dirs {
        let dir = dir.map_err(|e| e.to_string())?;
        if !dir.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        let name = dir.file_name();
        let Some(name) = name.to_str() else { continue };
        let scope = if name == "_blank" {
            None
        } else if safe_id(name) {
            Some(name.to_string())
        } else {
            continue;
        };
        for entry in fs::read_dir(dir.path()).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().map_err(|e| e.to_string())?.is_file() {
                continue;
            }
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".png")) else {
                continue;
            };
            // Only the generated capture ID shape is eligible for cleanup.
            let parts: Vec<_> = id.split('-').collect();
            if parts.len() != 3
                || parts
                    .iter()
                    .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                continue;
            }
            if !refs.get(&scope).is_some_and(|ids| ids.contains(id)) {
                fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn read_projects(app: AppHandle) -> Result<Option<String>, String> {
    let _guard = STORE_LOCK.lock().map_err(|e| e.to_string())?;
    let path = project_path(&app)?;
    initialize(path.parent().ok_or("Missing project directory")?)?;
    match fs::read_to_string(path) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn write_file(path: &Path, value: &str) -> std::io::Result<()> {
    let dir = path
        .parent()
        .ok_or_else(|| std::io::Error::other("Missing project directory"))?;
    fs::create_dir_all(dir)?;
    let temp = path.with_extension("json.tmp");
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temp)?;
        file.write_all(value.as_bytes())?;
        file.sync_all()?;
        drop(file);
        replace_file(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(windows)]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe {
        MoveFileExW(
            from.as_ptr(),
            to.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn replace_file(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::rename(from, to)
}

#[tauri::command]
pub fn write_projects(app: AppHandle, value: String) -> Result<(), String> {
    let _guard = STORE_LOCK.lock().map_err(|e| e.to_string())?;
    let path = project_path(&app)?;
    initialize(path.parent().ok_or("Missing project directory")?)?;
    write_projects_at(&path, &value)
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureMetadata {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub region: Option<crate::screen_capture::CaptureRegion>,
    pub captured_at: u64,
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn capture_path(root: &Path, scope: Option<&str>, id: &str) -> Result<PathBuf, String> {
    if !safe_id(id) || scope.is_some_and(|s| !safe_id(s) || s == "_blank") {
        return Err("Invalid capture or project ID".into());
    }
    Ok(root
        .join("captures")
        .join(scope.unwrap_or("_blank"))
        .join(format!("{id}.png")))
}

static NEXT_CAPTURE: AtomicU64 = AtomicU64::new(0);

pub fn save_capture(
    app: &AppHandle,
    project_id: Option<&str>,
    png: &[u8],
    width: u32,
    height: u32,
    region: Option<crate::screen_capture::CaptureRegion>,
) -> Result<CaptureMetadata, String> {
    let _guard = STORE_LOCK.lock().map_err(|e| e.to_string())?;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    initialize(&root)?;
    if let Some(id) = project_id {
        let data = fs::read_to_string(root.join("projects.json")).map_err(|e| e.to_string())?;
        let state: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        if !scope_exists(&state, id) {
            return Err("Project not found".into());
        }
    }
    save_capture_at(&root, project_id, png, width, height, region)
}

fn save_capture_at(
    root: &Path,
    project_id: Option<&str>,
    png: &[u8],
    width: u32,
    height: u32,
    region: Option<crate::screen_capture::CaptureRegion>,
) -> Result<CaptureMetadata, String> {
    if width == 0 || height == 0 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Invalid screenshot".into());
    }
    if let Some(r) = &region {
        if r.width == 0
            || r.height == 0
            || r.x.checked_add(r.width).is_none_or(|x| x > width)
            || r.y.checked_add(r.height).is_none_or(|y| y > height)
        {
            return Err("Invalid screenshot region".into());
        }
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    let id = format!(
        "{:x}-{:x}-{:x}",
        now,
        std::process::id(),
        NEXT_CAPTURE.fetch_add(1, Ordering::Relaxed)
    );
    let path = capture_path(root, project_id, &id)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    let result = f.write_all(png).and_then(|_| f.sync_all());
    drop(f);
    if let Err(e) = result {
        let _ = fs::remove_file(&path);
        return Err(e.to_string());
    }
    Ok(CaptureMetadata {
        id,
        width,
        height,
        region,
        captured_at: now,
    })
}

#[tauri::command]
pub fn read_capture(
    app: AppHandle,
    project_id: Option<String>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::read(capture_path(&root, project_id.as_deref(), &id)?)
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn copy_capture_to_blank(
    app: AppHandle,
    project_id: String,
    id: String,
) -> Result<String, String> {
    let _guard = STORE_LOCK.lock().map_err(|e| e.to_string())?;
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?;
    initialize(&root)?;
    copy_capture_to_blank_at(&root, &project_id, &id)
}

fn copy_capture_to_blank_at(root: &Path, project_id: &str, id: &str) -> Result<String, String> {
    let source = capture_path(root, Some(project_id), id)?;
    let data = fs::read_to_string(root.join("projects.json")).map_err(|e| e.to_string())?;
    let state: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
    let attachment = state
        .get("projects")
        .and_then(Value::as_array)
        .and_then(|projects| {
            projects
                .iter()
                .find(|p| p.get("id").and_then(Value::as_str) == Some(project_id))
        })
        .and_then(|project| project.get("prompts"))
        .and_then(Value::as_array)
        .and_then(|prompts| {
            prompts
                .iter()
                .filter_map(|p| p.get("attachments").and_then(Value::as_array))
                .flatten()
                .find(|a| a.get("id").and_then(Value::as_str) == Some(id))
        })
        .ok_or("Capture is not a retained project prompt attachment")?;
    let metadata: CaptureMetadata =
        serde_json::from_value(attachment.clone()).map_err(|e| e.to_string())?;
    let png = fs::read(source).map_err(|e| e.to_string())?;
    save_capture_at(
        root,
        None,
        &png,
        metadata.width,
        metadata.height,
        metadata.region,
    )
    .map(|capture| capture.id)
}

fn scope_exists(state: &Value, id: &str) -> bool {
    ["projects", "pendingFirst"].iter().any(|key| {
        state
            .get(key)
            .and_then(Value::as_array)
            .is_some_and(|entries| {
                entries
                    .iter()
                    .any(|entry| entry.get("id").and_then(Value::as_str) == Some(id))
            })
    })
}

type References = HashMap<Option<String>, HashSet<String>>;
fn references(value: &Value) -> Result<References, String> {
    fn add(
        map: &mut References,
        scope: Option<String>,
        entries: Option<&Value>,
    ) -> Result<(), String> {
        if let Some(entries) = entries {
            let mut seen = HashSet::new();
            for entry in entries.as_array().ok_or("Invalid attachments")? {
                let metadata: CaptureMetadata =
                    serde_json::from_value(entry.clone()).map_err(|e| e.to_string())?;
                if !safe_id(&metadata.id) || metadata.width == 0 || metadata.height == 0 {
                    return Err("Invalid capture metadata".into());
                }
                if let Some(r) = &metadata.region {
                    if r.width == 0
                        || r.height == 0
                        || r.x.checked_add(r.width).is_none_or(|x| x > metadata.width)
                        || r.y
                            .checked_add(r.height)
                            .is_none_or(|y| y > metadata.height)
                    {
                        return Err("Invalid screenshot region".into());
                    }
                }
                if !seen.insert(metadata.id.clone()) {
                    return Err("Duplicate capture ID".into());
                }
                map.entry(scope.clone()).or_default().insert(metadata.id);
            }
        }
        Ok(())
    }
    let mut map = References::new();
    add(&mut map, None, value.get("blankDraftAttachments"))?;
    let projects = value
        .get("projects")
        .and_then(Value::as_array)
        .ok_or("Invalid projects")?;
    let mut ids = HashSet::new();
    for project in projects {
        let id = project
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| safe_id(s) && *s != "_blank")
            .ok_or("Invalid project ID")?;
        if !ids.insert(id) {
            return Err("Duplicate project ID".into());
        }
        let scope = Some(id.to_string());
        add(&mut map, scope.clone(), project.get("draftAttachments"))?;
        add(&mut map, scope.clone(), project.get("screenChecks"))?;
        for prompt in project
            .get("prompts")
            .and_then(Value::as_array)
            .ok_or("Invalid prompts")?
        {
            add(&mut map, scope.clone(), prompt.get("attachments"))?;
        }
    }
    if let Some(pending) = value.get("pendingFirst") {
        for entry in pending.as_array().ok_or("Invalid pending first prompts")? {
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| safe_id(s) && *s != "_blank")
                .ok_or("Invalid project ID")?;
            if !ids.insert(id) {
                return Err("Duplicate project ID".into());
            }
            let prompt = entry
                .get("prompt")
                .filter(|p| p.is_object())
                .ok_or("Invalid pending prompt")?;
            add(&mut map, Some(id.to_string()), prompt.get("attachments"))?;
        }
    }
    Ok(map)
}

fn write_projects_at(path: &Path, value: &str) -> Result<(), String> {
    let root = path.parent().ok_or("Missing project directory")?;
    let new: Value = serde_json::from_str(value).map_err(|e| e.to_string())?;
    let new_refs = references(&new)?;
    let old = match fs::read_to_string(path) {
        Ok(s) => Some(serde_json::from_str::<Value>(&s).map_err(|e| e.to_string())?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    let old_refs = old
        .as_ref()
        .map(references)
        .transpose()?
        .unwrap_or_default();
    let mut copies = Vec::new();
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::new();
    let result = (|| -> Result<(), String> {
        for (scope, ids) in &new_refs {
            for id in ids {
                let dest = capture_path(root, scope.as_deref(), id)?;
                let transferable = scope
                    .as_deref()
                    .is_some_and(|s| !old.as_ref().is_some_and(|state| scope_exists(state, s)))
                    && old_refs.get(&None).is_some_and(|ids| ids.contains(id));
                if dest.is_file() && !transferable {
                    continue;
                }
                if !transferable {
                    let unchanged = old_refs.get(scope).is_some_and(|set| set.contains(id));
                    let prompts_unchanged = match scope {
                        Some(project_id) => old.as_ref().is_some_and(|state| {
                            prompt_membership_unchanged(state, &new, project_id, id)
                        }),
                        None => true,
                    };
                    if unchanged && prompts_unchanged {
                        continue;
                    }
                    return Err(format!("Screenshot {id} is missing"));
                }
                let source = capture_path(root, None, id)?;
                fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
                copies.push(dest.clone());
                fs::copy(source, &dest).map_err(|e| e.to_string())?;
                OpenOptions::new()
                    .write(true)
                    .open(&dest)
                    .and_then(|file| file.sync_all())
                    .map_err(|e| e.to_string())?;
            }
        }
        // Stage removals so failed publication can restore the original files.
        for (scope, ids) in &old_refs {
            for id in ids {
                if new_refs.get(scope).is_some_and(|set| set.contains(id)) {
                    continue;
                }
                let file = capture_path(root, scope.as_deref(), id)?;
                let removed = removed_path(&file);
                match fs::symlink_metadata(&file) {
                    Ok(metadata) if !metadata.is_file() => {
                        return Err(format!("Not a capture file: {}", file.display()))
                    }
                    Ok(metadata) if metadata.permissions().readonly() => {
                        return Err(format!(
                            "Cannot remove a read-only capture: {}",
                            file.display()
                        ))
                    }
                    Ok(_) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(e.to_string()),
                }
                if removed.exists() {
                    return Err(format!(
                        "Staged capture already exists: {}",
                        removed.display()
                    ));
                }
                fs::rename(&file, &removed).map_err(|e| e.to_string())?;
                staged.push((file, removed));
            }
        }
        write_file(path, value).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if let Err(error) = result {
        let mut cleanup_errors = Vec::new();
        for (file, removed) in staged.iter().rev() {
            if let Err(e) = fs::rename(removed, file) {
                cleanup_errors.push(format!("{}: {e}", file.display()));
            }
        }
        for copy in copies {
            if let Err(e) = fs::remove_file(&copy) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    cleanup_errors.push(format!("{}: {e}", copy.display()));
                }
            }
        }
        if !cleanup_errors.is_empty() {
            return Err(format!(
                "{error}; rollback failed: {}",
                cleanup_errors.join(", ")
            ));
        }
        return Err(error);
    }
    // Once published, cleanup is best effort; initialization retries it.
    for (_, removed) in staged {
        let _ = fs::remove_file(removed);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn test_root(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "tutorpoint-capture-{}-{}",
            name,
            std::process::id()
        ))
    }

    #[test]
    fn copy_capture_to_blank_preserves_retained_source_and_rejects_other_captures() {
        let root = test_root("copy-to-blank");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let png = b"\x89PNG\r\n\x1a\nexample";
        let capture = save_capture_at(&root, Some("one"), png, 100, 80, None).unwrap();
        let draft = save_capture_at(&root, Some("one"), png, 100, 80, None).unwrap();
        let state = serde_json::json!({"projects":[{"id":"one", "prompts":[{"attachments":[capture]}], "draftAttachments":[draft]}]});
        write_projects_at(&path, &state.to_string()).unwrap();
        let new_id = copy_capture_to_blank_at(&root, "one", &capture.id).unwrap();
        assert_ne!(new_id, capture.id);
        assert_eq!(
            fs::read(capture_path(&root, None, &new_id).unwrap()).unwrap(),
            png
        );
        assert_eq!(
            fs::read(capture_path(&root, Some("one"), &capture.id).unwrap()).unwrap(),
            png
        );
        assert!(copy_capture_to_blank_at(&root, "one", &draft.id).is_err());
        assert!(copy_capture_to_blank_at(&root, "other", &capture.id).is_err());
        assert!(copy_capture_to_blank_at(&root, "../one", &capture.id).is_err());
        fs::remove_file(capture_path(&root, Some("one"), &capture.id).unwrap()).unwrap();
        assert!(copy_capture_to_blank_at(&root, "one", &capture.id).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn transfers_blank_capture_and_rejects_missing_files() {
        let root = test_root("transfer");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture =
            save_capture_at(&root, None, b"\x89PNG\r\n\x1a\nexample", 100, 80, None).unwrap();
        let initial = serde_json::json!({"projects":[],"blankDraftAttachments":[capture]});
        write_projects_at(&path, &initial.to_string()).unwrap();
        let submitted = serde_json::json!({"projects":[{"id":"project-1","prompts":[{"attachments":[capture]}]}],"blankDraftAttachments":[]});
        write_projects_at(&path, &submitted.to_string()).unwrap();
        assert!(capture_path(&root, Some("project-1"), &capture.id)
            .unwrap()
            .is_file());
        assert!(!capture_path(&root, None, &capture.id).unwrap().exists());
        fs::remove_file(capture_path(&root, Some("project-1"), &capture.id).unwrap()).unwrap();
        let changed = serde_json::json!({"projects":[{"id":"project-1","prompts":[{"attachments":[capture]}, {"text":"new"}]}],"blankDraftAttachments":[]});
        write_projects_at(&path, &changed.to_string()).unwrap();
        let newly_attached = serde_json::json!({"projects":[{"id":"project-1","prompts":[{"attachments":[capture]}, {"attachments":[capture]}]}]});
        assert!(write_projects_at(&path, &newly_attached.to_string()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), changed.to_string());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_project_deletion_keeps_document_and_can_retry() {
        let root = test_root("delete-retry");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let original =
            serde_json::json!({"projects":[{"id":"one","prompts":[{"attachments":[capture]}]}]});
        write_projects_at(&path, &original.to_string()).unwrap();
        let file = capture_path(&root, Some("one"), &capture.id).unwrap();
        fs::remove_file(&file).unwrap();
        fs::create_dir(&file).unwrap();
        let deleted = serde_json::json!({"projects":[]});
        assert!(write_projects_at(&path, &deleted.to_string()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), original.to_string());
        fs::remove_dir(file).unwrap();
        write_projects_at(&path, &deleted.to_string()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), deleted.to_string());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_unsafe_scopes_and_cross_project_references() {
        let root = test_root("isolation");
        let _ = fs::remove_dir_all(&root);
        assert!(capture_path(&root, Some("../other"), "id").is_err());
        assert!(capture_path(&root, Some("_blank"), "id").is_err());
        let capture = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let state =
            serde_json::json!({"projects":[{"id":"two","prompts":[{"attachments":[capture]}]}]});
        assert!(write_projects_at(&root.join("projects.json"), &state.to_string()).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cleanup_preserves_references_and_unknown_files() {
        let root = test_root("cleanup");
        let _ = fs::remove_dir_all(&root);
        let keep = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let orphan = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let unknown = root.join("captures/one/notes.png");
        fs::write(&unknown, b"other").unwrap();
        let state =
            serde_json::json!({"projects":[{"id":"one","prompts":[],"screenChecks":[keep]}]});
        cleanup_unreferenced(&root, &references(&state).unwrap()).unwrap();
        assert!(capture_path(&root, Some("one"), &keep.id).unwrap().exists());
        assert!(!capture_path(&root, Some("one"), &orphan.id)
            .unwrap()
            .exists());
        assert!(unknown.exists());
        let invalid = serde_json::json!({"projects":[{"id":"one","prompts":[],"screenChecks":{}}]});
        assert!(references(&invalid).is_err());
        let duplicate =
            serde_json::json!({"projects":[{"id":"one","prompts":[],"screenChecks":[keep,keep]}]});
        assert!(references(&duplicate).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_transfer_cleans_existing_retry_copy() {
        let root = test_root("transfer-retry");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture =
            save_capture_at(&root, None, b"\x89PNG\r\n\x1a\nexample", 10, 10, None).unwrap();
        let initial = serde_json::json!({"projects":[],"blankDraftAttachments":[capture]});
        write_projects_at(&path, &initial.to_string()).unwrap();
        let dest = capture_path(&root, Some("one"), &capture.id).unwrap();
        fs::create_dir_all(dest.parent().unwrap()).unwrap();
        fs::write(&dest, b"partial").unwrap();
        let blocker = capture_path(&root, None, &capture.id).unwrap();
        fs::remove_file(&blocker).unwrap();
        fs::create_dir(&blocker).unwrap();
        let submitted =
            serde_json::json!({"projects":[{"id":"one","prompts":[{"attachments":[capture]}]}]});
        assert!(write_projects_at(&path, &submitted.to_string()).is_err());
        assert!(!dest.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), initial.to_string());
        fs::remove_dir(&blocker).unwrap();
        fs::write(&blocker, b"\x89PNG\r\n\x1a\nexample").unwrap();
        write_projects_at(&path, &submitted.to_string()).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"\x89PNG\r\n\x1a\nexample");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pending_transfer_promotion_and_repeated_references() {
        let root = test_root("pending-promotion");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture =
            save_capture_at(&root, None, b"\x89PNG\r\n\x1a\nexample", 10, 10, None).unwrap();
        let initial = serde_json::json!({"projects":[], "blankDraftAttachments":[capture]});
        write_projects_at(&path, &initial.to_string()).unwrap();
        let pending = serde_json::json!({"projects":[], "pendingFirst":[{"id":"one", "prompt":{"attachments":[capture]}}]});
        assert!(scope_exists(&pending, "one"));
        assert!(!scope_exists(&pending, "other"));
        write_projects_at(&path, &pending.to_string()).unwrap();
        let file = capture_path(&root, Some("one"), &capture.id).unwrap();
        assert!(file.is_file());
        assert!(!capture_path(&root, None, &capture.id).unwrap().exists());
        cleanup_unreferenced(&root, &references(&pending).unwrap()).unwrap();
        assert!(file.is_file());
        let promoted = serde_json::json!({"projects":[{"id":"one", "prompts":[{"attachments":[capture]}, {"attachments":[capture]}], "draftAttachments":[capture]}]});
        write_projects_at(&path, &promoted.to_string()).unwrap();
        assert!(file.is_file());
        assert_eq!(references(&promoted).unwrap()[&Some("one".into())].len(), 1);
        fs::remove_file(&file).unwrap();
        write_projects_at(&path, &serde_json::json!({"projects":[{"id":"one", "prompts":[{"attachments":[capture]}, {"attachments":[capture]}, {"text":"new"}], "draftAttachments":[capture]}]}).to_string()).unwrap();
        write_projects_at(&path, &promoted.to_string()).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pending_scope_validation_and_missing_promotion() {
        let root = test_root("pending-validation");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let pending = serde_json::json!({"projects":[], "pendingFirst":[{"id":"one", "prompt":{"attachments":[capture]}}]});
        write_projects_at(&path, &pending.to_string()).unwrap();
        let duplicate = serde_json::json!({"projects":[{"id":"one", "prompts":[]}], "pendingFirst":[{"id":"one", "prompt":{}}]});
        assert!(references(&duplicate).is_err());
        assert!(references(&serde_json::json!({"projects":[], "pendingFirst":{}})).is_err());
        fs::remove_file(capture_path(&root, Some("one"), &capture.id).unwrap()).unwrap();
        let promoted =
            serde_json::json!({"projects":[{"id":"one", "prompts":[{"attachments":[capture]}]}]});
        assert!(write_projects_at(&path, &promoted.to_string()).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_publication_restores_removed_capture_and_recovery_uses_document() {
        let root = test_root("publication-rollback");
        let _ = fs::remove_dir_all(&root);
        let path = root.join("projects.json");
        let capture = save_capture_at(
            &root,
            Some("one"),
            b"\x89PNG\r\n\x1a\nexample",
            10,
            10,
            None,
        )
        .unwrap();
        let original =
            serde_json::json!({"projects":[{"id":"one","prompts":[{"attachments":[capture]}]}]});
        write_projects_at(&path, &original.to_string()).unwrap();
        let file = capture_path(&root, Some("one"), &capture.id).unwrap();
        let staged = removed_path(&file);
        fs::create_dir(path.with_extension("json.tmp")).unwrap();
        let deleted = serde_json::json!({"projects":[]});
        assert!(write_projects_at(&path, &deleted.to_string()).is_err());
        assert!(file.is_file());
        assert!(!staged.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), original.to_string());
        fs::remove_dir(path.with_extension("json.tmp")).unwrap();
        fs::rename(&file, &staged).unwrap();
        recover_removed(&root, &references(&original).unwrap()).unwrap();
        assert!(file.is_file());
        fs::rename(&file, &staged).unwrap();
        recover_removed(&root, &references(&deleted).unwrap()).unwrap();
        assert!(!staged.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn replaces_existing_file() {
        let dir =
            std::env::temp_dir().join(format!("tutorpoint-projects-test-{}", std::process::id()));
        let path = dir.join("projects.json");
        write_file(&path, "first").unwrap();
        write_file(&path, "second").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "second");
        assert!(!path.with_extension("json.tmp").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
