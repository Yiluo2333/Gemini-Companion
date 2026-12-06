mod capture;
mod clipboard;
mod ocr;
mod uia;
mod windows;

use capture::CapturedScreenData;
use clipboard::{
    copy_image_data_url_to_clipboard_internal, copy_plain_text_to_clipboard_internal,
    grab_selected_screen_rich, inspect_clipboard_image, paste_text_to_hwnd_preserving_clipboard,
    read_clipboard_image_data_url, read_clipboard_text, save_image_data_url_dialog,
    save_text_file_dialog, ClipboardImageStatus,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Listener, Manager,
};
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows::{
    apply_edge_dock_internal, begin_window_drag_internal, clear_capture_session,
    create_initial_windows, create_pin_window_internal, end_window_drag_internal,
    hide_selection_popover_internal, now_epoch_ms, prepare_star_expand_internal,
    resize_selection_popover_internal, reveal_capture_window_internal, set_window_rect_atomic,
    show_selection_popover_internal, sync_companion_window_bounds, touch_and_wake_gemini_web, trigger_region_screenshot,
    update_anchor_from_expanded_drag, update_window_drag_internal, AppState, DragUpdateResult,
    LayoutSyncResult,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScreenshotResultPayload {
    image_data_url: String,
    action: String,
    prompt_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SelectionActionTriggeredPayload {
    text: String,
    action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    prefix_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    suffix_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    surrounding_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_process: Option<String>,
    #[serde(default)]
    source_hwnd: isize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActiveWindowCapturePayload {
    hwnd: isize,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    process_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    visible_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    screenshot_data_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthRequiredStreamEvent {
    request_id: String,
    #[serde(rename = "type")]
    event_type: &'static str,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GeminiAuthStatePayload {
    ready: bool,
    logged_in: bool,
    has_guest_composer: bool,
    current_model: String,
    is_notebook_mode: bool,
    url: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct HotkeyTogglePayload {
    was_hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StarExpandPrepPayload {
    pub expand_direction: String,
    pub expand_horizontal: String,
    pub has_image: bool,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeySlotStatus {
    pub shortcut: String,
    pub status: String, // "ok" | "conflict" | "disabled"
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RuntimeHotkeysConfig {
    #[serde(default = "default_toggle_hotkey")]
    toggle_hotkey: String,
    #[serde(default = "default_capture_hotkey")]
    capture_hotkey: String,
    #[serde(default = "default_selection_hotkey")]
    selection_hotkey: String,
    #[serde(default = "default_selection_popover_enabled")]
    selection_popover_enabled: bool,
}

fn default_toggle_hotkey() -> String {
    "Alt+Space".to_string()
}

fn default_capture_hotkey() -> String {
    "Alt+S".to_string()
}

fn default_selection_hotkey() -> String {
    "Alt+Q".to_string()
}

fn default_selection_popover_enabled() -> bool {
    true
}

impl Default for RuntimeHotkeysConfig {
    fn default() -> Self {
        Self {
            toggle_hotkey: default_toggle_hotkey(),
            capture_hotkey: default_capture_hotkey(),
            selection_hotkey: default_selection_hotkey(),
            selection_popover_enabled: default_selection_popover_enabled(),
        }
    }
}

fn runtime_hotkeys_config_path(app: &AppHandle) -> std::path::PathBuf {
    let base = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("gemini-companion"));
    let _ = std::fs::create_dir_all(&base);
    base.join("runtime_hotkeys.json")
}

fn load_runtime_hotkeys_config(app: &AppHandle) -> RuntimeHotkeysConfig {
    let path = runtime_hotkeys_config_path(app);
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<RuntimeHotkeysConfig>(&raw) {
            return cfg;
        }
    }
    RuntimeHotkeysConfig::default()
}

fn save_runtime_hotkeys_config(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let _bind_guard = state
        .hotkey_bind_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let (toggle_hotkey, capture_hotkey, selection_hotkey) = state
        .active_hotkeys
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| {
            (
                default_toggle_hotkey(),
                default_capture_hotkey(),
                default_selection_hotkey(),
            )
        });
    let selection_popover_enabled = state.selection_popover_enabled.load(Ordering::SeqCst);
    let cfg = RuntimeHotkeysConfig {
        toggle_hotkey,
        capture_hotkey,
        selection_hotkey,
        selection_popover_enabled,
    };
    if let Ok(json) = serde_json::to_string_pretty(&cfg) {
        let _ = std::fs::write(runtime_hotkeys_config_path(app), json);
    }
}

fn prepare_and_reveal_companion_for_selection(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let is_expanded = app
        .try_state::<AppState>()
        .and_then(|st| st.is_expanded.lock().ok().map(|g| *g))
        .unwrap_or(false);
    if !is_expanded {
        let star_logical = app
            .try_state::<AppState>()
            .and_then(|st| st.star_box_logical.lock().ok().map(|g| *g))
            .unwrap_or(56.0);
        let _ = prepare_star_expand_internal(app, star_logical, None, None);
    }

    let comp = app.get_webview_window("companion")?;
    let _ = comp.show();
    let _ = comp.unminimize();
    #[cfg(windows)]
    if let Ok(raw_hwnd) = comp.hwnd() {
        use ::windows::Win32::Foundation::HWND;
        use ::windows::Win32::UI::WindowsAndMessaging::{
            SetForegroundWindow, ShowWindow, SW_SHOWNA,
        };
        unsafe {
            let hwnd = HWND(raw_hwnd.0);
            let _ = ShowWindow(hwnd, SW_SHOWNA);
            let _ = SetForegroundWindow(hwnd);
        }
    }
    let _ = comp.set_focus();
    Some(comp)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyBindReport {
    pub toggle: HotkeySlotStatus,
    pub capture: HotkeySlotStatus,
    pub selection: HotkeySlotStatus,
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err("Blocked unsupported URL scheme".into());
    }

    #[cfg(windows)]
    {
        use ::windows::core::{w, HSTRING};
        use ::windows::Win32::Foundation::HWND;
        use ::windows::Win32::UI::Shell::ShellExecuteW;
        use ::windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let target = HSTRING::from(trimmed);
        let rc = unsafe {
            ShellExecuteW(
                Some(HWND::default()),
                w!("open"),
                &target,
                None,
                None,
                SW_SHOWNORMAL,
            )
        };
        if (rc.0 as isize) <= 32 {
            return Err(format!("ShellExecuteW failed with code {}", rc.0 as isize));
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        Err("External browser launch is only implemented for Windows".into())
    }
}

#[tauri::command]
fn prepare_star_expand(
    app: AppHandle,
    star_box_logical: f64,
    bar_height_logical: Option<f64>,
    preferred_drawer_height_logical: Option<f64>,
) -> Result<StarExpandPrepPayload, String> {
    let (expand_direction, expand_horizontal) = prepare_star_expand_internal(
        &app,
        star_box_logical,
        bar_height_logical,
        preferred_drawer_height_logical,
    )?;
    Ok(StarExpandPrepPayload {
        expand_direction,
        expand_horizontal,
        has_image: false,
        hash: String::new(),
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn sync_companion_layout(
    app: AppHandle,
    expanded: bool,
    logical_width: f64,
    logical_height: f64,
    star_box_logical: f64,
    edge_auto_hide: bool,
    cursor_target_logical: Option<(f64, f64)>,
    bar_height_logical: Option<f64>,
    preferred_drawer_height_logical: Option<f64>,
    is_collapsed_menu: Option<bool>,
    logo_offsets_logical: Option<(f64, f64)>,
) -> Result<LayoutSyncResult, String> {
    sync_companion_window_bounds(
        &app,
        expanded,
        logical_width,
        logical_height,
        star_box_logical,
        edge_auto_hide,
        cursor_target_logical,
        bar_height_logical,
        preferred_drawer_height_logical,
        is_collapsed_menu,
        logo_offsets_logical,
    )
}

#[tauri::command]
fn snap_star_to_edge(app: AppHandle, edge_auto_hide: bool) -> Result<Option<String>, String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();
    Ok(apply_edge_dock_internal(&win, &state, edge_auto_hide))
}

#[tauri::command]
fn record_expanded_drag_end(app: AppHandle) -> Result<(), String> {
    update_anchor_from_expanded_drag(&app)
}

#[tauri::command]
fn begin_window_drag(app: AppHandle) -> Result<(), String> {
    begin_window_drag_internal(&app)
}

#[tauri::command]
fn update_window_drag(app: AppHandle) -> Result<DragUpdateResult, String> {
    update_window_drag_internal(&app)
}

#[tauri::command]
fn end_window_drag(
    app: AppHandle,
    is_expanded: bool,
    edge_auto_hide: bool,
) -> Result<Option<String>, String> {
    end_window_drag_internal(&app, is_expanded, edge_auto_hide)
}

#[tauri::command]
fn hide_companion_to_tray(app: AppHandle) -> Result<(), String> {
    let _ = hide_selection_popover_internal(&app);
    if let Some(comp) = app.get_webview_window("companion") {
        let _ = comp.hide();
    }
    Ok(())
}

#[tauri::command]
fn quit_application(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn get_clipboard_text() -> Option<String> {
    read_clipboard_text()
}

#[tauri::command]
async fn start_screenshot(app: AppHandle, quick_send: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || trigger_region_screenshot(app, quick_send))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn reveal_capture_window(app: AppHandle) -> Result<(), String> {
    reveal_capture_window_internal(&app)
}

#[tauri::command]
fn get_latest_screenshot(app: AppHandle) -> Result<Option<CapturedScreenData>, String> {
    let state = app.state::<AppState>();
    let guard = state
        .latest_screenshot
        .lock()
        .map_err(|_| "Lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn finish_screenshot(
    app: AppHandle,
    image_data_url: String,
    action: String,
    prompt_text: Option<String>,
) -> Result<(), String> {
    let _ = clear_capture_session(&app);
    touch_and_wake_gemini_web(&app);
    if let Some(comp) = app.get_webview_window("companion") {
        let _ = comp.show();
        let _ = comp.set_focus();
        let _ = comp.emit(
            "screenshot-captured",
            ScreenshotResultPayload {
                image_data_url,
                action,
                prompt_text,
            },
        );
    }
    Ok(())
}

#[tauri::command]
fn cancel_screenshot(app: AppHandle) -> Result<(), String> {
    let was_visible = clear_capture_session(&app);
    if was_visible {
        if let Some(comp) = app.get_webview_window("companion") {
            let _ = comp.show();
            let _ = comp.set_focus();
        }
    }
    Ok(())
}

#[tauri::command]
fn copy_image_data_url_to_clipboard(image_data_url: String) -> Result<(), String> {
    copy_image_data_url_to_clipboard_internal(&image_data_url)
}

#[tauri::command]
fn copy_plain_text_to_clipboard(text: String) -> Result<(), String> {
    copy_plain_text_to_clipboard_internal(&text)
}

#[cfg(windows)]
fn resolve_dialog_owner_hwnd(app: &AppHandle) -> Option<isize> {
    if let Some(cap) = app.get_webview_window("capture") {
        if cap.is_visible().unwrap_or(false) {
            if let Ok(hwnd) = cap.hwnd() {
                return Some(hwnd.0 as isize);
            }
        }
    }
    if let Some(comp) = app.get_webview_window("companion") {
        if comp.is_visible().unwrap_or(false) {
            if let Ok(hwnd) = comp.hwnd() {
                return Some(hwnd.0 as isize);
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn resolve_dialog_owner_hwnd(_app: &AppHandle) -> Option<isize> {
    None
}

#[tauri::command]
async fn save_image_data_url(
    app: AppHandle,
    image_data_url: String,
) -> Result<Option<String>, String> {
    let owner_hwnd = resolve_dialog_owner_hwnd(&app);
    tauri::async_runtime::spawn_blocking(move || {
        save_image_data_url_dialog(owner_hwnd, &image_data_url)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn save_text_file(
    app: AppHandle,
    default_filename: String,
    content: String,
) -> Result<Option<String>, String> {
    let owner_hwnd = resolve_dialog_owner_hwnd(&app);
    tauri::async_runtime::spawn_blocking(move || {
        save_text_file_dialog(owner_hwnd, &default_filename, &content)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn ocr_image_data_url(image_data_url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || ocr::recognize_image_data_url(&image_data_url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_selection_popover_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    state
        .selection_popover_enabled
        .store(enabled, Ordering::SeqCst);
    save_runtime_hotkeys_config(&app);
    if !enabled {
        let _ = hide_selection_popover_internal(&app);
    }
    Ok(())
}

#[tauri::command]
fn get_pending_selection_text(app: AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let guard = state
        .pending_selection_text
        .lock()
        .map_err(|_| "Selection state lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
fn get_pending_rich_selection(
    app: AppHandle,
) -> Result<Option<crate::uia::RichSelectionData>, String> {
    let state = app.state::<AppState>();
    let guard = state
        .pending_rich_selection
        .lock()
        .map_err(|_| "Rich selection lock poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
async fn trigger_selection_capture(
    app: AppHandle,
) -> Result<Option<crate::uia::RichSelectionData>, String> {
    let h = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let grabbed = grab_selected_screen_rich(&h)?;
        if grabbed.text.trim().is_empty() {
            return None;
        }
        if let Some(st) = h.try_state::<AppState>() {
            if let Ok(mut guard) = st.pending_selection_text.lock() {
                *guard = Some(grabbed.text.clone());
            }
            if let Ok(mut rguard) = st.pending_rich_selection.lock() {
                *rguard = Some(grabbed.clone());
            }
        }
        let use_popover = h
            .try_state::<AppState>()
            .map(|st| st.selection_popover_enabled.load(Ordering::SeqCst))
            .unwrap_or(true);
        if use_popover {
            let _ = show_selection_popover_internal(&h, grabbed.clone());
        } else {
            let _ = hide_selection_popover_internal(&h);
            touch_and_wake_gemini_web(&h);
            if let Some(comp) = prepare_and_reveal_companion_for_selection(&h) {
                let _ = comp.emit("selection-grabbed", grabbed.clone());
            }
        }
        Some(grabbed)
    })
    .await
    .map_err(|e| format!("Selection capture worker error: {e}"))
}

#[tauri::command]
fn trigger_selection_action(app: AppHandle, text: String, action: String) -> Result<(), String> {
    let _ = hide_selection_popover_internal(&app);
    let state = app.state::<AppState>();
    let rich_opt = state
        .pending_rich_selection
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|r| r.text == text || r.text.trim() == text.trim());

    let effective_text = rich_opt
        .as_ref()
        .map(|r| r.text.clone())
        .unwrap_or_else(|| text.clone());

    let (prefix_context, suffix_context, surrounding_context, source_title, source_process, source_hwnd) =
        if let Some(r) = rich_opt.clone() {
            (
                r.prefix_context,
                r.suffix_context,
                r.surrounding_context,
                r.source_title,
                r.source_process,
                r.source_hwnd,
            )
        } else {
            (None, None, None, None, None, 0)
        };

    if action == "collect" {
        if let Some(comp) = app.get_webview_window("companion") {
            let snippet = rich_opt.unwrap_or_else(|| crate::uia::RichSelectionData {
                text: effective_text,
                prefix_context: None,
                suffix_context: None,
                surrounding_context: None,
                source_title: None,
                source_process: None,
                source_hwnd: 0,
            });
            let _ = comp.emit("selection-snippet-collected", snippet);
        }
        return Ok(());
    }

    touch_and_wake_gemini_web(&app);
    if let Some(comp) = prepare_and_reveal_companion_for_selection(&app) {
        let _ = comp.emit(
            "selection-action-triggered",
            SelectionActionTriggeredPayload {
                text: effective_text,
                action,
                prefix_context,
                suffix_context,
                surrounding_context,
                source_title,
                source_process,
                source_hwnd,
            },
        );
    }
    Ok(())
}

#[tauri::command]
async fn replace_text_in_source_window(hwnd: isize, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        paste_text_to_hwnd_preserving_clipboard(hwnd, &text)
    })
    .await
    .map_err(|e| format!("Paste worker join error: {e}"))?
}

#[tauri::command]
async fn grab_active_window_context() -> Result<ActiveWindowCapturePayload, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let win_ctx = crate::uia::grab_top_external_window_context()
            .ok_or_else(|| "未检测到可用的前台应用窗口".to_string())?;
        let text_len = win_ctx
            .visible_text
            .as_ref()
            .map(|s| s.chars().count())
            .unwrap_or(0);
        let screenshot_data_url = if text_len < 24 {
            if let Some((rx, ry, rw, rh)) = win_ctx.rect {
                crate::capture::capture_rect_png_data_url(rx, ry, rw, rh).ok()
            } else {
                None
            }
        } else {
            None
        };
        Ok(ActiveWindowCapturePayload {
            hwnd: win_ctx.hwnd,
            title: win_ctx.title,
            process_name: win_ctx.process_name,
            visible_text: win_ctx.visible_text,
            screenshot_data_url,
        })
    })
    .await
    .map_err(|e| format!("Window context worker error: {e}"))?
}

#[tauri::command]
fn hide_selection_popover(app: AppHandle) -> Result<(), String> {
    hide_selection_popover_internal(&app)
}

#[tauri::command]
fn set_selection_popover_expanded(app: AppHandle, expanded: bool) -> Result<(), String> {
    resize_selection_popover_internal(&app, expanded)
}

#[tauri::command]
fn create_pin_window(
    app: AppHandle,
    image_data_url: String,
    width: f64,
    height: f64,
    x: Option<i32>,
    y: Option<i32>,
) -> Result<String, String> {
    create_pin_window_internal(&app, image_data_url, width, height, x, y)
}

#[tauri::command]
fn get_pin_image(app: AppHandle, pin_id: String) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let guard = state
        .pin_images
        .lock()
        .map_err(|_| "Pin state lock poisoned".to_string())?;
    Ok(guard.get(&pin_id).cloned())
}

#[tauri::command]
fn close_pin_window(app: AppHandle, pin_id: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    if let Ok(mut map) = state.pin_images.lock() {
        map.remove(&pin_id);
    }
    if let Some(win) = app.get_webview_window(&pin_id) {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
fn ask_pin_image(app: AppHandle, pin_id: String) -> Result<(), String> {
    let image_opt = {
        let state = app.state::<AppState>();
        state
            .pin_images
            .lock()
            .ok()
            .and_then(|map| map.get(&pin_id).cloned())
    };
    let Some(image_data_url) = image_opt else {
        return Err("Pinned image no longer exists".into());
    };

    touch_and_wake_gemini_web(&app);
    let is_expanded = app
        .try_state::<AppState>()
        .and_then(|st| st.is_expanded.lock().ok().map(|g| *g))
        .unwrap_or(false);
    if !is_expanded {
        let star_logical = app
            .try_state::<AppState>()
            .and_then(|st| st.star_box_logical.lock().ok().map(|g| *g))
            .unwrap_or(56.0);
        let _ = prepare_star_expand_internal(&app, star_logical, None, None);
    }
    if let Some(comp) = app.get_webview_window("companion") {
        let _ = comp.show();
        let _ = comp.set_focus();
        let _ = comp.emit(
            "screenshot-captured",
            ScreenshotResultPayload {
                image_data_url,
                action: "attach".to_string(),
                prompt_text: None,
            },
        );
    }
    Ok(())
}

#[tauri::command]
fn check_clipboard_image() -> ClipboardImageStatus {
    inspect_clipboard_image()
}

#[tauri::command]
fn get_clipboard_image_data_url() -> Result<String, String> {
    read_clipboard_image_data_url()
}

#[tauri::command]
fn gemini_set_login_window_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let win = app
        .get_webview_window("gemini-web")
        .ok_or_else(|| "Gemini web session window not initialized".to_string())?;
    let state = app.state::<AppState>();
    state.gemini_window_visible.store(visible, Ordering::SeqCst);
    if visible {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    } else {
        let _ = win.hide();
    }
    let _ = app.emit("gemini-login-window-visibility", visible);
    Ok(())
}

#[tauri::command]
fn gemini_reload_session(app: AppHandle, logout: bool) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let win = app
        .get_webview_window("gemini-web")
        .ok_or_else(|| "Gemini web session window missing".to_string())?;
    let state = app.state::<AppState>();
    if logout {
        win.eval("window.location.href = 'https://accounts.google.com/Logout?continue=https://gemini.google.com/app';")
            .map_err(|e| e.to_string())?;
        state.gemini_window_visible.store(true, Ordering::SeqCst);
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("gemini-login-window-visibility", true);
    } else {
        win.eval("window.location.href = 'https://gemini.google.com/app';")
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn is_allowed_gemini_session_url(raw: &str) -> Result<tauri::Url, String> {
    let parsed =
        tauri::Url::parse(raw.trim()).map_err(|_| "Unsupported Gemini session URL".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Only https:// Gemini session URLs are allowed".to_string());
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let allowed = host == "gemini.google.com"
        || host.ends_with(".gemini.google.com")
        || host == "notebook.google.com"
        || host.ends_with(".notebook.google.com")
        || host == "notebooklm.google.com"
        || host.ends_with(".notebooklm.google.com");
    if !allowed {
        return Err("Blocked untrusted host for Gemini session window".to_string());
    }
    Ok(parsed)
}

fn is_unbridged_auth_or_error_url(cur_url: &tauri::Url) -> bool {
    let full = cur_url.as_str().to_ascii_lowercase();
    if full.starts_with("chrome-error://") || cur_url.scheme().eq_ignore_ascii_case("chrome-error")
    {
        return true;
    }
    let host = cur_url.host_str().unwrap_or("").to_ascii_lowercase();
    let path = cur_url.path().to_ascii_lowercase();
    host.contains("accounts.google.")
        || host.contains("consent.google.")
        || host.contains("gds.google.")
        || host.contains("myaccount.google.")
        || path == "/sorry"
        || path.starts_with("/sorry/")
}

#[tauri::command]
fn gemini_send_prompt(app: AppHandle, payload_json: String) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let parsed: serde_json::Value =
        serde_json::from_str(&payload_json).map_err(|e| format!("Invalid prompt JSON: {e}"))?;
    let req_id = parsed
        .get("requestId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let win = app
        .get_webview_window("gemini-web")
        .ok_or_else(|| "Gemini web session window missing".to_string())?;

    if let Ok(cur_url) = win.url() {
        if is_unbridged_auth_or_error_url(&cur_url) {
            let _ = app.emit(
                "gemini-auth-state",
                GeminiAuthStatePayload {
                    ready: true,
                    logged_in: false,
                    has_guest_composer: false,
                    current_model: String::new(),
                    is_notebook_mode: false,
                    url: cur_url.to_string(),
                },
            );
            let state = app.state::<AppState>();
            state.gemini_is_generating.store(false, Ordering::SeqCst);
            state.gemini_window_visible.store(true, Ordering::SeqCst);
            let _ = win.show();
            let _ = win.unminimize();
            let _ = win.set_focus();
            let _ = app.emit("gemini-login-window-visibility", true);
            if !req_id.is_empty() {
                let is_net_err = cur_url
                    .as_str()
                    .to_ascii_lowercase()
                    .starts_with("chrome-error://")
                    || cur_url.scheme().eq_ignore_ascii_case("chrome-error");
                let msg = if is_net_err {
                    "网页连接异常，请在弹出的会话窗口中检查网络并刷新重试。".to_string()
                } else {
                    "请先在弹出的网页窗口中登录或完成 Google 账号验证。".to_string()
                };
                let _ = app.emit(
                    "gemini-stream-event",
                    AuthRequiredStreamEvent {
                        request_id: req_id,
                        event_type: "auth-required",
                        message: msg,
                    },
                );
            }
            return Ok(());
        }
    }

    let state = app.state::<AppState>();
    state.gemini_is_generating.store(true, Ordering::SeqCst);

    let js = format!(
        "if (window.__GEMINI_COMPANION_BRIDGE__) {{ window.__GEMINI_COMPANION_BRIDGE__.sendPrompt({}); }}",
        payload_json
    );
    win.eval(&js).map_err(|e| e.to_string())
}

#[tauri::command]
fn gemini_stop_generation(app: AppHandle) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let state = app.state::<AppState>();
    state.gemini_is_generating.store(false, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let _ = win.eval("window.__GEMINI_COMPANION_BRIDGE__?.stopGeneration();");
    }
    Ok(())
}

#[tauri::command]
fn gemini_new_chat(app: AppHandle) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let _ = win.eval("window.__GEMINI_COMPANION_BRIDGE__?.newChat();");
    }
    Ok(())
}

#[tauri::command]
fn gemini_set_temporary_chat(app: AppHandle, enabled: bool) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let flag = if enabled { "true" } else { "false" };
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.setTemporaryChat?.({flag});");
        let _ = win.eval(&js);
    }
    Ok(())
}

#[tauri::command]
fn gemini_switch_model(app: AppHandle, model_target: String) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let escaped = serde_json::to_string(&model_target).unwrap_or_else(|_| "\"\"".into());
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.switchModel({escaped});");
        let _ = win.eval(&js);
    }
    Ok(())
}

#[tauri::command]
fn gemini_set_thinking_level(app: AppHandle, level: String) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let escaped = serde_json::to_string(&level).unwrap_or_else(|_| "\"\"".into());
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.setThinkingLevel({escaped});");
        let _ = win.eval(&js);
    }
    Ok(())
}

#[tauri::command]
fn gemini_discover_models(app: AppHandle) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let _ = win.eval("window.__GEMINI_COMPANION_BRIDGE__?.discoverModels();");
    }
    Ok(())
}

#[tauri::command]
fn gemini_sync_sidebar(app: AppHandle) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let _ = win.eval("window.__GEMINI_COMPANION_BRIDGE__?.syncSidebar();");
    }
    Ok(())
}

#[tauri::command]
fn gemini_open_workspace_item(app: AppHandle, item_json: String) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let _: serde_json::Value =
        serde_json::from_str(&item_json).map_err(|e| format!("Invalid item JSON: {e}"))?;
    if let Some(win) = app.get_webview_window("gemini-web") {
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.openWorkspaceItem({item_json});");
        let _ = win.eval(&js);
    }
    Ok(())
}

#[tauri::command]
fn gemini_open_url(app: AppHandle, url: String) -> Result<(), String> {
    let validated = is_allowed_gemini_session_url(&url)?;
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let escaped = serde_json::to_string(validated.as_str()).map_err(|e| e.to_string())?;
        let js = format!(
            "if (window.__GEMINI_COMPANION_BRIDGE__?.openUrl) {{ window.__GEMINI_COMPANION_BRIDGE__.openUrl({escaped}); }} else {{ window.location.href = {escaped}; }}"
        );
        win.eval(&js).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn gemini_open_gem(app: AppHandle, gem_json: String) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    let _: serde_json::Value =
        serde_json::from_str(&gem_json).map_err(|e| format!("Invalid gem JSON: {e}"))?;
    if let Some(win) = app.get_webview_window("gemini-web") {
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.openGem?.({gem_json});");
        win.eval(&js).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn gemini_speak_text(app: AppHandle, text: String, stop: bool) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        let escaped = serde_json::to_string(&text).unwrap_or_else(|_| "\"\"".into());
        let js = format!("window.__GEMINI_COMPANION_BRIDGE__?.speakText?.({escaped}, {stop});");
        win.eval(&js).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_gemini_generating_state(app: AppHandle, generating: bool) -> Result<(), String> {
    if generating {
        touch_and_wake_gemini_web(&app);
    }
    let state = app.state::<AppState>();
    state
        .gemini_is_generating
        .store(generating, Ordering::SeqCst);
    state
        .last_gemini_activity_ms
        .store(now_epoch_ms(), Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn gemini_probe_status(app: AppHandle) -> Result<(), String> {
    touch_and_wake_gemini_web(&app);
    if let Some(win) = app.get_webview_window("gemini-web") {
        if let Ok(cur_url) = win.url() {
            if is_unbridged_auth_or_error_url(&cur_url) {
                let _ = app.emit(
                    "gemini-auth-state",
                    GeminiAuthStatePayload {
                        ready: true,
                        logged_in: false,
                        has_guest_composer: false,
                        current_model: String::new(),
                        is_notebook_mode: false,
                        url: cur_url.to_string(),
                    },
                );
                return Ok(());
            }
        }
        let _ = win.eval("window.__GEMINI_COMPANION_BRIDGE__?.reportStatus();");
    }
    Ok(())
}

#[tauri::command]
fn update_global_hotkeys(
    app: AppHandle,
    toggle_hotkey: String,
    capture_hotkey: String,
    selection_hotkey: String,
) -> Result<HotkeyBindReport, String> {
    let report = bind_shortcuts(&app, &toggle_hotkey, &capture_hotkey, &selection_hotkey)?;
    save_runtime_hotkeys_config(&app);
    Ok(report)
}

#[tauri::command]
fn set_hotkeys_suspended(
    app: AppHandle,
    suspended: bool,
) -> Result<Option<HotkeyBindReport>, String> {
    let state = app.state::<AppState>();
    if suspended {
        let _bind_guard = state
            .hotkey_bind_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let prev = state.active_hotkeys.lock().ok().map(|g| g.clone());
        let gs = app.global_shortcut();
        if let Some((old_t, old_c, old_s)) = prev {
            for old in [old_t, old_c, old_s] {
                let trimmed = old.trim();
                if !trimmed.is_empty() {
                    let _ = gs.unregister(trimmed);
                }
            }
        }
        let _ = gs.unregister_all();
        Ok(None)
    } else {
        let (t, c, s) = state
            .active_hotkeys
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| {
                (
                    default_toggle_hotkey(),
                    default_capture_hotkey(),
                    default_selection_hotkey(),
                )
            });
        bind_shortcuts(&app, &t, &c, &s).map(Some)
    }
}

fn normalize_hotkey_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut mods: Vec<&'static str> = Vec::new();
    let mut keys: Vec<String> = Vec::new();
    for part in trimmed.split('+') {
        let tok = part.trim().to_ascii_lowercase();
        if tok.is_empty() {
            continue;
        }
        match tok.as_str() {
            "ctrl" | "control" | "cmdorctrl" | "commandorcontrol" => {
                if !mods.contains(&"ctrl") {
                    mods.push("ctrl");
                }
            }
            "alt" | "option" => {
                if !mods.contains(&"alt") {
                    mods.push("alt");
                }
            }
            "shift" => {
                if !mods.contains(&"shift") {
                    mods.push("shift");
                }
            }
            "super" | "meta" | "win" | "command" | "cmd" => {
                if !mods.contains(&"super") {
                    mods.push("super");
                }
            }
            _ => keys.push(tok),
        }
    }
    mods.sort_unstable();
    let mut out: Vec<String> = mods.into_iter().map(String::from).collect();
    out.extend(keys);
    out.join("+")
}

fn classify_shortcut_error(err_str: &str) -> String {
    let lower = err_str.to_ascii_lowercase();
    if lower.contains("already registered")
        || lower.contains("hot key is already registered")
        || lower.contains("register")
        || lower.contains("1409")
    {
        "已被系统或其他程序占用".to_string()
    } else if lower.contains("parse")
        || lower.contains("invalid")
        || lower.contains("unrecognized")
    {
        "按键组合格式不受支持".to_string()
    } else {
        format!("注册冲突 ({err_str})")
    }
}

fn bind_shortcuts(
    app: &AppHandle,
    toggle_hotkey: &str,
    capture_hotkey: &str,
    selection_hotkey: &str,
) -> Result<HotkeyBindReport, String> {
    let t_trim = toggle_hotkey.trim().to_string();
    let c_trim = capture_hotkey.trim().to_string();
    let s_trim = selection_hotkey.trim().to_string();

    let state = app.state::<AppState>();
    let _bind_guard = state
        .hotkey_bind_lock
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let prev_hotkeys = if let Ok(mut guard) = state.active_hotkeys.lock() {
        let old = guard.clone();
        *guard = (t_trim.clone(), c_trim.clone(), s_trim.clone());
        Some(old)
    } else {
        None
    };

    let gs = app.global_shortcut();
    let norm_t = normalize_hotkey_key(&t_trim);
    let norm_c = normalize_hotkey_key(&c_trim);
    let norm_s = normalize_hotkey_key(&s_trim);

    let dup_t = !norm_t.is_empty() && (norm_t == norm_c || norm_t == norm_s);
    let dup_c = !norm_c.is_empty() && (norm_c == norm_t || norm_c == norm_s);
    let dup_s = !norm_s.is_empty() && (norm_s == norm_t || norm_s == norm_c);

    let any_configured = !t_trim.is_empty() || !c_trim.is_empty() || !s_trim.is_empty();
    let same_as_prev = prev_hotkeys
        .as_ref()
        .map(|(ot, oc, os)| {
            normalize_hotkey_key(ot) == norm_t
                && normalize_hotkey_key(oc) == norm_c
                && normalize_hotkey_key(os) == norm_s
        })
        .unwrap_or(false);
    let all_already_registered = [&t_trim, &c_trim, &s_trim]
        .iter()
        .all(|s| s.is_empty() || gs.is_registered(s.as_str()));

    if any_configured && same_as_prev && !dup_t && !dup_c && !dup_s && all_already_registered {
        let ok_or_disabled = |s: String| {
            if s.is_empty() {
                HotkeySlotStatus {
                    shortcut: s,
                    status: "disabled".to_string(),
                    message: None,
                }
            } else {
                HotkeySlotStatus {
                    shortcut: s,
                    status: "ok".to_string(),
                    message: None,
                }
            }
        };
        return Ok(HotkeyBindReport {
            toggle: ok_or_disabled(t_trim),
            capture: ok_or_disabled(c_trim),
            selection: ok_or_disabled(s_trim),
        });
    }

    if let Some((old_t, old_c, old_s)) = prev_hotkeys {
        for old in [old_t, old_c, old_s] {
            let trimmed_old = old.trim();
            if !trimmed_old.is_empty() {
                let _ = gs.unregister(trimmed_old);
            }
        }
    }
    for incoming in [&t_trim, &c_trim, &s_trim] {
        if !incoming.is_empty() {
            let _ = gs.unregister(incoming.as_str());
        }
    }
    let _ = gs.unregister_all();

    let toggle_status = if t_trim.is_empty() {
        HotkeySlotStatus {
            shortcut: t_trim,
            status: "disabled".to_string(),
            message: None,
        }
    } else if dup_t {
        HotkeySlotStatus {
            shortcut: t_trim,
            status: "conflict".to_string(),
            message: Some("与软件内其他功能热键重复".to_string()),
        }
    } else {
        let app_handle = app.clone();
        match gs.on_shortcut(t_trim.as_str(), move |_app, _scut, event| {
            if event.state == ShortcutState::Pressed {
                let _ = hide_selection_popover_internal(&app_handle);
                touch_and_wake_gemini_web(&app_handle);
                if let Some(comp) = app_handle.get_webview_window("companion") {
                    let was_hidden = !comp.is_visible().unwrap_or(false);
                    let _ = comp.show();
                    let _ = comp.set_focus();
                    let _ = comp.emit("hotkey-toggle-companion", HotkeyTogglePayload { was_hidden });
                }
            }
        }) {
            Ok(()) => HotkeySlotStatus {
                shortcut: t_trim,
                status: "ok".to_string(),
                message: None,
            },
            Err(e) => HotkeySlotStatus {
                shortcut: t_trim,
                status: "conflict".to_string(),
                message: Some(classify_shortcut_error(&e.to_string())),
            },
        }
    };

    let capture_status = if c_trim.is_empty() {
        HotkeySlotStatus {
            shortcut: c_trim,
            status: "disabled".to_string(),
            message: None,
        }
    } else if dup_c {
        HotkeySlotStatus {
            shortcut: c_trim,
            status: "conflict".to_string(),
            message: Some("与软件内其他功能热键重复".to_string()),
        }
    } else {
        let app_handle = app.clone();
        match gs.on_shortcut(c_trim.as_str(), move |_app, _scut, event| {
            if event.state == ShortcutState::Pressed {
                let h = app_handle.clone();
                std::thread::spawn(move || {
                    let _ = trigger_region_screenshot(h, false);
                });
            }
        }) {
            Ok(()) => HotkeySlotStatus {
                shortcut: c_trim,
                status: "ok".to_string(),
                message: None,
            },
            Err(e) => HotkeySlotStatus {
                shortcut: c_trim,
                status: "conflict".to_string(),
                message: Some(classify_shortcut_error(&e.to_string())),
            },
        }
    };

    let selection_status = if s_trim.is_empty() {
        HotkeySlotStatus {
            shortcut: s_trim,
            status: "disabled".to_string(),
            message: None,
        }
    } else if dup_s {
        HotkeySlotStatus {
            shortcut: s_trim,
            status: "conflict".to_string(),
            message: Some("与软件内其他功能热键重复".to_string()),
        }
    } else {
        let app_handle = app.clone();
        match gs.on_shortcut(s_trim.as_str(), move |_app, _scut, event| {
            if event.state == ShortcutState::Pressed {
                let h = app_handle.clone();
                std::thread::spawn(move || {
                    let Some(grabbed) = grab_selected_screen_rich(&h) else {
                        return;
                    };
                    if grabbed.text.trim().is_empty() {
                        return;
                    }

                    let use_popover = h
                        .try_state::<AppState>()
                        .map(|st| st.selection_popover_enabled.load(Ordering::SeqCst))
                        .unwrap_or(true);

                    if use_popover {
                        let _ = show_selection_popover_internal(&h, grabbed);
                    } else {
                        let _ = hide_selection_popover_internal(&h);
                        touch_and_wake_gemini_web(&h);
                        if let Some(comp) = prepare_and_reveal_companion_for_selection(&h) {
                            let _ = comp.emit("selection-grabbed", grabbed);
                        }
                    }
                });
            }
        }) {
            Ok(()) => HotkeySlotStatus {
                shortcut: s_trim,
                status: "ok".to_string(),
                message: None,
            },
            Err(e) => HotkeySlotStatus {
                shortcut: s_trim,
                status: "conflict".to_string(),
                message: Some(classify_shortcut_error(&e.to_string())),
            },
        }
    };

    Ok(HotkeyBindReport {
        toggle: toggle_status,
        capture: capture_status,
        selection: selection_status,
    })
}

fn setup_system_tray(app: &AppHandle) -> tauri::Result<()> {
    let item_toggle = MenuItem::with_id(app, "toggle", "展开 / 折叠悬浮窗", true, None::<&str>)?;
    let item_capture = MenuItem::with_id(app, "capture", "区域截图提问", true, None::<&str>)?;
    let item_login = MenuItem::with_id(app, "login", "打开 Gemini 网页会话窗", true, None::<&str>)?;
    let item_reset_pos = MenuItem::with_id(app, "reset_pos", "重置悬浮球位置", true, None::<&str>)?;
    let item_quit = MenuItem::with_id(app, "quit", "退出 Gemini Companion", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &item_toggle,
            &item_capture,
            &item_login,
            &item_reset_pos,
            &item_quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Gemini Companion")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "toggle" => {
                touch_and_wake_gemini_web(app);
                if let Some(comp) = app.get_webview_window("companion") {
                    let was_hidden = !comp.is_visible().unwrap_or(false);
                    let _ = comp.show();
                    let _ = comp.set_focus();
                    let _ = comp.emit("hotkey-toggle-companion", HotkeyTogglePayload { was_hidden });
                }
            }
            "capture" => {
                let h = app.clone();
                std::thread::spawn(move || {
                    let _ = trigger_region_screenshot(h, false);
                });
            }
            "login" => {
                touch_and_wake_gemini_web(app);
                if let Some(st) = app.try_state::<AppState>() {
                    st.gemini_window_visible.store(true, Ordering::SeqCst);
                }
                if let Some(win) = app.get_webview_window("gemini-web") {
                    let _ = win.show();
                    let _ = win.set_focus();
                    let _ = app.emit("gemini-login-window-visibility", true);
                }
            }
            "reset_pos" => {
                if let Some(comp) = app.get_webview_window("companion") {
                    if let Ok(Some(mon)) = comp.primary_monitor() {
                        let wa = mon.work_area();
                        let scale = mon.scale_factor();
                        let star_logical = app
                            .try_state::<AppState>()
                            .and_then(|st| st.star_box_logical.lock().ok().map(|g| *g))
                            .unwrap_or(56.0);
                        let star_px = (star_logical * scale).round() as i32;
                        let margin_px = (18.0 * scale).round() as i32;
                        let x = wa.position.x + (wa.size.width as i32) - star_px - margin_px;
                        let y = wa.position.y + (wa.size.height as i32) / 3;
                        set_window_rect_atomic(
                            &comp,
                            x,
                            y,
                            star_px.max(36) as u32,
                            star_px.max(36) as u32,
                            false,
                            true,
                        );
                        if let Some(st) = app.try_state::<AppState>() {
                            if let Ok(mut guard) = st.anchor_star_pos.lock() {
                                *guard = Some((x, y));
                            }
                            if let Ok(mut ds) = st.docked_side.lock() {
                                *ds = None;
                            }
                            if let Ok(mut exp) = st.is_expanded.lock() {
                                *exp = false;
                            }
                        }
                    }
                    let _ = comp.show();
                    let _ = comp.emit("star-pos-reset", ());
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                touch_and_wake_gemini_web(app);
                if let Some(comp) = app.get_webview_window("companion") {
                    let was_hidden = !comp.is_visible().unwrap_or(false);
                    let _ = comp.show();
                    let _ = comp.set_focus();
                    let _ = comp.emit("hotkey-toggle-companion", HotkeyTogglePayload { was_hidden });
                }
            }
        });

    if let Ok(tray_icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/64x64.png")) {
        builder = builder.icon(tray_icon);
    } else if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg(windows)]
static SINGLE_INSTANCE_MUTEX_HANDLE: OnceLock<isize> = OnceLock::new();

#[cfg(windows)]
fn acquire_single_instance_or_signal_existing() -> Option<isize> {
    use ::windows::core::w;
    use ::windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use ::windows::Win32::System::Threading::{CreateEventW, CreateMutexW, SetEvent};
    use ::windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};

    unsafe {
        let mutex_res = CreateMutexW(
            None,
            false,
            w!("Local\\GeminiCompanion_SingleInstance_Mutex_v1"),
        );
        // Read GetLastError immediately after CreateMutexW before any subsequent Win32 call
        let already_exists = GetLastError() == ERROR_ALREADY_EXISTS;

        let event_res = CreateEventW(
            None,
            false,
            false,
            w!("Local\\GeminiCompanion_Wakeup_Event_v1"),
        );

        if already_exists {
            // Transfer foreground activation permission to the existing primary instance
            let _ = AllowSetForegroundWindow(ASFW_ANY);
            if let Ok(ev) = event_res {
                let _ = SetEvent(ev);
                let _ = CloseHandle(ev);
            }
            if let Ok(mtx) = mutex_res {
                let _ = CloseHandle(mtx);
            }
            return None;
        }

        if let Ok(mtx) = mutex_res {
            // Keep the primary instance mutex handle alive for the entire process lifetime
            let _ = SINGLE_INSTANCE_MUTEX_HANDLE.set(mtx.0 as isize);
        }

        event_res.ok().map(|ev| ev.0 as isize)
    }
}

#[cfg(not(windows))]
fn acquire_single_instance_or_signal_existing() -> Option<isize> {
    Some(0)
}

#[cfg(windows)]
fn spawn_single_instance_wakeup_listener(app: AppHandle, wakeup_event_raw: isize) {
    if wakeup_event_raw == 0 {
        return;
    }

    std::thread::spawn(move || {
        use ::windows::Win32::Foundation::{HANDLE, HWND, WAIT_OBJECT_0};
        use ::windows::Win32::System::Threading::{WaitForSingleObject, INFINITE};
        use ::windows::Win32::UI::WindowsAndMessaging::{
            SetForegroundWindow, ShowWindow, SW_RESTORE,
        };

        let event_handle = HANDLE(wakeup_event_raw as *mut _);
        loop {
            let wait_status = unsafe { WaitForSingleObject(event_handle, INFINITE) };
            if wait_status != WAIT_OBJECT_0 {
                std::thread::sleep(Duration::from_millis(250));
                continue;
            }

            touch_and_wake_gemini_web(&app);
            if let Some(comp) = app.get_webview_window("companion") {
                let was_hidden = !comp.is_visible().unwrap_or(false);
                let _ = comp.show();
                let _ = comp.unminimize();
                if let Ok(raw_hwnd) = comp.hwnd() {
                    unsafe {
                        let hwnd = HWND(raw_hwnd.0);
                        let _ = ShowWindow(hwnd, SW_RESTORE);
                        let _ = SetForegroundWindow(hwnd);
                    }
                }
                let _ = comp.set_focus();

                let is_expanded = app
                    .try_state::<AppState>()
                    .and_then(|st| st.is_expanded.lock().ok().map(|g| *g))
                    .unwrap_or(false);
                if !is_expanded || was_hidden {
                    let _ = comp.emit("hotkey-toggle-companion", HotkeyTogglePayload { was_hidden });
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn spawn_single_instance_wakeup_listener(_app: AppHandle, _wakeup_event_raw: isize) {}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let Some(wakeup_event_raw) = acquire_single_instance_or_signal_existing() else {
        // An instance is already running and has been signaled to wake up; exit immediately.
        std::process::exit(0);
    };

    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![]),
        ))
        .setup(move |app| {
            let handle = app.handle().clone();

            let handle_for_stash = handle.clone();
            app.listen("gemini-stash-pending-nav", move |event| {
                let payload_str = event.payload();
                if serde_json::from_str::<serde_json::Value>(payload_str).is_ok() {
                    if let Some(st) = handle_for_stash.try_state::<AppState>() {
                        if let Ok(mut guard) = st.pending_bridge_nav.lock() {
                            *guard = Some((now_epoch_ms(), payload_str.to_string()));
                        }
                    }
                }
            });

            let handle_for_ready = handle.clone();
            app.listen("gemini-bridge-ready", move |_event| {
                let pending = handle_for_ready.try_state::<AppState>().and_then(|st| {
                    st.pending_bridge_nav
                        .lock()
                        .ok()
                        .and_then(|mut guard| guard.take())
                });
                if let Some((ts, raw_json)) = pending {
                    if now_epoch_ms().saturating_sub(ts) < 60_000 {
                        if let Some(gemini_win) = handle_for_ready.get_webview_window("gemini-web")
                        {
                            let _ = gemini_win.eval(&format!(
                                "window.__GEMINI_COMPANION_BRIDGE__?.resumePendingNav({});",
                                raw_json
                            ));
                        }
                    }
                }
            });

            let saved_hotkeys = load_runtime_hotkeys_config(&handle);
            if let Some(st) = handle.try_state::<AppState>() {
                st.selection_popover_enabled
                    .store(saved_hotkeys.selection_popover_enabled, Ordering::SeqCst);
                if let Ok(mut guard) = st.active_hotkeys.lock() {
                    *guard = (
                        saved_hotkeys.toggle_hotkey.clone(),
                        saved_hotkeys.capture_hotkey.clone(),
                        saved_hotkeys.selection_hotkey.clone(),
                    );
                }
            }
            let _ = bind_shortcuts(
                &handle,
                &saved_hotkeys.toggle_hotkey,
                &saved_hotkeys.capture_hotkey,
                &saved_hotkeys.selection_hotkey,
            );
            create_initial_windows(&handle)?;
            setup_system_tray(&handle)?;
            spawn_single_instance_wakeup_listener(handle, wakeup_event_raw);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_external_url,
            prepare_star_expand,
            sync_companion_layout,
            snap_star_to_edge,
            record_expanded_drag_end,
            begin_window_drag,
            update_window_drag,
            end_window_drag,
            hide_companion_to_tray,
            quit_application,
            get_clipboard_text,
            start_screenshot,
            reveal_capture_window,
            get_latest_screenshot,
            finish_screenshot,
            cancel_screenshot,
            copy_image_data_url_to_clipboard,
            copy_plain_text_to_clipboard,
            save_image_data_url,
            save_text_file,
            ocr_image_data_url,
            set_selection_popover_enabled,
            get_pending_selection_text,
            get_pending_rich_selection,
            trigger_selection_capture,
            trigger_selection_action,
            replace_text_in_source_window,
            grab_active_window_context,
            hide_selection_popover,
            set_selection_popover_expanded,
            create_pin_window,
            get_pin_image,
            close_pin_window,
            ask_pin_image,
            check_clipboard_image,
            get_clipboard_image_data_url,
            gemini_set_login_window_visible,
            gemini_reload_session,
            gemini_send_prompt,
            gemini_stop_generation,
            gemini_new_chat,
            gemini_set_temporary_chat,
            gemini_switch_model,
            gemini_set_thinking_level,
            gemini_discover_models,
            gemini_sync_sidebar,
            gemini_open_workspace_item,
            gemini_open_url,
            gemini_open_gem,
            gemini_speak_text,
            set_gemini_generating_state,
            gemini_probe_status,
            update_global_hotkeys,
            set_hotkeys_suspended,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gemini Companion");
}
