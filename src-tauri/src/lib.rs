mod aio;
mod engine;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    Emitter, Manager, RunEvent, WindowEvent,
};
use tauri::webview::PageLoadEvent;

const BRIDGE_JS: &str = include_str!("../web/bridge.js");

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            aio::aio_call,
            aio::engine_op,
            aio::boot_info,
            persist_session_b64,
            close_app
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            match engine::Engine::start(&handle) {
                Ok(engine) => {
                    app.manage(engine);
                }
                Err(err) => {
                    eprintln!("[aio] engine sidecar unavailable: {err}");
                }
            }

            if let Some(window) = app.get_webview_window("main") {
                let about = MenuItem::with_id(app, "about", "About", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&about])?;
                let _ = window.set_menu(menu);

                let win = window.clone();
                window.on_menu_event(move |_window, event| {
                    if event.id().as_ref() == "about" {
                        let _ = win.emit(
                            "aio-host-event",
                            serde_json::json!({ "event": "show-about" }),
                        );
                    }
                });

                let app_handle = handle.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        if let Some(webview) = app_handle.get_webview_window("main") {
                            let _ = webview.eval(
                                "(async () => { \
                                    try { \
                                      const b64 = window.__AIO_SESSION_B64__ ? window.__AIO_SESSION_B64__() : null; \
                                      await window.__TAURI__.core.invoke('persist_session_b64', { b64 }); \
                                    } catch (e) {} \
                                    try { await window.__TAURI__.core.invoke('close_app'); } catch (e) {} \
                                })();",
                            );
                        }
                    }
                });

                let boot_handle = handle.clone();
                window.on_page_load(move |window, payload| {
                    if payload.event() != PageLoadEvent::Finished {
                        return;
                    }
                    let boot = aio::boot_info(boot_handle.clone());
                    // Do not put BRIDGE_JS inside format! — it contains `{` / `}`.
                    let mut script = String::new();
                    script.push_str("(function(){\n  if (window.__AIO_BRIDGE_READY__) return;\n  window.__AIO_BOOT__ = ");
                    script.push_str(&boot.to_string());
                    script.push_str(";\n");
                    script.push_str(BRIDGE_JS);
                    script.push_str("\n  window.__AIO_BRIDGE_READY__ = true;\n})();");
                    let _ = window.eval(&script);
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building All-In-One Finder")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                if let Some(engine) = app_handle.try_state::<Arc<engine::Engine>>() {
                    engine.shutdown();
                }
            }
        });
}

#[tauri::command]
fn persist_session_b64(app: tauri::AppHandle, b64: Option<String>) -> Result<(), String> {
    let Some(b64) = b64.filter(|s| !s.is_empty() && s != "null") else {
        return Ok(());
    };
    let decoded = B64.decode(b64.as_bytes()).map_err(|e| e.to_string())?;
    let text = String::from_utf8(decoded).map_err(|e| e.to_string())?;
    let _ = aio::write_session_map(&app, &text);
    Ok(())
}

#[tauri::command]
fn close_app(app: tauri::AppHandle) {
    if let Some(engine) = app.try_state::<Arc<engine::Engine>>() {
        engine.shutdown();
    }
    app.exit(0);
}
