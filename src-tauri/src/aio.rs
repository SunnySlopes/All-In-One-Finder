//! Shell APIs aligned with native/host handleAio + window.aio.

use crate::engine::{self, session_dir};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AioRequest {
    pub id: i64,
    pub method: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub with_path: Option<bool>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
}

fn reply_ok(id: i64, result: Value) -> Value {
    json!({ "id": id, "ok": true, "result": result })
}

fn reply_null(id: i64) -> Value {
    json!({ "id": id, "ok": true, "result": null })
}

fn reply_b64(id: i64, text: &str) -> Value {
    json!({ "id": id, "ok": true, "b64": B64.encode(text.as_bytes()) })
}

fn reply_b64_with_path(id: i64, text: &str, path: &Path) -> Value {
    let path_str = path.to_string_lossy();
    json!({
        "id": id,
        "ok": true,
        "b64": B64.encode(text.as_bytes()),
        "pathB64": B64.encode(path_str.as_bytes())
    })
}

fn reply_err(id: i64, error: &str) -> Value {
    json!({ "id": id, "ok": false, "error": error })
}

fn filter_for_kind(kind: Option<&str>) -> (&'static str, Vec<&'static str>) {
    match kind {
        Some("session") => ("Session JSON", vec!["json"]),
        Some("colormap") => ("Colormap", vec!["colormap"]),
        Some("text") => ("Text", vec!["txt", "csv", "json"]),
        _ => ("Text", vec!["txt", "csv", "json"]),
    }
}

fn default_ext(kind: Option<&str>) -> &'static str {
    match kind {
        Some("session") => "json",
        Some("colormap") => "colormap",
        _ => "txt",
    }
}

fn default_name(kind: Option<&str>) -> &'static str {
    match kind {
        Some("session") => "map.json",
        Some("colormap") => "colormap.colormap",
        _ => "results.txt",
    }
}

fn session_file(app: &AppHandle, name: &str) -> PathBuf {
    let safe: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let lower = safe.to_ascii_lowercase();
    let file = if lower.ends_with(".json") || lower.ends_with(".colormap") || lower.ends_with(".txt")
    {
        safe
    } else {
        format!("{safe}.json")
    };
    session_dir(app).join(file)
}

fn read_text(path: &Path) -> Option<String> {
    fs::read(path)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
}

fn write_text(path: &Path, text: &str) -> bool {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, text.as_bytes()).is_ok()
}

#[tauri::command]
pub async fn aio_call(app: AppHandle, request: AioRequest) -> Result<Value, String> {
    let id = request.id;
    let method = request.method.as_str();

    match method {
        "set-title" => {
            let title = request.title.unwrap_or_default();
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_title(&title);
            }
            Ok(json!({ "id": id, "ok": true }))
        }
        "set-theme" => {
            let _ = request.theme;
            Ok(json!({ "id": id, "ok": true }))
        }
        "log" => {
            if let Some(text) = request.text {
                eprintln!("[page] {text}");
            }
            Ok(json!({ "id": id, "ok": true }))
        }
        "open-file" => {
            let kind = request.kind.clone();
            let with_path = request.with_path.unwrap_or(false);
            let (label, exts) = filter_for_kind(kind.as_deref());
            let picked = app
                .dialog()
                .file()
                .add_filter(label, &exts)
                .blocking_pick_file();
            let Some(file) = picked else {
                return Ok(reply_null(id));
            };
            let path = file.into_path().map_err(|e| e.to_string())?;
            let Some(text) = read_text(&path) else {
                return Ok(reply_null(id));
            };
            if with_path {
                Ok(reply_b64_with_path(id, &text, &path))
            } else {
                Ok(reply_b64(id, &text))
            }
        }
        "read-path" => {
            let Some(path) = request.path.filter(|p| !p.is_empty()) else {
                return Ok(reply_null(id));
            };
            match read_text(Path::new(&path)) {
                Some(text) => Ok(reply_b64(id, &text)),
                None => Ok(reply_null(id)),
            }
        }
        "save-file" => {
            let kind = request.kind.clone();
            let name = request
                .name
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| default_name(kind.as_deref()).to_string());
            let text = request.text.unwrap_or_default();
            let (label, exts) = filter_for_kind(kind.as_deref());
            let picked = app
                .dialog()
                .file()
                .add_filter(label, &exts)
                .set_file_name(&name)
                .blocking_save_file();
            let Some(file) = picked else {
                return Ok(reply_ok(id, Value::Bool(true)));
            };
            let mut path = file.into_path().map_err(|e| e.to_string())?;
            if path.extension().is_none() {
                path.set_extension(default_ext(kind.as_deref()));
            }
            Ok(reply_ok(id, Value::Bool(write_text(&path, &text))))
        }
        "read-session" => {
            let Some(name) = request.name.filter(|n| !n.is_empty()) else {
                return Ok(reply_null(id));
            };
            match read_text(&session_file(&app, &name)) {
                Some(text) => Ok(reply_b64(id, &text)),
                None => Ok(reply_null(id)),
            }
        }
        "write-session" => {
            let Some(name) = request.name.filter(|n| !n.is_empty()) else {
                return Ok(reply_ok(id, Value::Bool(false)));
            };
            let text = request.text.unwrap_or_default();
            Ok(reply_ok(
                id,
                Value::Bool(write_text(&session_file(&app, &name), &text)),
            ))
        }
        _ => Ok(reply_err(id, "unknown-method")),
    }
}

#[derive(Debug, Deserialize)]
pub struct EngineOpRequest {
    pub id: i64,
    pub op: String,
    #[serde(default)]
    pub args: Option<Value>,
}

#[tauri::command]
pub fn engine_op(app: AppHandle, request: EngineOpRequest) -> Result<(), String> {
    let engine = app
        .try_state::<Arc<engine::Engine>>()
        .ok_or_else(|| "engine-unavailable".to_string())?;
    let mut payload = json!({
        "channel": "op",
        "id": request.id,
        "op": request.op,
    });
    if let Some(args) = request.args {
        payload["args"] = args;
    }
    engine.send_raw(&payload.to_string())
}

#[tauri::command]
pub fn boot_info(app: AppHandle) -> Value {
    let has_session = session_file(&app, "map").is_file();
    let locale = sys_locale();
    json!({
        "locale": locale,
        "hasSession": has_session
    })
}

fn sys_locale() -> &'static str {
    let lang = std::env::var("LANG")
        .or_else(|_| std::env::var("LC_ALL"))
        .or_else(|_| std::env::var("LC_MESSAGES"))
        .unwrap_or_default()
        .to_ascii_lowercase();
    if lang.starts_with("zh") {
        "zh"
    } else {
        "en"
    }
}

pub fn write_session_map(app: &AppHandle, decoded_json: &str) -> bool {
    if decoded_json.len() > 2
        && decoded_json.starts_with('{')
        && decoded_json.contains("\"seed\"")
    {
        write_text(&session_file(app, "map"), decoded_json)
    } else {
        false
    }
}
