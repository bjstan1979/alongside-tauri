#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod context_menu;
mod image_fetch;
mod import_data;
mod server;

use context_menu::{dispatch_menu_event, show_context_menu as popup_ctx, ContextMenuPayload, PendingTickets};
use import_data::{adopt_imported_data, ImportResult};
use server::{start_server, BridgeReady, BridgeServer};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

const INIT_SCRIPT_TEMPLATE: &str = include_str!("init_script.js");

struct AppState {
    server: Arc<BridgeServer>,
    ready: BridgeReady,
    quitting: Arc<AtomicBool>,
    authorized_import_files: Arc<Mutex<Vec<PathBuf>>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadedImportFile {
    name: String,
    path: String,
    kind: String,
    size: u64,
    text: Option<String>,
    bytes_base64: Option<String>,
}

fn is_importable_md_or_zip(path: &Path) -> bool {
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "md" | "markdown" | "txt" | "zip")
}

fn canonical_or_owned(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn authorize_import_path(store: &Mutex<Vec<PathBuf>>, path: &Path) {
    let norm = canonical_or_owned(path);
    if let Ok(mut list) = store.lock() {
        if !list.iter().any(|p| p == &norm) {
            if list.len() >= 64 { list.remove(0); }
            list.push(norm);
        }
    }
}

fn is_authorized_import_path(store: &Mutex<Vec<PathBuf>>, path: &Path) -> bool {
    let norm = canonical_or_owned(path);
    store.lock().map(|list| list.iter().any(|p| p == &norm)).unwrap_or(false)
}

fn is_app_origin(raw: &Url, base: &str) -> bool {
    if !raw.username().is_empty() || raw.password().is_some() {
        return false;
    }
    let Ok(b) = Url::parse(base) else { return false };
    raw.scheme() == b.scheme()
        && raw.host_str() == b.host_str()
        && raw.port_or_known_default() == b.port_or_known_default()
}

fn caller_is_app(window: &WebviewWindow, base: &str) -> bool {
    window.url().map(|u| is_app_origin(&u, base)).unwrap_or(false)
}

#[tauri::command]
async fn fetch_image(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    url: String,
) -> Result<Option<String>, String> {
    if !caller_is_app(&window, &state.ready.base) || url.len() > 2048 {
        return Ok(None);
    }
    Ok(image_fetch::fetch_image_data_url(url).await)
}

#[tauri::command]
async fn pick_folder(window: WebviewWindow, state: tauri::State<'_, AppState>, title: Option<String>) -> Result<Option<String>, String> {
    if !caller_is_app(&window, &state.ready.base) { return Ok(None); }
    let t = title.filter(|s| !s.is_empty()).unwrap_or_else(|| "选择文件夹".into());
    tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new().set_title(&t).pick_folder().map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_import_file(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    if !caller_is_app(&window, &state.ready.base) { return Ok(None); }
    let t = title.filter(|s| !s.is_empty()).unwrap_or_else(|| "选择要导入的 Markdown 或 ZIP 文件".into());
    let picked = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(&t)
            .add_filter("Markdown / ZIP", &["md", "markdown", "txt", "zip"])
            .pick_file()
    }).await.map_err(|e| e.to_string())?;
    if let Some(ref path) = picked {
        authorize_import_path(&state.authorized_import_files, path);
        return Ok(Some(path.to_string_lossy().into_owned()));
    }
    Ok(None)
}

#[tauri::command]
async fn read_import_file(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    file_path: String,
) -> Result<Option<LoadedImportFile>, String> {
    if !caller_is_app(&window, &state.ready.base) || file_path.trim().is_empty() { return Ok(None); }
    let path = PathBuf::from(&file_path);
    if !is_importable_md_or_zip(&path) || !is_authorized_import_path(&state.authorized_import_files, &path) {
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<Option<LoadedImportFile>, String> {
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if !meta.is_file() { return Ok(None); }
        let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
        let is_zip = ext == "zip";
        let max_size: u64 = if is_zip { 100 * 1024 * 1024 } else { 10 * 1024 * 1024 };
        if meta.len() > max_size {
            return Err(if is_zip { "ZIP 压缩包过大（上限 100 MB）".into() } else { "Markdown 文件过大（上限 10 MB）".into() });
        }
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("document.md").to_string();
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        if is_zip {
            Ok(Some(LoadedImportFile {
                name, path: path.to_string_lossy().into_owned(), kind: "zip".into(),
                size: meta.len(), text: None, bytes_base64: Some(BASE64.encode(&bytes)),
            }))
        } else {
            Ok(Some(LoadedImportFile {
                name, path: path.to_string_lossy().into_owned(), kind: "md".into(),
                size: meta.len(), text: Some(String::from_utf8_lossy(&bytes).into_owned()), bytes_base64: None,
            }))
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn read_local_image(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    base_path: String,
    image_ref: String,
) -> Result<Option<String>, String> {
    if !caller_is_app(&window, &state.ready.base) || base_path.trim().is_empty() || image_ref.len() > 2048 {
        return Ok(None);
    }
    let base = PathBuf::from(&base_path);
    if !is_authorized_import_path(&state.authorized_import_files, &base) { return Ok(None); }
    tauri::async_runtime::spawn_blocking(move || image_fetch::read_local_image_data_url(&base, &image_ref))
        .await.map_err(|e| e.to_string())
}

#[tauri::command]
fn open_folder(window: WebviewWindow, state: tauri::State<'_, AppState>, dir_path: String) -> bool {
    if !caller_is_app(&window, &state.ready.base) || dir_path.trim().is_empty() { return false; }
    let p = Path::new(&dir_path);
    p.is_dir() && open::that_detached(p).is_ok()
}

#[tauri::command]
fn relaunch_app(app: AppHandle, window: WebviewWindow, state: tauri::State<'_, AppState>) -> bool {
    if !caller_is_app(&window, &state.ready.base) { return false; }
    state.quitting.store(true, Ordering::SeqCst);
    state.server.stop();
    app.restart();
}

#[tauri::command]
async fn show_context_menu(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
    payload: ContextMenuPayload,
) -> Result<(), String> {
    if !caller_is_app(&window, &state.ready.base) { return Ok(()); }
    popup_ctx(&app, &window, payload)
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    if let Ok(p) = std::env::var("PORTABLE_EXECUTABLE_DIR") {
        if !p.trim().is_empty() { return PathBuf::from(p).join("alongside-data"); }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let portable = dir.join("alongside-data");
            if portable.is_dir() { return portable; }
        }
    }
    app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from("alongside-data"))
}

fn resolve_dirs(app: &AppHandle) -> (PathBuf, PathBuf) {
    if let Ok(res) = app.path().resource_dir() {
        let srv = res.join("server");
        if srv.join("alongside-bridge.js").exists() { return (res, srv); }
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    (cwd.join("src-tauri").join("resources"), cwd)
}

fn show_error(title: &str, body: &str) {
    let _ = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title(title)
        .set_description(body)
        .show();
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .manage(PendingTickets::default())
        .invoke_handler(tauri::generate_handler![
            fetch_image, pick_folder, pick_import_file, read_import_file, read_local_image, open_folder, relaunch_app, show_context_menu
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = resolve_data_dir(&handle);
            let _ = std::fs::create_dir_all(&data_dir);

            match adopt_imported_data(&data_dir) {
                ImportResult::DbRollbackFailure(msg) => {
                    show_error("并肩 · 导入未完成", &msg);
                    std::process::exit(1);
                }
                ImportResult::PartialFailure(msg) => show_error("并肩 · 导入未完成", &msg),
                _ => {}
            }

            let (resource_dir, server_dir) = resolve_dirs(&handle);
            let preferred = std::env::var("ALONGSIDE_DESKTOP_PORT").ok().and_then(|s| s.parse().ok());
            let server = match start_server(&resource_dir, &server_dir, &data_dir, preferred) {
                Ok(s) => Arc::new(s),
                Err(err) => {
                    show_error("并肩 · 桥接服务启动失败",
                        &format!("{err}\n\n日志位置：{}", data_dir.join("bridge.log").display()));
                    std::process::exit(1);
                }
            };

            let ready = server.ready.clone();
            let quitting = Arc::new(AtomicBool::new(false));
            let authorized_import_files = Arc::new(Mutex::new(Vec::<PathBuf>::new()));
            app.manage(AppState {
                server: Arc::clone(&server), ready: ready.clone(),
                quitting: Arc::clone(&quitting), authorized_import_files: Arc::clone(&authorized_import_files),
            });

            let tray_menu = MenuBuilder::new(app)
                .item(&MenuItemBuilder::with_id("tray:open", "打开并肩").build(app)?)
                .item(&MenuItemBuilder::with_id("tray:datadir", "打开数据目录").build(app)?)
                .separator()
                .item(&MenuItemBuilder::with_id("tray:quit", "退出").build(app)?)
                .build()?;

            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            let dd_tray = data_dir.clone();
            let q_tray = Arc::clone(&quitting);
            let _tray = TrayIconBuilder::new()
                .icon(tray_icon)
                .tooltip("并肩 Alongside")
                .menu(&tray_menu)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                        show_main_window(tray.app_handle());
                    }
                })
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "tray:open" => show_main_window(app),
                    "tray:datadir" => { let _ = open::that_detached(&dd_tray); }
                    "tray:quit" => {
                        q_tray.store(true, Ordering::SeqCst);
                        if let Some(st) = app.try_state::<AppState>() { st.server.stop(); }
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            let init_js = INIT_SCRIPT_TEMPLATE
                .replace("__ALONGSIDE_BASE_JSON__", &serde_json::to_string(&ready.base)?)
                .replace("__ALONGSIDE_TOKEN_JSON__", &serde_json::to_string(&ready.token)?);

            let base_guard = ready.base.clone();
            let entry_url = Url::parse(&format!("{}/alongside-notes.html", ready.base))?;
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(entry_url))
                .title("并肩")
                .inner_size(1280.0, 880.0)
                .min_inner_size(980.0, 640.0)
                .initialization_script(&init_js)
                .additional_browser_args("--autoplay-policy=no-user-gesture-required")
                .browser_accelerator_keys(false)
                .on_navigation(move |url| {
                    if is_app_origin(url, &base_guard) { return true; }
                    if matches!(url.scheme(), "http" | "https") { let _ = open::that_detached(url.as_str()); }
                    false
                })
                .on_new_window(|url, _features| {
                    if matches!(url.scheme(), "http" | "https") {
                        let _ = open::that_detached(url.as_str());
                    }
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;

            let handle_menu = handle.clone();
            win.on_menu_event(move |window, event| { if let Some(wv) = handle_menu.get_webview_window(window.label()) { dispatch_menu_event(&handle_menu, &wv, event.id().as_ref()); } });

            let win_close = win.clone();
            let q_close = Arc::clone(&quitting);
            let auth_drop = Arc::clone(&authorized_import_files);
            let drag_has_import = Arc::new(AtomicBool::new(false));
            win.on_window_event(move |event| match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    if !q_close.load(Ordering::SeqCst) { api.prevent_close(); let _ = win_close.hide(); }
                }
                tauri::WindowEvent::DragDrop(ev) => match ev {
                    tauri::DragDropEvent::Enter { paths, position } => {
                        let ok = paths.iter().any(|p| is_importable_md_or_zip(p));
                        drag_has_import.store(ok, Ordering::SeqCst);
                        if ok {
                            let js = format!("window.__alongsideDesktopDragState&&window.__alongsideDesktopDragState('over',{},{})", position.x, position.y);
                            let _ = win_close.eval(&js);
                        }
                    }
                    tauri::DragDropEvent::Over { position } => {
                        if drag_has_import.load(Ordering::SeqCst) {
                            let js = format!("window.__alongsideDesktopDragState&&window.__alongsideDesktopDragState('over',{},{})", position.x, position.y);
                            let _ = win_close.eval(&js);
                        }
                    }
                    tauri::DragDropEvent::Leave => {
                        if drag_has_import.swap(false, Ordering::SeqCst) {
                            let _ = win_close.eval("window.__alongsideDesktopDragState&&window.__alongsideDesktopDragState('leave')");
                        }
                    }
                    tauri::DragDropEvent::Drop { paths, position } => {
                        drag_has_import.store(false, Ordering::SeqCst);
                        let importable: Vec<String> = paths.iter().filter(|p| is_importable_md_or_zip(p)).map(|p| {
                            authorize_import_path(&auth_drop, p);
                            p.to_string_lossy().into_owned()
                        }).collect();
                        if !importable.is_empty() {
                            if let Ok(paths_json) = serde_json::to_string(&importable) {
                                let js = format!("window.__alongsideDesktopDrop&&window.__alongsideDesktopDrop({},{},{})", paths_json, position.x, position.y);
                                let _ = win_close.eval(&js);
                            }
                        } else {
                            let _ = win_close.eval("window.__alongsideDesktopDragState&&window.__alongsideDesktopDragState('leave')");
                        }
                    }
                    _ => {}
                },
                _ => {}
            });

            let srv_w = Arc::clone(&server);
            let q_w = Arc::clone(&quitting);
            let dd_w = data_dir.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                if q_w.load(Ordering::SeqCst) { break; }
                if let Some(status) = srv_w.try_wait() {
                    if !q_w.load(Ordering::SeqCst) {
                        show_error("并肩 · 桥接服务已退出",
                            &format!("退出状态 {status}\n\n日志位置：{}", dd_w.join("bridge.log").display()));
                        std::process::exit(1);
                    }
                    break;
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building alongside tauri app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(st) = app.try_state::<AppState>() {
                    st.quitting.store(true, Ordering::SeqCst);
                    st.server.stop();
                }
            }
        });
}
