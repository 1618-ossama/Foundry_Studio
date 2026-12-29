//! Native shell. All behaviour lives in `studio-core`; this maps it onto Tauri IPC and events.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use studio_core::{Config, Studio};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewWindow, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

/// Commands are for the app's own page. Tauri also counts the scheme of plugin views as local, so a
/// view that got loaded in place of the app, instead of in its frame, could otherwise call them.
fn from_app(window: &WebviewWindow) -> bool {
    window.url().is_ok_and(|u| if tauri::is_dev() { u.scheme() == "http" } else { u.scheme() == "tauri" })
}

#[tauri::command]
async fn rpc(window: WebviewWindow, studio: State<'_, Arc<Studio>>, method: String, params: Value) -> Result<Value, Value> {
    if !from_app(&window) {
        return Err(json!({ "kind": "bad_request", "message": "not allowed from this page" }));
    }
    let studio = studio.inner().clone();
    tauri::async_runtime::spawn_blocking(move || studio.call(&method, params))
        .await
        .map_err(|e| json!({ "kind": "panic", "message": e.to_string() }))?
        .map_err(|e| e.to_json())
}

/// The plugin's own command leaves the dialog without a parent on Linux, so it can open behind the
/// window, and starts it in "Recent", which lists no folders and ignores a typed path followed by Enter.
fn dialog(window: &WebviewWindow, title: String, start: &str) -> FileDialogBuilder<Wry> {
    let start = PathBuf::from(start.trim());
    let start = [start.clone(), start.parent().map(PathBuf::from).unwrap_or_default()]
        .into_iter()
        .find(|p| p.is_absolute() && p.is_dir());
    let dialog = window.dialog().file().set_title(title).set_parent(window);
    match start.or_else(|| std::env::var_os("HOME").map(PathBuf::from)) {
        Some(d) => dialog.set_directory(d),
        None => dialog,
    }
}

#[tauri::command]
async fn pick_directory(window: WebviewWindow, title: String, start: String) -> Option<String> {
    if !from_app(&window) {
        return None;
    }
    let picked = dialog(&window, title, &start).blocking_pick_folder()?.into_path().ok()?;
    Some(picked.to_string_lossy().into_owned())
}

#[tauri::command]
async fn pick_file(window: WebviewWindow, title: String, start: String, kind: String, extension: String) -> Option<String> {
    if !from_app(&window) {
        return None;
    }
    let picked = dialog(&window, title, &start).add_filter(kind, &[&extension]).blocking_pick_file()?.into_path().ok()?;
    Some(picked.to_string_lossy().into_owned())
}

/// Whether closing the window has to be confirmed because the editor holds unsaved text.
struct Guard(AtomicBool);

#[tauri::command]
fn guard_close(window: WebviewWindow, guard: State<'_, Guard>, on: bool) {
    if from_app(&window) {
        guard.0.store(on, Ordering::Relaxed);
    }
}

#[tauri::command]
fn quit(window: WebviewWindow, app: AppHandle) {
    if from_app(&window) {
        app.exit(0);
    }
}

fn main() {
    // WebKitGTK's DMABUF renderer shows a blank window on several driver combinations when the
    // library comes from an AppImage. Respect an explicit user choice.
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    // The AppImage's launcher picks the title bar theme from the desktop's preference, which leaves a
    // white bar on an app that is always dark. Children do not inherit this: see scrub_appimage_env.
    if std::env::var_os("APPDIR").is_some() {
        std::env::set_var("GTK_THEME", "Adwaita:dark");
    }
    let mut context = tauri::generate_context!();
    if !tauri::is_dev() {
        // The window needs no network: assets and IPC have schemes of their own. A dead proxy (the
        // privileged discard port) also stops what no CSP covers, such as a plugin view's
        // `<link rel=preconnect>`. Child processes are not affected.
        for window in &mut context.config_mut().app.windows {
            window.proxy_url = "http://127.0.0.1:9".parse().ok();
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Frames ask here as well as the window itself, so views have to pass; see `from_app`.
        .plugin(
            tauri::plugin::Builder::<Wry>::new("stay")
                .on_navigation(|_, url| tauri::is_dev() || ["tauri", "studio-view", "about", "blob"].contains(&url.scheme()))
                .build(),
        )
        .manage(Guard(AtomicBool::new(false)))
        // Plugin views get a scheme of their own: a `srcdoc` frame would inherit the app's CSP.
        .register_uri_scheme_protocol("studio-view", |ctx, request| {
            let (status, body) = match ctx.app_handle().try_state::<Arc<Studio>>() {
                Some(studio) => studio.plugin_view(request.uri().path()),
                None => (503, String::new()),
            };
            let mut response = tauri::http::Response::builder().status(status);
            for (name, value) in studio_core::VIEW_HEADERS {
                response = response.header(name, value);
            }
            response.body(body.into_bytes()).unwrap_or_default()
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.state::<Guard>().0.load(Ordering::Relaxed) {
                    api.prevent_close();
                    let _ = window.emit("studio", json!({ "topic": "app:close", "payload": null }));
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let bundled = app.path().resource_dir()?.join("foundry");
            let studio = Studio::new(
                Config { data_dir: app.path().app_data_dir()?, bundled_tools: bundled.is_dir().then_some(bundled) },
                Arc::new(move |topic, payload| {
                    let _ = handle.emit("studio", json!({ "topic": topic, "payload": payload }));
                }),
            )?;
            // Logout and `kill` bypass the event loop's exit path and would orphan Anvil.
            use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
            let mut signals = signal_hook::iterator::Signals::new([SIGHUP, SIGINT, SIGTERM])?;
            let on_signal = studio.clone();
            std::thread::spawn(move || {
                signals.forever().next();
                on_signal.shutdown();
                std::process::exit(0);
            });
            app.manage(studio);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![rpc, guard_close, pick_directory, pick_file, quit])
        .build(context)
        .expect("failed to start the application window")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(studio) = app.try_state::<Arc<Studio>>() {
                    studio.shutdown();
                }
            }
        });
}
