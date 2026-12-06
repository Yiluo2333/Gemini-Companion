use crate::capture::{
    capture_rect_png_data_url, enumerate_monitor_window_rects, get_cursor_physical_pos,
    set_cursor_physical_pos, CapturedScreenData,
};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};

pub fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy)]
pub struct DragSessionOrigin {
    pub start_cursor: (i32, i32),
    pub start_win: (i32, i32),
    pub start_bar_y: i32,
    pub is_expanded: bool,
}

pub struct AtomicFlagResetGuard<'a>(pub &'a AtomicBool);

impl Drop for AtomicFlagResetGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub struct AppState {
    pub latest_screenshot: Mutex<Option<CapturedScreenData>>,
    pub capture_session_seq: AtomicU64,
    pub capture_trigger_in_flight: AtomicBool,
    pub selection_grab_in_flight: AtomicBool,
    pub companion_was_visible: AtomicBool,
    pub companion_capture_excluded: AtomicBool,
    pub anchor_star_pos: Mutex<Option<(i32, i32)>>,
    pub anchor_bar_pos: Mutex<Option<(i32, i32)>>,
    pub anchor_logo_center: Mutex<Option<(i32, i32)>>,
    pub logo_offsets_logical: Mutex<(f64, f64)>,
    pub current_expand_dir: Mutex<String>,
    pub bar_height_logical: Mutex<f64>,
    pub preferred_drawer_height_logical: Mutex<f64>,
    pub was_collapsed_menu: Mutex<bool>,
    pub expand_click_cursor: Mutex<Option<(i32, i32)>>,
    pub active_hotkeys: Mutex<(String, String, String)>,
    pub hotkey_bind_lock: Mutex<()>,
    pub is_expanded: Mutex<bool>,
    pub docked_side: Mutex<Option<String>>,
    pub star_box_logical: Mutex<f64>,
    pub expanded_logical_size: Mutex<(f64, f64)>,
    pub drag_origin: Mutex<Option<DragSessionOrigin>>,
    pub selection_popover_enabled: AtomicBool,
    pub selection_popover_visible: AtomicBool,
    pub selection_popover_shown_ms: AtomicU64,
    pub selection_popover_fg_hwnd: AtomicIsize,
    pub selection_popover_base_rect: Mutex<Option<(i32, i32, i32, i32, i32, i32)>>,
    pub pending_selection_text: Mutex<Option<String>>,
    pub pending_rich_selection: Mutex<Option<crate::uia::RichSelectionData>>,
    pub pin_images: Mutex<HashMap<String, String>>,
    pub pin_counter: AtomicU64,
    pub pending_bridge_nav: Mutex<Option<(u64, String)>>,
    pub gemini_wake_seq: AtomicU64,
    pub last_gemini_activity_ms: AtomicU64,
    pub gemini_is_generating: AtomicBool,
    pub gemini_is_suspended: AtomicBool,
    pub gemini_window_visible: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            latest_screenshot: Mutex::new(None),
            capture_session_seq: AtomicU64::new(0),
            capture_trigger_in_flight: AtomicBool::new(false),
            selection_grab_in_flight: AtomicBool::new(false),
            companion_was_visible: AtomicBool::new(true),
            companion_capture_excluded: AtomicBool::new(false),
            anchor_star_pos: Mutex::new(None),
            anchor_bar_pos: Mutex::new(None),
            anchor_logo_center: Mutex::new(None),
            logo_offsets_logical: Mutex::new((30.5, 29.0)),
            current_expand_dir: Mutex::new("up".to_string()),
            bar_height_logical: Mutex::new(82.0),
            preferred_drawer_height_logical: Mutex::new(428.0),
            was_collapsed_menu: Mutex::new(false),
            expand_click_cursor: Mutex::new(None),
            active_hotkeys: Mutex::new((
                "Alt+Space".to_string(),
                "Alt+S".to_string(),
                "Alt+Q".to_string(),
            )),
            hotkey_bind_lock: Mutex::new(()),
            is_expanded: Mutex::new(false),
            docked_side: Mutex::new(None),
            star_box_logical: Mutex::new(56.0),
            expanded_logical_size: Mutex::new((356.0, 82.0)),
            drag_origin: Mutex::new(None),
            selection_popover_enabled: AtomicBool::new(true),
            selection_popover_visible: AtomicBool::new(false),
            selection_popover_shown_ms: AtomicU64::new(0),
            selection_popover_fg_hwnd: AtomicIsize::new(0),
            selection_popover_base_rect: Mutex::new(None),
            pending_selection_text: Mutex::new(None),
            pending_rich_selection: Mutex::new(None),
            pin_images: Mutex::new(HashMap::new()),
            pin_counter: AtomicU64::new(0),
            pending_bridge_nav: Mutex::new(None),
            gemini_wake_seq: AtomicU64::new(0),
            last_gemini_activity_ms: AtomicU64::new(now_epoch_ms()),
            gemini_is_generating: AtomicBool::new(false),
            gemini_is_suspended: AtomicBool::new(false),
            gemini_window_visible: AtomicBool::new(false),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSyncResult {
    pub expand_direction: String,
    pub expand_horizontal: String,
    pub docked_side: Option<String>,
    pub star_offset_x: f64,
    pub star_offset_y: f64,
    pub effective_logical_height: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragUpdateResult {
    pub dist: u32,
    pub expand_direction: String,
    pub expand_horizontal: String,
    pub flipped: bool,
}

#[cfg(windows)]
pub fn apply_capture_exclusion(win: &WebviewWindow) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
    };

    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE).is_ok() }
    } else {
        false
    }
}

#[cfg(not(windows))]
pub fn apply_capture_exclusion(_win: &WebviewWindow) -> bool {
    false
}

#[cfg(windows)]
pub fn apply_noactivate_toolwindow_style(win: &WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let _ = SetWindowLongPtrW(
                hwnd,
                GWL_EXSTYLE,
                ex | (WS_EX_NOACTIVATE.0 as isize) | (WS_EX_TOOLWINDOW.0 as isize),
            );
        }
    }
}

#[cfg(not(windows))]
pub fn apply_noactivate_toolwindow_style(_win: &WebviewWindow) {}

#[cfg(windows)]
pub fn set_window_rect_atomic(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    no_activate: bool,
    show: bool,
) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOZORDER,
        SWP_SHOWWINDOW,
    };

    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0);
        let mut flags = SWP_NOOWNERZORDER;
        let insert_after = if show {
            flags |= SWP_SHOWWINDOW;
            Some(HWND_TOPMOST)
        } else {
            flags |= SWP_NOZORDER;
            None
        };
        if no_activate {
            flags |= SWP_NOACTIVATE;
        }
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                insert_after,
                x,
                y,
                width as i32,
                height as i32,
                flags,
            );
            let mut actual = RECT::default();
            if GetWindowRect(hwnd, &mut actual).is_ok() {
                let actual_w = actual.right - actual.left;
                let actual_h = actual.bottom - actual.top;
                if actual.left != x
                    || actual.top != y
                    || actual_w != (width as i32)
                    || actual_h != (height as i32)
                {
                    let _ = SetWindowPos(
                        hwnd,
                        None,
                        x,
                        y,
                        width as i32,
                        height as i32,
                        SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOACTIVATE,
                    );
                }
            }
        }
    } else {
        let _ = win.set_size(PhysicalSize::new(width, height));
        let _ = win.set_position(PhysicalPosition::new(x, y));
        if show {
            let _ = win.show();
        }
    }
}

#[cfg(not(windows))]
pub fn set_window_rect_atomic(
    win: &WebviewWindow,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    _no_activate: bool,
    show: bool,
) {
    let _ = win.set_size(PhysicalSize::new(width, height));
    let _ = win.set_position(PhysicalPosition::new(x, y));
    if show {
        let _ = win.show();
    }
}

/// Returns monitor work-area bounds (excluding Windows taskbar) + DPI scale factor.
pub fn monitor_work_area_for_window(win: &WebviewWindow) -> (i32, i32, i32, i32, f64) {
    let scale = win.scale_factor().unwrap_or(1.0);
    if let Ok(Some(mon)) = win.current_monitor().or_else(|_| win.primary_monitor()) {
        let wa = mon.work_area();
        (
            wa.position.x,
            wa.position.y,
            wa.size.width as i32,
            wa.size.height as i32,
            mon.scale_factor(),
        )
    } else {
        (0, 0, 1920, 1040, scale)
    }
}

pub fn monitor_work_area_for_point(
    ref_win: &WebviewWindow,
    px: i32,
    py: i32,
) -> (i32, i32, i32, i32, f64) {
    let monitors = ref_win.available_monitors().unwrap_or_default();
    let matched = monitors
        .into_iter()
        .min_by_key(|m| {
            let p = m.position();
            let s = m.size();
            let right_max = (p.x + (s.width as i32) - 1).max(p.x);
            let bottom_max = (p.y + (s.height as i32) - 1).max(p.y);
            let clamped_x = px.clamp(p.x, right_max);
            let clamped_y = py.clamp(p.y, bottom_max);
            let dx = (px as i64) - (clamped_x as i64);
            let dy = (py as i64) - (clamped_y as i64);
            dx * dx + dy * dy
        })
        .or_else(|| ref_win.primary_monitor().ok().flatten());

    if let Some(m) = matched {
        let wa = m.work_area();
        (
            wa.position.x,
            wa.position.y,
            wa.size.width as i32,
            wa.size.height as i32,
            m.scale_factor(),
        )
    } else {
        monitor_work_area_for_window(ref_win)
    }
}

pub fn create_initial_windows(app: &AppHandle) -> tauri::Result<()> {
    // 1. Create Companion main floating window (pure cut-out star default 56x56)
    // Disable Tauri's WebView2 drag-drop override so HTML5 file drag-and-drop works natively.
    let companion = WebviewWindowBuilder::new(
        app,
        "companion",
        WebviewUrl::App("index.html#companion".into()),
    )
    .title("Gemini Companion")
    .inner_size(56.0, 56.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .disable_drag_drop_handler()
    .visible(true)
    .build()?;

    let excluded = apply_capture_exclusion(&companion);
    if let Some(state) = app.try_state::<AppState>() {
        state
            .companion_capture_excluded
            .store(excluded, Ordering::SeqCst);
    }

    if let Ok(Some(mon)) = companion.primary_monitor() {
        let wa = mon.work_area();
        let scale = mon.scale_factor();
        let star_px = (56.0 * scale).round() as i32;
        let margin_px = (18.0 * scale).round() as i32;
        let init_x = wa.position.x + (wa.size.width as i32) - star_px - margin_px;
        let init_y = wa.position.y + ((wa.size.height as f64 * 0.38).round() as i32);
        set_window_rect_atomic(
            &companion,
            init_x,
            init_y,
            star_px.max(36) as u32,
            star_px.max(36) as u32,
            true,
            false,
        );
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut guard) = state.anchor_star_pos.lock() {
                *guard = Some((init_x, init_y));
            }
        }
    }

    let app_for_companion = app.clone();
    companion.on_window_event(move |event| {
        if let WindowEvent::Focused(true) = event {
            let _ = hide_selection_popover_internal(&app_for_companion);
        }
    });

    // 2. Create hidden Gemini Web Session window
    let mut profile_dir = app
        .path()
        .app_local_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("gemini-companion"));
    profile_dir.push("gemini-web-profile");
    let _ = std::fs::create_dir_all(&profile_dir);

    let gemini_url: tauri::Url = "https://gemini.google.com/app"
        .parse()
        .expect("valid gemini url");

    let gemini_win = WebviewWindowBuilder::new(app, "gemini-web", WebviewUrl::External(gemini_url))
        .title("Gemini 网页会话窗 (登录或查看完成后关闭此窗口即可转入后台)")
        .inner_size(1280.0, 820.0)
        .center()
        .disable_drag_drop_handler()
        .visible(false)
        .data_directory(profile_dir)
        .initialization_script(include_str!("scripts/gemini_bridge.js"))
        .build()?;

    let gemini_clone = gemini_win.clone();
    let app_clone = app.clone();
    gemini_win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = gemini_clone.hide();
            if let Some(st) = app_clone.try_state::<AppState>() {
                st.gemini_window_visible.store(false, Ordering::SeqCst);
                st.last_gemini_activity_ms
                    .store(now_epoch_ms(), Ordering::SeqCst);
            }
            let _ = app_clone.emit("gemini-login-window-visibility", false);
        }
    });

    #[cfg(windows)]
    {
        let app_for_crash = app.clone();
        let _ = gemini_win.with_webview(move |wv| unsafe {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
                COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED,
            };
            use webview2_com::ProcessFailedEventHandler;

            let controller = wv.controller();
            if let Ok(core) = controller.CoreWebView2() {
                let core_for_reload = core.clone();
                let app_inner = app_for_crash.clone();
                let handler =
                    ProcessFailedEventHandler::create(Box::new(move |_sender, args| {
                        let mut should_reload = true;
                        if let Some(ref a) = args {
                            let mut kind = Default::default();
                            if a.ProcessFailedKind(&mut kind).is_ok()
                                && (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED
                                    || kind
                                        == COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED)
                            {
                                should_reload = false;
                            }
                        }
                        if should_reload {
                            if let Some(st) = app_inner.try_state::<AppState>() {
                                st.gemini_is_generating.store(false, Ordering::SeqCst);
                                st.gemini_is_suspended.store(false, Ordering::SeqCst);
                            }
                            let _ = core_for_reload.Reload();
                        }
                        Ok(())
                    }));
                let mut token = Default::default();
                let _ = core.add_ProcessFailed(&handler, &mut token);
            }
        });
    }

    // 3. Pre-create hidden non-activating Selection Popover window so first Alt+P has zero cold-boot delay
    let _ = build_selection_popover_window(app)?;

    spawn_gemini_idle_governor(app.clone());
    spawn_selection_popover_dismiss_watcher(app.clone());

    Ok(())
}

/// P2-5: Automatically suspends / trims `gemini-web` WebView2 memory after >180s idle while hidden.
fn spawn_gemini_idle_governor(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(30));
        let Some(state) = app.try_state::<AppState>() else {
            continue;
        };
        if state.gemini_window_visible.load(Ordering::SeqCst)
            || state.gemini_is_generating.load(Ordering::SeqCst)
            || state.gemini_is_suspended.load(Ordering::SeqCst)
        {
            continue;
        }
        let elapsed_ms =
            now_epoch_ms().saturating_sub(state.last_gemini_activity_ms.load(Ordering::SeqCst));
        if elapsed_ms < 180_000 {
            continue;
        }

        let seq = state.gemini_wake_seq.load(Ordering::SeqCst);
        if let Some(gemini_win) = app.get_webview_window("gemini-web") {
            #[cfg(windows)]
            {
                let app_for_wv = app.clone();
                let _ = gemini_win.with_webview(move |wv| unsafe {
                    use webview2_com::Microsoft::Web::WebView2::Win32::{
                        ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                    };
                    use webview2_com::TrySuspendCompletedHandler;
                    use windows::core::Interface;

                    let Some(st) = app_for_wv.try_state::<AppState>() else {
                        return;
                    };
                    if st.gemini_wake_seq.load(Ordering::SeqCst) != seq
                        || st.gemini_window_visible.load(Ordering::SeqCst)
                        || st.gemini_is_generating.load(Ordering::SeqCst)
                    {
                        return;
                    }
                    st.gemini_is_suspended.store(true, Ordering::SeqCst);

                    let controller = wv.controller();
                    if let Ok(core) = controller.CoreWebView2() {
                        let wv19_opt = core.cast::<ICoreWebView2_19>().ok();
                        if let Some(ref wv19) = wv19_opt {
                            let _ = wv19
                                .SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
                        }
                        if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                            let app_for_done = app_for_wv.clone();
                            let wv3_for_done = wv3.clone();
                            let wv19_for_done = wv19_opt;
                            let handler =
                                TrySuspendCompletedHandler::create(Box::new(move |_hr, _ok| {
                                    if let Some(st_done) = app_for_done.try_state::<AppState>() {
                                        if st_done.gemini_wake_seq.load(Ordering::SeqCst) != seq
                                            || st_done.gemini_window_visible.load(Ordering::SeqCst)
                                            || st_done.gemini_is_generating.load(Ordering::SeqCst)
                                        {
                                            st_done
                                                .gemini_is_suspended
                                                .store(false, Ordering::SeqCst);
                                            let _ = wv3_for_done.Resume();
                                            if let Some(ref wv19_ref) = wv19_for_done {
                                                let _ = wv19_ref.SetMemoryUsageTargetLevel(
                                                    COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                                                );
                                            }
                                        }
                                    }
                                    Ok(())
                                }));
                            let _ = wv3.TrySuspend(&handler);
                        }
                    }
                });
            }
            #[cfg(not(windows))]
            {
                let _ = (seq, gemini_win);
            }
        }
    });
}

/// Wakes `gemini-web` immediately and restores normal memory target before any bridge command.
pub fn touch_and_wake_gemini_web(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    state.gemini_wake_seq.fetch_add(1, Ordering::SeqCst);
    state
        .last_gemini_activity_ms
        .store(now_epoch_ms(), Ordering::SeqCst);

    if state.gemini_is_suspended.swap(false, Ordering::SeqCst) {
        if let Some(gemini_win) = app.get_webview_window("gemini-web") {
            #[cfg(windows)]
            {
                let _ = gemini_win.with_webview(|wv| unsafe {
                    use webview2_com::Microsoft::Web::WebView2::Win32::{
                        ICoreWebView2_19, ICoreWebView2_3,
                        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                    };
                    use windows::core::Interface;

                    let controller = wv.controller();
                    if let Ok(core) = controller.CoreWebView2() {
                        if let Ok(wv3) = core.cast::<ICoreWebView2_3>() {
                            let _ = wv3.Resume();
                        }
                        if let Ok(wv19) = core.cast::<ICoreWebView2_19>() {
                            let _ = wv19.SetMemoryUsageTargetLevel(
                                COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
                            );
                        }
                    }
                });
            }
        }
    }
}

/// Determines whether the chat drawer / popovers should appear ABOVE (`"up"`, default)
/// or BELOW (`"down"`, fallback when occluded at the top edge) relative to the stationary
/// input bar `[bar_y, bar_y + bar_h_px]`, with 14px hysteresis to prevent boundary flicker.
fn resolve_chat_direction(
    mon_y: i32,
    mon_h: i32,
    scale: f64,
    bar_y: i32,
    bar_h_px: i32,
    requested_total_h_px: i32,
    preferred_drawer_total_logical: f64,
    bar_height_logical: f64,
    prev_dir: &str,
) -> String {
    let margin = (6.0 * scale).round() as i32;
    let hyst = (14.0 * scale).round() as i32;
    let space_above = bar_y - (mon_y + margin);
    let space_below = (mon_y + mon_h - margin) - (bar_y + bar_h_px);

    let active_threshold = bar_h_px + ((8.0 * scale).round() as i32);
    let drawer_needed_px = if requested_total_h_px > active_threshold {
        requested_total_h_px - bar_h_px
    } else {
        (((preferred_drawer_total_logical - bar_height_logical).max(260.0)) * scale).round() as i32
    };

    if prev_dir == "down" {
        if space_above >= drawer_needed_px + hyst
            || (space_below < drawer_needed_px && space_above > space_below + hyst)
        {
            "up".to_string()
        } else {
            "down".to_string()
        }
    } else if space_above >= drawer_needed_px {
        "up".to_string()
    } else if space_below > space_above {
        "down".to_string()
    } else {
        "up".to_string()
    }
}

pub fn prepare_star_expand_internal(
    app: &AppHandle,
    star_box_logical: f64,
    bar_height_logical: Option<f64>,
    preferred_drawer_height_logical: Option<f64>,
) -> Result<(String, String), String> {
    let _ = set_cursor_physical_pos;
    touch_and_wake_gemini_web(app);
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();
    let cursor = get_cursor_physical_pos();
    if let Ok(mut guard) = state.expand_click_cursor.lock() {
        *guard = Some(cursor);
    }
    if let Ok(mut sb) = state.star_box_logical.lock() {
        *sb = star_box_logical;
    }

    let bar_h_log = bar_height_logical
        .filter(|v| *v >= 36.0)
        .unwrap_or_else(|| state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0));
    let pref_drawer_log = preferred_drawer_height_logical
        .filter(|v| *v >= 200.0)
        .unwrap_or_else(|| {
            state
                .preferred_drawer_height_logical
                .lock()
                .map(|g| *g)
                .unwrap_or(428.0)
        });
    if let Ok(mut bh) = state.bar_height_logical.lock() {
        *bh = bar_h_log;
    }
    if let Ok(mut pd) = state.preferred_drawer_height_logical.lock() {
        *pd = pref_drawer_log;
    }

    let (ro_log, to_log) = state
        .logo_offsets_logical
        .lock()
        .map(|g| *g)
        .unwrap_or((30.5, 29.0));

    let (mon_x, mon_y, mon_w, mon_h, scale) = monitor_work_area_for_window(&win);
    let star_px = (star_box_logical * scale).round() as i32;
    let bar_h_px = (bar_h_log * scale).round().max(40.0) as i32;
    let logo_bar_top_px = (to_log * scale).round() as i32;

    let cur_pos = win.outer_position().unwrap_or(PhysicalPosition::new(
        mon_x + mon_w - star_px - 18,
        mon_y + 300,
    ));
    let was_coll_menu = state.was_collapsed_menu.lock().map(|g| *g).unwrap_or(false);
    let base_pos = if was_coll_menu {
        state
            .anchor_star_pos
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or((cur_pos.x, cur_pos.y))
    } else {
        (cur_pos.x, cur_pos.y)
    };
    let clamped_anchor_x = base_pos.0.clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));
    let clamped_anchor_y = base_pos
        .1
        .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));

    if let Ok(mut anchor) = state.anchor_star_pos.lock() {
        *anchor = Some((clamped_anchor_x, clamped_anchor_y));
    }

    let star_cx = clamped_anchor_x + star_px / 2;
    let star_cy = clamped_anchor_y + star_px / 2;
    if let Ok(mut lc) = state.anchor_logo_center.lock() {
        *lc = Some((star_cx, star_cy));
    }

    let est_bar_y = (star_cy - logo_bar_top_px).clamp(
        mon_y,
        (mon_y + mon_h - bar_h_px).max(mon_y),
    );
    let expand_dir = resolve_chat_direction(
        mon_y,
        mon_h,
        scale,
        est_bar_y,
        bar_h_px,
        bar_h_px,
        pref_drawer_log,
        bar_h_log,
        "up",
    );
    if let Ok(mut dir_guard) = state.current_expand_dir.lock() {
        *dir_guard = expand_dir.clone();
    }

    let can_expand_left = star_cx - ((356.0 - ro_log) * scale) as i32 >= mon_x;

    Ok((
        expand_dir,
        if can_expand_left {
            "left".to_string()
        } else {
            "right".to_string()
        },
    ))
}

#[allow(clippy::too_many_arguments)]
pub fn sync_companion_window_bounds(
    app: &AppHandle,
    expanded: bool,
    logical_width: f64,
    logical_height: f64,
    star_box_logical: f64,
    edge_auto_hide: bool,
    _cursor_target_logical: Option<(f64, f64)>,
    bar_height_logical: Option<f64>,
    preferred_drawer_height_logical: Option<f64>,
    is_collapsed_menu: Option<bool>,
    logo_offsets_logical: Option<(f64, f64)>,
) -> Result<LayoutSyncResult, String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();

    if let Ok(mut sb) = state.star_box_logical.lock() {
        *sb = star_box_logical;
    }

    if let Some((ro, to)) = logo_offsets_logical {
        if ro > 4.0 && to > 4.0 {
            if let Ok(mut lo) = state.logo_offsets_logical.lock() {
                *lo = (ro, to);
            }
        }
    }
    let (ro_log, to_log) = state
        .logo_offsets_logical
        .lock()
        .map(|g| *g)
        .unwrap_or((30.5, 29.0));

    let bar_h_log = bar_height_logical
        .filter(|v| *v >= 36.0)
        .unwrap_or_else(|| state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0));
    let pref_drawer_log = preferred_drawer_height_logical
        .filter(|v| *v >= 200.0)
        .unwrap_or_else(|| {
            state
                .preferred_drawer_height_logical
                .lock()
                .map(|g| *g)
                .unwrap_or(428.0)
        });
    if let Ok(mut bh) = state.bar_height_logical.lock() {
        *bh = bar_h_log;
    }
    if let Ok(mut pd) = state.preferred_drawer_height_logical.lock() {
        *pd = pref_drawer_log;
    }

    let (mon_x, mon_y, mon_w, mon_h, scale) = monitor_work_area_for_window(&win);
    let safe_scale = if scale > 0.01 { scale } else { 1.0 };
    let margin = (6.0 * scale).round() as i32;
    let shell_pad = (6.0 * scale).round() as i32;
    let star_px = (star_box_logical * scale).round() as i32;
    let bar_h_px = (bar_h_log * scale).round().max(40.0) as i32;
    let logo_right_px = (ro_log * scale).round() as i32;
    let logo_bar_top_px = (to_log * scale).round() as i32;

    let cur_pos = win.outer_position().unwrap_or(PhysicalPosition::new(
        mon_x + mon_w - star_px - 18,
        mon_y + 300,
    ));

    let was_expanded = state.is_expanded.lock().map(|g| *g).unwrap_or(false);
    let was_coll_menu = state.was_collapsed_menu.lock().map(|g| *g).unwrap_or(false);
    let collapsed_menu_mode = expanded && is_collapsed_menu.unwrap_or(false);

    // Special stage: collapsed floating orb right-click context menu (488x432 transparent stage)
    if collapsed_menu_mode {
        if !was_expanded && !was_coll_menu {
            let clamped_anchor_x = cur_pos.x.clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));
            let clamped_anchor_y = cur_pos
                .y
                .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));
            if let Ok(mut anchor) = state.anchor_star_pos.lock() {
                *anchor = Some((clamped_anchor_x, clamped_anchor_y));
            }
        }

        let (anchor_x, anchor_y) = state
            .anchor_star_pos
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or((cur_pos.x, cur_pos.y));

        let target_w = (logical_width * scale).round() as i32;
        let target_h = (logical_height * scale).round() as i32;
        let center_y = anchor_y + star_px / 2;
        let expand_up = center_y > (mon_y + mon_h / 2);
        let center_x = anchor_x + star_px / 2;
        let in_right_half = center_x > (mon_x + mon_w / 2);

        let rx = if in_right_half {
            anchor_x + star_px - target_w
        } else {
            anchor_x
        };
        let ry = if expand_up {
            anchor_y + star_px - target_h
        } else {
            anchor_y
        };

        let flush_max_x = (mon_x + mon_w - target_w).max(mon_x);
        let flush_max_y = (mon_y + mon_h - target_h - 4).max(mon_y + 4);
        let max_x = (mon_x + mon_w - target_w - 8).max(mon_x + 8);
        let max_y = (mon_y + mon_h - target_h - 8).max(mon_y + 8);

        let (min_bx, max_bx) = if anchor_x <= mon_x + 8 || anchor_x + star_px >= mon_x + mon_w - 8
        {
            (mon_x, flush_max_x)
        } else {
            (mon_x + 8, max_x)
        };
        let (min_by, max_by) = if anchor_y <= mon_y + 8 || anchor_y + star_px >= mon_y + mon_h - 8
        {
            (mon_y + 4, flush_max_y)
        } else {
            (mon_y + 8, max_y)
        };

        let final_x = rx.clamp(min_bx, max_bx);
        let final_y = ry.clamp(min_by, max_by);

        set_window_rect_atomic(
            &win,
            final_x,
            final_y,
            target_w.max(48) as u32,
            target_h.max(48) as u32,
            false,
            false,
        );

        if let Ok(mut cm) = state.was_collapsed_menu.lock() {
            *cm = true;
        }

        let star_offset_x = ((anchor_x - final_x) as f64) / safe_scale;
        let star_offset_y = ((anchor_y - final_y) as f64) / safe_scale;

        return Ok(LayoutSyncResult {
            expand_direction: if expand_up {
                "up".to_string()
            } else {
                "down".to_string()
            },
            expand_horizontal: if in_right_half {
                "left".to_string()
            } else {
                "right".to_string()
            },
            docked_side: None,
            star_offset_x,
            star_offset_y,
            effective_logical_height: None,
        });
    }

    if expanded {
        if let Ok(mut cm) = state.was_collapsed_menu.lock() {
            *cm = false;
        }
        if let Ok(mut guard) = state.expand_click_cursor.lock() {
            *guard = None;
        }

        if !was_expanded {
            let already_prepared = state
                .anchor_logo_center
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false);
            if !already_prepared {
                if !was_coll_menu {
                    let clamped_anchor_x =
                        cur_pos.x.clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));
                    let clamped_anchor_y = cur_pos
                        .y
                        .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));
                    if let Ok(mut anchor) = state.anchor_star_pos.lock() {
                        *anchor = Some((clamped_anchor_x, clamped_anchor_y));
                    }
                }
                let (ax, ay) = state
                    .anchor_star_pos
                    .lock()
                    .ok()
                    .and_then(|g| *g)
                    .unwrap_or((cur_pos.x, cur_pos.y));
                let logo_center = (ax + star_px / 2, ay + star_px / 2);
                if let Ok(mut lc) = state.anchor_logo_center.lock() {
                    *lc = Some(logo_center);
                }
            }
        }

        let (anchor_x, anchor_y) = state
            .anchor_star_pos
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or((cur_pos.x, cur_pos.y));

        let (logo_cx, logo_cy) = state
            .anchor_logo_center
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or((anchor_x + star_px / 2, anchor_y + star_px / 2));

        let target_w = (logical_width * scale).round().max(48.0) as i32;
        let requested_h = (logical_height * scale).round().max(48.0) as i32;

        let prev_dir = state
            .current_expand_dir
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "up".to_string());

        // Exact Left-Expand + Right-Side Logo Center Alignment:
        // `.companion-shell` has 6px transparent padding around `.companion-card`,
        // so clamping to [mon_x - shell_pad, mon_x + mon_w + shell_pad - target_w]
        // keeps `.companion-card` 100% inside [mon_x, mon_x + mon_w] while letting even a
        // right-edge-docked star align pixel-for-pixel without any edge jump.
        let min_win_x = mon_x - shell_pad;
        let max_win_x = (mon_x + mon_w + shell_pad - target_w).max(min_win_x);
        let unclamped_x = logo_cx + logo_right_px - target_w;
        let base_x = unclamped_x.clamp(min_win_x, max_win_x);

        let bar_h_clamped_req = bar_h_px.min(requested_h);
        let bar_y = (logo_cy - logo_bar_top_px).clamp(
            mon_y,
            (mon_y + mon_h - bar_h_clamped_req).max(mon_y),
        );

        let init_ref_dir = if was_expanded {
            prev_dir.as_str()
        } else {
            "up"
        };
        let resolved_dir = resolve_chat_direction(
            mon_y,
            mon_h,
            scale,
            bar_y,
            bar_h_px,
            requested_h,
            pref_drawer_log,
            bar_h_log,
            init_ref_dir,
        );

        // Adaptive height cap if an extra-tall drawer exceeds available space on both sides
        let has_drawer_or_popup = requested_h > bar_h_px + ((8.0 * scale).round() as i32);
        let space_above = bar_y - (mon_y + margin);
        let space_below = (mon_y + mon_h - margin) - (bar_y + bar_h_px);
        let avail_drawer = if resolved_dir == "up" {
            space_above
        } else {
            space_below
        };

        let (actual_h, effective_logical_height) =
            if has_drawer_or_popup && (requested_h - bar_h_px) > avail_drawer {
                let min_total = (bar_h_px + ((160.0 * scale).round() as i32))
                    .min((mon_h - 2 * margin).max(bar_h_px));
                let capped = (bar_h_px + avail_drawer.max(0))
                    .max(min_total)
                    .min((mon_h - 2 * margin).max(bar_h_px));
                if requested_h - capped >= 2 {
                    (capped, Some((capped as f64) / safe_scale))
                } else {
                    (requested_h, None)
                }
            } else {
                (requested_h, None)
            };

        let raw_y = if resolved_dir == "up" {
            bar_y - (actual_h - bar_h_px.min(actual_h))
        } else {
            bar_y
        };
        let final_y = raw_y.clamp(mon_y, (mon_y + mon_h - actual_h).max(mon_y));
        let final_x = base_x;

        set_window_rect_atomic(
            &win,
            final_x,
            final_y,
            target_w as u32,
            actual_h as u32,
            false,
            false,
        );

        if let Ok(mut bp) = state.anchor_bar_pos.lock() {
            *bp = Some((final_x, bar_y));
        }
        if let Ok(mut exp_sz) = state.expanded_logical_size.lock() {
            *exp_sz = (logical_width, (actual_h as f64) / safe_scale);
        }
        if let Ok(mut dir_guard) = state.current_expand_dir.lock() {
            *dir_guard = resolved_dir.clone();
        }
        if let Ok(mut exp) = state.is_expanded.lock() {
            *exp = true;
        }

        let star_offset_x = ((anchor_x - final_x) as f64) / safe_scale;
        let star_offset_y = ((anchor_y - final_y) as f64) / safe_scale;

        Ok(LayoutSyncResult {
            expand_direction: resolved_dir,
            expand_horizontal: if unclamped_x < min_win_x {
                "right".to_string()
            } else {
                "left".to_string()
            },
            docked_side: None,
            star_offset_x,
            star_offset_y,
            effective_logical_height,
        })
    } else {
        let (restore_x, restore_y) = if was_expanded || was_coll_menu {
            state
                .anchor_star_pos
                .lock()
                .ok()
                .and_then(|g| *g)
                .unwrap_or((cur_pos.x, cur_pos.y))
        } else {
            (cur_pos.x, cur_pos.y)
        };

        if let Ok(mut lc) = state.anchor_logo_center.lock() {
            *lc = None;
        }
        if let Ok(mut guard) = state.expand_click_cursor.lock() {
            *guard = None;
        }
        if let Ok(mut exp) = state.is_expanded.lock() {
            *exp = false;
        }
        if let Ok(mut cm) = state.was_collapsed_menu.lock() {
            *cm = false;
        }
        if let Ok(mut bp) = state.anchor_bar_pos.lock() {
            *bp = None;
        }

        let docked = apply_edge_dock_at_pos(
            &win,
            &state,
            edge_auto_hide,
            Some((restore_x, restore_y)),
        );

        let (docked_x, docked_y) = state
            .anchor_star_pos
            .lock()
            .ok()
            .and_then(|g| *g)
            .unwrap_or((restore_x, restore_y));
        let star_cx = docked_x + star_px / 2;
        let star_cy = docked_y + star_px / 2;

        let est_bar_y = (star_cy - logo_bar_top_px).clamp(
            mon_y,
            (mon_y + mon_h - bar_h_px).max(mon_y),
        );
        let expand_dir = resolve_chat_direction(
            mon_y,
            mon_h,
            scale,
            est_bar_y,
            bar_h_px,
            bar_h_px,
            pref_drawer_log,
            bar_h_log,
            "up",
        );
        if let Ok(mut dir_guard) = state.current_expand_dir.lock() {
            *dir_guard = expand_dir.clone();
        }

        let can_expand_left = star_cx - ((356.0 - ro_log) * scale) as i32 >= mon_x;

        Ok(LayoutSyncResult {
            expand_direction: expand_dir,
            expand_horizontal: if can_expand_left {
                "left".to_string()
            } else {
                "right".to_string()
            },
            docked_side: docked,
            star_offset_x: 0.0,
            star_offset_y: 0.0,
            effective_logical_height: None,
        })
    }
}

pub fn begin_window_drag_internal(app: &AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let cur_size = win.outer_size().map_err(|e| e.to_string())?;
    let cursor = get_cursor_physical_pos();
    let state = app.state::<AppState>();

    let is_expanded = state.is_expanded.lock().map(|g| *g).unwrap_or(false);
    let cur_dir = state
        .current_expand_dir
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "up".to_string());
    let bar_h_log = state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0);
    let (_, _, _, _, scale) = monitor_work_area_for_point(
        &win,
        pos.x + (cur_size.width as i32) / 2,
        pos.y + (cur_size.height as i32) / 2,
    );
    let bar_h_px = ((bar_h_log * scale).round() as i32)
        .min(cur_size.height as i32)
        .max(32);

    let start_bar_y = if is_expanded {
        if cur_dir == "up" {
            pos.y + (cur_size.height as i32) - bar_h_px
        } else {
            pos.y
        }
    } else {
        pos.y
    };

    if let Ok(mut guard) = state.drag_origin.lock() {
        *guard = Some(DragSessionOrigin {
            start_cursor: cursor,
            start_win: (pos.x, pos.y),
            start_bar_y,
            is_expanded,
        });
    }
    Ok(())
}

pub fn update_window_drag_internal(app: &AppHandle) -> Result<DragUpdateResult, String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();
    let cur_dir = state
        .current_expand_dir
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "up".to_string());

    let (ro_log, to_log) = state
        .logo_offsets_logical
        .lock()
        .map(|g| *g)
        .unwrap_or((30.5, 29.0));

    let origin = state.drag_origin.lock().ok().and_then(|g| *g);
    let Some(sess) = origin else {
        let (mon_x, _, _, _, scale) = monitor_work_area_for_window(&win);
        let pos = win.outer_position().unwrap_or(PhysicalPosition::new(mon_x, 0));
        let shell_pad = (6.0 * scale).round() as i32;
        let can_left = pos.x > mon_x - shell_pad;
        return Ok(DragUpdateResult {
            dist: 0,
            expand_direction: cur_dir,
            expand_horizontal: if can_left {
                "left".to_string()
            } else {
                "right".to_string()
            },
            flipped: false,
        });
    };

    let cur = get_cursor_physical_pos();
    let dx = cur.0 - sess.start_cursor.0;
    let dy = cur.1 - sess.start_cursor.1;
    let dist = ((dx as f64).hypot(dy as f64)).round() as u32;

    if !sess.is_expanded {
        let nx = sess.start_win.0 + dx;
        let ny = sess.start_win.1 + dy;
        if dist >= 4 {
            let _ = win.set_position(PhysicalPosition::new(nx, ny));
        }
        let (mon_x, mon_y, _mon_w, mon_h, scale) = monitor_work_area_for_point(&win, cur.0, cur.1);
        let star_logical = state.star_box_logical.lock().map(|g| *g).unwrap_or(56.0);
        let bar_h_log = state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0);
        let pref_drawer_log = state
            .preferred_drawer_height_logical
            .lock()
            .map(|g| *g)
            .unwrap_or(428.0);
        let star_px = (star_logical * scale).round() as i32;
        let bar_h_px = (bar_h_log * scale).round().max(40.0) as i32;
        let logo_bar_top_px = (to_log * scale).round() as i32;
        let est_bar_y = (ny + star_px / 2 - logo_bar_top_px).clamp(
            mon_y,
            (mon_y + mon_h - bar_h_px).max(mon_y),
        );
        let next_dir = resolve_chat_direction(
            mon_y,
            mon_h,
            scale,
            est_bar_y,
            bar_h_px,
            bar_h_px,
            pref_drawer_log,
            bar_h_log,
            "up",
        );
        let can_expand_left = (nx + star_px / 2) - ((356.0 - ro_log) * scale) as i32 >= mon_x;
        return Ok(DragUpdateResult {
            dist,
            expand_direction: next_dir,
            expand_horizontal: if can_expand_left {
                "left".to_string()
            } else {
                "right".to_string()
            },
            flipped: false,
        });
    }

    let cur_size = win
        .outer_size()
        .unwrap_or(PhysicalSize::new(356, 82));
    let win_w = (cur_size.width as i32).max(48);
    let win_h = (cur_size.height as i32).max(48);
    let (mon_x, mon_y, mon_w, mon_h, scale) = monitor_work_area_for_point(&win, cur.0, cur.1);
    let shell_pad = (6.0 * scale).round() as i32;
    let bar_h_log = state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0);
    let pref_drawer_log = state
        .preferred_drawer_height_logical
        .lock()
        .map(|g| *g)
        .unwrap_or(428.0);
    let bar_h_px = ((bar_h_log * scale).round() as i32).min(win_h).max(32);
    let min_win_x = mon_x - shell_pad;
    let max_win_x = (mon_x + mon_w + shell_pad - win_w).max(min_win_x);

    if dist < 4 {
        let can_left = sess.start_win.0 > min_win_x;
        return Ok(DragUpdateResult {
            dist,
            expand_direction: cur_dir,
            expand_horizontal: if can_left {
                "left".to_string()
            } else {
                "right".to_string()
            },
            flipped: false,
        });
    }

    let raw_win_x = sess.start_win.0 + dx;
    let new_win_x = raw_win_x.clamp(min_win_x, max_win_x);
    let desired_bar_y = (sess.start_bar_y + dy).clamp(
        mon_y,
        (mon_y + mon_h - bar_h_px).max(mon_y),
    );

    if let Ok(mut bp) = state.anchor_bar_pos.lock() {
        *bp = Some((new_win_x, desired_bar_y));
    }

    let logo_right_px = (ro_log * scale).round() as i32;
    let logo_bar_top_px = (to_log * scale).round() as i32;
    let star_logical = state.star_box_logical.lock().map(|g| *g).unwrap_or(56.0);
    let star_px = (star_logical * scale).round() as i32;

    let new_logo_cx = new_win_x + win_w - logo_right_px;
    let new_logo_cy = desired_bar_y + logo_bar_top_px;
    if let Ok(mut lc) = state.anchor_logo_center.lock() {
        *lc = Some((new_logo_cx, new_logo_cy));
    }
    let anchor_x = (new_logo_cx - star_px / 2).clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));
    let anchor_y = (new_logo_cy - star_px / 2)
        .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));
    if let Ok(mut guard) = state.anchor_star_pos.lock() {
        *guard = Some((anchor_x, anchor_y));
    }

    let expand_horizontal = if raw_win_x < min_win_x {
        "right".to_string()
    } else {
        "left".to_string()
    };

    let next_dir = resolve_chat_direction(
        mon_y,
        mon_h,
        scale,
        desired_bar_y,
        bar_h_px,
        win_h,
        pref_drawer_log,
        bar_h_log,
        &cur_dir,
    );

    let flipped = next_dir != cur_dir;
    if flipped {
        if let Ok(mut dir_guard) = state.current_expand_dir.lock() {
            *dir_guard = next_dir.clone();
        }
        // Keep current direction's vertical offset until frontend flushSync runs sync_companion_layout
        let pre_flip_y = if cur_dir == "up" {
            desired_bar_y - (win_h - bar_h_px)
        } else {
            desired_bar_y
        };
        set_window_rect_atomic(
            &win,
            new_win_x,
            pre_flip_y,
            win_w as u32,
            win_h as u32,
            false,
            false,
        );
    } else {
        let new_win_y = if cur_dir == "up" {
            desired_bar_y - (win_h - bar_h_px)
        } else {
            desired_bar_y
        };
        set_window_rect_atomic(
            &win,
            new_win_x,
            new_win_y,
            win_w as u32,
            win_h as u32,
            false,
            false,
        );
    }

    Ok(DragUpdateResult {
        dist,
        expand_direction: next_dir,
        expand_horizontal,
        flipped,
    })
}

pub fn end_window_drag_internal(
    app: &AppHandle,
    is_expanded: bool,
    edge_auto_hide: bool,
) -> Result<Option<String>, String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.drag_origin.lock() {
        *guard = None;
    }

    if is_expanded {
        update_anchor_from_expanded_drag(app)?;
        Ok(None)
    } else {
        Ok(apply_edge_dock_internal(&win, &state, edge_auto_hide))
    }
}

pub fn apply_edge_dock_internal(
    win: &WebviewWindow,
    state: &AppState,
    edge_auto_hide: bool,
) -> Option<String> {
    apply_edge_dock_at_pos(win, state, edge_auto_hide, None)
}

fn apply_edge_dock_at_pos(
    win: &WebviewWindow,
    state: &AppState,
    edge_auto_hide: bool,
    override_pos: Option<(i32, i32)>,
) -> Option<String> {
    let cur = override_pos.unwrap_or_else(|| {
        win.outer_position()
            .map(|p| (p.x, p.y))
            .unwrap_or((100, 200))
    });
    let (mon_x, mon_y, mon_w, mon_h, scale) =
        monitor_work_area_for_point(win, cur.0 + 12, cur.1 + 12);
    let star_logical = state.star_box_logical.lock().map(|g| *g).unwrap_or(56.0);
    let star_px = (star_logical * scale).round() as i32;

    let clamped_y = cur
        .1
        .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));
    let threshold = (26.0 * scale).round() as i32;

    let mut side: Option<String> = None;
    let mut final_x = cur.0.clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));

    if edge_auto_hide {
        if (cur.0 - mon_x).abs() <= threshold {
            final_x = mon_x;
            side = Some("left".to_string());
        } else if ((mon_x + mon_w) - (cur.0 + star_px)).abs() <= threshold {
            final_x = mon_x + mon_w - star_px;
            side = Some("right".to_string());
        }
    }

    if let Ok(mut anchor) = state.anchor_star_pos.lock() {
        *anchor = Some((final_x, clamped_y));
    }
    if let Ok(mut lc) = state.anchor_logo_center.lock() {
        *lc = None;
    }

    // Single atomic SetWindowPos updates both position AND DPI-matched physical size across monitors
    set_window_rect_atomic(
        win,
        final_x,
        clamped_y,
        star_px.max(36) as u32,
        star_px.max(36) as u32,
        false,
        false,
    );

    if let Ok(mut ds) = state.docked_side.lock() {
        *ds = side.clone();
    }
    side
}

pub fn update_anchor_from_expanded_drag(app: &AppHandle) -> Result<(), String> {
    let win = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let state = app.state::<AppState>();
    let pos = win.outer_position().map_err(|e| e.to_string())?;
    let cur_size = win.outer_size().map_err(|e| e.to_string())?;

    let cur_dir = state
        .current_expand_dir
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "up".to_string());
    let bar_h_log = state.bar_height_logical.lock().map(|g| *g).unwrap_or(82.0);

    let probe_x = pos.x + (cur_size.width as i32) / 2;
    let probe_y = if cur_dir == "up" {
        pos.y + (cur_size.height as i32) - 24
    } else {
        pos.y + 24
    };
    let (mon_x, mon_y, mon_w, mon_h, scale) = monitor_work_area_for_point(&win, probe_x, probe_y);
    let shell_pad = (6.0 * scale).round() as i32;

    let star_logical = state.star_box_logical.lock().map(|g| *g).unwrap_or(56.0);
    let star_px = (star_logical * scale).round() as i32;
    let (exp_w_log, exp_h_log) = state
        .expanded_logical_size
        .lock()
        .map(|g| *g)
        .unwrap_or((356.0, 82.0));
    let target_w = (exp_w_log * scale).round().max(48.0) as i32;
    let target_h = (exp_h_log * scale).round().max(48.0) as i32;
    let bar_h_px = ((bar_h_log * scale).round() as i32).min(target_h).max(32);

    let min_win_x = mon_x - shell_pad;
    let max_win_x = (mon_x + mon_w + shell_pad - target_w).max(min_win_x);
    let clamped_win_x = pos.x.clamp(min_win_x, max_win_x);
    let raw_bar_y = if cur_dir == "up" {
        pos.y + (cur_size.height as i32) - bar_h_px
    } else {
        pos.y
    };
    let bar_y = raw_bar_y.clamp(mon_y, (mon_y + mon_h - bar_h_px).max(mon_y));
    let clamped_win_y = if cur_dir == "up" {
        bar_y - (target_h - bar_h_px)
    } else {
        bar_y
    }
    .clamp(mon_y, (mon_y + mon_h - target_h).max(mon_y));

    if (cur_size.width as i32 - target_w).abs() > 2
        || (cur_size.height as i32 - target_h).abs() > 2
        || clamped_win_x != pos.x
        || clamped_win_y != pos.y
    {
        set_window_rect_atomic(
            &win,
            clamped_win_x,
            clamped_win_y,
            target_w as u32,
            target_h as u32,
            false,
            false,
        );
    }

    if let Ok(mut bp) = state.anchor_bar_pos.lock() {
        *bp = Some((clamped_win_x, bar_y));
    }

    let (ro_log, to_log) = state
        .logo_offsets_logical
        .lock()
        .map(|g| *g)
        .unwrap_or((30.5, 29.0));
    let logo_right_px = (ro_log * scale).round() as i32;
    let logo_bar_top_px = (to_log * scale).round() as i32;

    let new_logo_cx = clamped_win_x + target_w - logo_right_px;
    let new_logo_cy = bar_y + logo_bar_top_px;
    if let Ok(mut lc) = state.anchor_logo_center.lock() {
        *lc = Some((new_logo_cx, new_logo_cy));
    }

    let anchor_x = (new_logo_cx - star_px / 2).clamp(mon_x, (mon_x + mon_w - star_px).max(mon_x));
    let anchor_y = (new_logo_cy - star_px / 2)
        .clamp(mon_y + 4, (mon_y + mon_h - star_px - 4).max(mon_y + 4));

    if let Ok(mut guard) = state.anchor_star_pos.lock() {
        *guard = Some((anchor_x, anchor_y));
    }
    Ok(())
}

/// P0-5 & P1-2: Zero-sleep instant desktop capture with DWM window rectangles and deferred reveal.
pub fn trigger_region_screenshot(app: AppHandle, quick_send: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state
        .capture_trigger_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(());
    }
    let _in_flight_guard = AtomicFlagResetGuard(&state.capture_trigger_in_flight);

    let companion = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;

    let _ = hide_selection_popover_internal(&app);

    let was_visible = companion.is_visible().unwrap_or(true);
    state
        .companion_was_visible
        .store(was_visible, Ordering::SeqCst);

    let excluded_ok = state.companion_capture_excluded.load(Ordering::SeqCst);
    if !excluded_ok && was_visible {
        let _ = companion.hide();
        std::thread::sleep(Duration::from_millis(60));
    }

    let (cx, cy) = get_cursor_physical_pos();
    let monitors = companion.available_monitors().unwrap_or_default();
    let target_mon = monitors
        .into_iter()
        .min_by_key(|m| {
            let p = m.position();
            let s = m.size();
            let right_max = (p.x + (s.width as i32) - 1).max(p.x);
            let bottom_max = (p.y + (s.height as i32) - 1).max(p.y);
            let clamped_x = cx.clamp(p.x, right_max);
            let clamped_y = cy.clamp(p.y, bottom_max);
            let dx = (cx as i64) - (clamped_x as i64);
            let dy = (cy as i64) - (clamped_y as i64);
            dx * dx + dy * dy
        })
        .or_else(|| companion.primary_monitor().ok().flatten());

    let (mon_x, mon_y, mon_w, mon_h, scale) = if let Some(m) = target_mon {
        let p = m.position();
        let s = m.size();
        (p.x, p.y, s.width, s.height, m.scale_factor())
    } else {
        (0, 0, 1920, 1080, 1.0)
    };

    let window_rects = enumerate_monitor_window_rects(mon_x, mon_y, mon_w, mon_h);

    let data_url = match capture_rect_png_data_url(mon_x, mon_y, mon_w, mon_h) {
        Ok(url) => url,
        Err(err) => {
            if !excluded_ok && was_visible {
                let _ = companion.show();
            }
            return Err(err);
        }
    };

    let screen_data = CapturedScreenData {
        image_data_url: data_url,
        monitor_x: mon_x,
        monitor_y: mon_y,
        width: mon_w,
        height: mon_h,
        scale_factor: scale,
        quick_send,
        window_rects,
    };

    let seq = state.capture_session_seq.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut guard) = state.latest_screenshot.lock() {
        *guard = Some(screen_data);
    }

    if let Some(cap_win) = app.get_webview_window("capture") {
        let _ = cap_win.hide();
        set_window_rect_atomic(&cap_win, mon_x, mon_y, mon_w, mon_h, true, false);
        let _ = cap_win.emit("capture-session-started", ());
    } else {
        let cap_win = WebviewWindowBuilder::new(
            &app,
            "capture",
            WebviewUrl::App("index.html#capture".into()),
        )
        .title("Gemini Companion Capture")
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;

        set_window_rect_atomic(&cap_win, mon_x, mon_y, mon_w, mon_h, true, false);
        let _ = cap_win.emit("capture-session-started", ());
    }

    // 280ms fallback auto-reveal in case WebView2 first load takes slightly longer
    let app_fallback = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(280));
        if let Some(st) = app_fallback.try_state::<AppState>() {
            if st.capture_session_seq.load(Ordering::SeqCst) == seq {
                let _ = reveal_capture_window_internal(&app_fallback);
            }
        }
    });

    Ok(())
}

pub fn reveal_capture_window_internal(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let has_active_capture = state
        .latest_screenshot
        .lock()
        .map(|g| g.is_some())
        .unwrap_or(false);
    if !has_active_capture {
        return Ok(());
    }

    if let Some(cap) = app.get_webview_window("capture") {
        let _ = cap.show();
        let _ = cap.set_focus();
    }
    Ok(())
}

pub fn clear_capture_session(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    state.capture_session_seq.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = state.latest_screenshot.lock() {
        *guard = None;
    }
    if let Some(cap) = app.get_webview_window("capture") {
        let _ = cap.hide();
    }
    state.companion_was_visible.load(Ordering::SeqCst)
}

fn build_selection_popover_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let built = WebviewWindowBuilder::new(
        app,
        "selection-popover",
        WebviewUrl::App("index.html#selection-popover".into()),
    )
    .title("Selection Actions")
    .position(-32000.0, -32000.0)
    .inner_size(516.0, 48.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .focused(false)
    .visible(false)
    .build()?;

    let _ = apply_capture_exclusion(&built);
    apply_noactivate_toolwindow_style(&built);

    let app_for_events = app.clone();
    built.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = hide_selection_popover_internal(&app_for_events);
        }
        WindowEvent::Focused(false) => {
            let _ = hide_selection_popover_internal(&app_for_events);
        }
        _ => {}
    });

    #[cfg(windows)]
    if let Ok(raw_hwnd) = built.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, ShowWindow, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
            SWP_NOSIZE, SWP_NOZORDER, SW_HIDE,
        };
        unsafe {
            let hwnd = HWND(raw_hwnd.0);
            let _ = ShowWindow(hwnd, SW_HIDE);
            let _ = SetWindowPos(
                hwnd,
                None,
                -32000,
                -32000,
                0,
                0,
                SWP_HIDEWINDOW
                    | SWP_NOACTIVATE
                    | SWP_NOSIZE
                    | SWP_NOZORDER
                    | SWP_NOOWNERZORDER,
            );
        }
    }

    Ok(built)
}

fn spawn_selection_popover_dismiss_watcher(app: AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || {
        use windows::Win32::Foundation::{HWND, POINT, RECT};
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_MBUTTON, VK_RBUTTON,
        };
        use windows::Win32::UI::WindowsAndMessaging::{
            GetCursorPos, GetForegroundWindow, GetWindowRect,
        };

        loop {
            let is_vis = app
                .try_state::<AppState>()
                .map(|st| st.selection_popover_visible.load(Ordering::SeqCst))
                .unwrap_or(false);
            if !is_vis {
                std::thread::sleep(Duration::from_millis(200));
                continue;
            }

            std::thread::sleep(Duration::from_millis(40));

            let Some(state) = app.try_state::<AppState>() else {
                continue;
            };
            if !state.selection_popover_visible.load(Ordering::SeqCst) {
                continue;
            }

            unsafe {
                let esc_down = (GetAsyncKeyState(VK_ESCAPE.0 as i32) as u16 & 0x8000) != 0;
                if esc_down {
                    let _ = hide_selection_popover_internal(&app);
                    continue;
                }

                let shown_ms = state.selection_popover_shown_ms.load(Ordering::SeqCst);
                if now_epoch_ms().saturating_sub(shown_ms) >= 180 {
                    let recorded_fg = state.selection_popover_fg_hwnd.load(Ordering::SeqCst);
                    if recorded_fg != 0 {
                        let cur_fg = GetForegroundWindow().0 as isize;
                        let pop_hwnd_raw = app
                            .get_webview_window("selection-popover")
                            .and_then(|p| p.hwnd().ok())
                            .map(|h| h.0 as isize)
                            .unwrap_or(0);
                        if cur_fg != 0 && cur_fg != recorded_fg && cur_fg != pop_hwnd_raw {
                            let _ = hide_selection_popover_internal(&app);
                            continue;
                        }
                    }

                    let mouse_down =
                        (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0
                            || (GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16 & 0x8000) != 0
                            || (GetAsyncKeyState(VK_MBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    if mouse_down {
                        if let Some(pop) = app.get_webview_window("selection-popover") {
                            if let Ok(raw_hwnd) = pop.hwnd() {
                                let hwnd = HWND(raw_hwnd.0);
                                let mut pt = POINT { x: 0, y: 0 };
                                let mut rect = RECT::default();
                                if GetCursorPos(&mut pt).is_ok()
                                    && GetWindowRect(hwnd, &mut rect).is_ok()
                                {
                                    let outside = pt.x < rect.left
                                        || pt.x > rect.right
                                        || pt.y < rect.top
                                        || pt.y > rect.bottom;
                                    if outside {
                                        let _ = hide_selection_popover_internal(&app);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    });

    #[cfg(not(windows))]
    let _ = app;
}

/// P1-1: Shows the non-activating selection action pill bar next to the cursor.
pub fn show_selection_popover_internal(
    app: &AppHandle,
    rich: crate::uia::RichSelectionData,
) -> Result<(), String> {
    if rich.text.trim().is_empty() {
        return Ok(());
    }

    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.pending_selection_text.lock() {
        *guard = Some(rich.text.clone());
    }
    if let Ok(mut rich_guard) = state.pending_rich_selection.lock() {
        *rich_guard = Some(rich.clone());
    }

    let companion = app
        .get_webview_window("companion")
        .ok_or_else(|| "Companion window missing".to_string())?;
    let (cx, cy) = get_cursor_physical_pos();
    let (wa_x, wa_y, wa_w, wa_h, scale) = monitor_work_area_for_point(&companion, cx, cy);

    let pop_w = (516.0 * scale).round() as i32;
    let pop_h = (48.0 * scale).round() as i32;
    let offset_above = (14.0 * scale).round() as i32;
    let offset_below = (22.0 * scale).round() as i32;

    let pos_x = (cx - pop_w / 2).clamp(wa_x + 8, (wa_x + wa_w - pop_w - 8).max(wa_x + 8));
    let mut pos_y = cy - pop_h - offset_above;
    if pos_y < wa_y + 8 {
        pos_y = (cy + offset_below).min((wa_y + wa_h - pop_h - 8).max(wa_y + 8));
    }

    if let Ok(mut rect_guard) = state.selection_popover_base_rect.lock() {
        *rect_guard = Some((pos_x, pos_y, pop_w, pop_h, wa_y, wa_h));
    }

    let pop_win = if let Some(existing) = app.get_webview_window("selection-popover") {
        existing
    } else {
        build_selection_popover_window(app).map_err(|e| e.to_string())?
    };

    apply_noactivate_toolwindow_style(&pop_win);
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let fg = unsafe { GetForegroundWindow() };
        state
            .selection_popover_fg_hwnd
            .store(fg.0 as isize, Ordering::SeqCst);
    }
    state
        .selection_popover_shown_ms
        .store(now_epoch_ms(), Ordering::SeqCst);

    // Show without stealing keyboard focus from the source application so text highlight stays active
    set_window_rect_atomic(
        &pop_win,
        pos_x,
        pos_y,
        pop_w.max(120) as u32,
        pop_h.max(36) as u32,
        true,
        true,
    );
    #[cfg(windows)]
    if let Ok(raw_hwnd) = pop_win.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWNOACTIVATE};
        unsafe {
            let _ = ShowWindow(HWND(raw_hwnd.0), SW_SHOWNOACTIVATE);
        }
    }

    state
        .selection_popover_visible
        .store(true, Ordering::SeqCst);

    let _ = pop_win.emit("selection-popover-data", &rich);

    Ok(())
}

pub fn resize_selection_popover_internal(app: &AppHandle, expanded: bool) -> Result<(), String> {
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(());
    };
    if !state.selection_popover_visible.load(Ordering::SeqCst) {
        return Ok(());
    }
    let Some((pos_x, base_y, pop_w, base_h, wa_y, wa_h)) = state
        .selection_popover_base_rect
        .lock()
        .ok()
        .and_then(|g| *g)
    else {
        return Ok(());
    };
    let Some(pop_win) = app.get_webview_window("selection-popover") else {
        return Ok(());
    };

    let target_h = if expanded {
        ((base_h as f64) * (86.0 / 48.0)).round() as i32
    } else {
        base_h
    };
    let max_y = (wa_y + wa_h - target_h - 6).max(wa_y + 6);
    let target_y = base_y.min(max_y);

    set_window_rect_atomic(
        &pop_win,
        pos_x,
        target_y,
        pop_w.max(120) as u32,
        target_h.max(36) as u32,
        true,
        false,
    );
    Ok(())
}

pub fn hide_selection_popover_internal(app: &AppHandle) -> Result<(), String> {
    if let Some(state) = app.try_state::<AppState>() {
        state
            .selection_popover_visible
            .store(false, Ordering::SeqCst);
        state
            .selection_popover_fg_hwnd
            .store(0, Ordering::SeqCst);
    }
    if let Some(pop) = app.get_webview_window("selection-popover") {
        #[cfg(windows)]
        if let Ok(raw_hwnd) = pop.hwnd() {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                SetWindowPos, ShowWindow, SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
                SWP_NOSIZE, SWP_NOZORDER, SW_HIDE,
            };
            unsafe {
                let hwnd = HWND(raw_hwnd.0);
                let _ = ShowWindow(hwnd, SW_HIDE);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    -32000,
                    -32000,
                    0,
                    0,
                    SWP_HIDEWINDOW
                        | SWP_NOACTIVATE
                        | SWP_NOSIZE
                        | SWP_NOZORDER
                        | SWP_NOOWNERZORDER,
                );
            }
        }
        let _ = pop.hide();
    }
    Ok(())
}

/// P2-2: Creates a floating always-on-top desktop pin window for a cropped screenshot.
pub fn create_pin_window_internal(
    app: &AppHandle,
    image_data_url: String,
    width: f64,
    height: f64,
    x: Option<i32>,
    y: Option<i32>,
) -> Result<String, String> {
    let was_comp_visible = clear_capture_session(app);
    if was_comp_visible {
        if let Some(comp) = app.get_webview_window("companion") {
            let _ = comp.show();
        }
    }

    let state = app.state::<AppState>();
    let idx = state.pin_counter.fetch_add(1, Ordering::SeqCst) + 1;
    let pin_id = format!("pin_{idx}");

    let raw_w = if width.is_finite() && width > 1.0 {
        width
    } else {
        200.0
    };
    let raw_h = if height.is_finite() && height > 1.0 {
        height
    } else {
        150.0
    };
    let down_factor = (1400.0 / raw_w).min(1000.0 / raw_h).min(1.0);
    let mut scaled_w = raw_w * down_factor;
    let mut scaled_h = raw_h * down_factor;
    let up_factor = (96.0 / scaled_w)
        .max(64.0 / scaled_h)
        .max(1.0)
        .min(1400.0 / scaled_w)
        .min(1000.0 / scaled_h)
        .max(1.0);
    scaled_w *= up_factor;
    scaled_h *= up_factor;
    let logical_w = scaled_w.clamp(96.0, 1400.0);
    let logical_h = scaled_h.clamp(64.0, 1000.0);

    let pin_win = WebviewWindowBuilder::new(
        app,
        &pin_id,
        WebviewUrl::App(format!("index.html#pin?id={pin_id}").into()),
    )
    .title("Gemini Pin")
    .inner_size(logical_w, logical_h)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false)
    .visible(false)
    .build()
    .map_err(|e| e.to_string())?;

    {
        let mut map = state
            .pin_images
            .lock()
            .map_err(|_| "Pin state lock poisoned".to_string())?;
        map.insert(pin_id.clone(), image_data_url);
    }

    let (cx, cy) = get_cursor_physical_pos();
    let (wa_x, wa_y, wa_w, wa_h, scale) = monitor_work_area_for_point(&pin_win, cx, cy);
    let phys_w = (logical_w * scale).round() as i32;
    let phys_h = (logical_h * scale).round() as i32;

    let target_x = x
        .unwrap_or(cx - phys_w / 2)
        .clamp(wa_x + 8, (wa_x + wa_w - phys_w - 8).max(wa_x + 8));
    let target_y = y
        .unwrap_or(cy - phys_h / 2)
        .clamp(wa_y + 8, (wa_y + wa_h - phys_h - 8).max(wa_y + 8));

    set_window_rect_atomic(
        &pin_win,
        target_x,
        target_y,
        phys_w.max(80) as u32,
        phys_h.max(60) as u32,
        false,
        true,
    );
    let _ = pin_win.set_focus();

    let app_cleanup = app.clone();
    let id_cleanup = pin_id.clone();
    pin_win.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            if let Some(st) = app_cleanup.try_state::<AppState>() {
                if let Ok(mut map) = st.pin_images.lock() {
                    map.remove(&id_cleanup);
                }
            }
        }
    });

    Ok(pin_id)
}
