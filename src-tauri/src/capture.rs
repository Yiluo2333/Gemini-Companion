use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, ImageEncoder};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureWindowRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedScreenData {
    pub image_data_url: String,
    pub monitor_x: i32,
    pub monitor_y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    pub quick_send: bool,
    pub window_rects: Vec<CaptureWindowRect>,
}

#[cfg(windows)]
pub fn get_cursor_physical_pos() -> (i32, i32) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) != 0 {
            (pt.x, pt.y)
        } else {
            (200, 200)
        }
    }
}

#[cfg(not(windows))]
pub fn get_cursor_physical_pos() -> (i32, i32) {
    (200, 200)
}

#[cfg(windows)]
pub fn set_cursor_physical_pos(x: i32, y: i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos;
    unsafe {
        let _ = SetCursorPos(x, y);
    }
}

#[cfg(not(windows))]
pub fn set_cursor_physical_pos(_x: i32, _y: i32) {}

#[cfg(windows)]
pub fn enumerate_monitor_window_rects(
    mon_x: i32,
    mon_y: i32,
    mon_w: u32,
    mon_h: u32,
) -> Vec<CaptureWindowRect> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
    };

    struct EnumContext {
        mon_left: i32,
        mon_top: i32,
        mon_right: i32,
        mon_bottom: i32,
        self_pid: u32,
        opaque_covers: Vec<RECT>,
        results: Vec<CaptureWindowRect>,
    }

    unsafe extern "system" fn enum_window_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumContext);

        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == ctx.self_pid {
            return BOOL(1);
        }

        let mut cloaked: u32 = 0;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut _ as *mut _,
            std::mem::size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return BOOL(1);
        }

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let is_layered = (ex_style & WS_EX_LAYERED.0) != 0;
        let is_transparent = (ex_style & WS_EX_TRANSPARENT.0) != 0;
        if is_layered && is_transparent {
            return BOOL(1);
        }

        let mut class_buf = [0u16; 128];
        let cls_len = GetClassNameW(hwnd, &mut class_buf);
        let class_name = if cls_len > 0 {
            String::from_utf16_lossy(&class_buf[..cls_len as usize])
        } else {
            String::new()
        };
        if matches!(
            class_name.as_str(),
            "Progman" | "WorkerW" | "SysShadow" | "TaskListThumbnailWnd"
        ) {
            return BOOL(1);
        }

        let mut rect = RECT::default();
        let got_dwm = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut _ as *mut _,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok();
        if !got_dwm && GetWindowRect(hwnd, &mut rect).is_err() {
            return BOOL(1);
        }

        let raw_w = rect.right - rect.left;
        let raw_h = rect.bottom - rect.top;
        if raw_w < 24 || raw_h < 24 {
            return BOOL(1);
        }

        let clip_left = rect.left.max(ctx.mon_left);
        let clip_top = rect.top.max(ctx.mon_top);
        let clip_right = rect.right.min(ctx.mon_right);
        let clip_bottom = rect.bottom.min(ctx.mon_bottom);
        if clip_right - clip_left < 24 || clip_bottom - clip_top < 24 {
            return BOOL(1);
        }

        let clipped = RECT {
            left: clip_left,
            top: clip_top,
            right: clip_right,
            bottom: clip_bottom,
        };

        // Cull background windows that are 100% occluded by a single higher-Z-order opaque window
        let fully_occluded = ctx.opaque_covers.iter().any(|cov| {
            cov.left <= clipped.left
                && cov.top <= clipped.top
                && cov.right >= clipped.right
                && cov.bottom >= clipped.bottom
        });
        if fully_occluded {
            return BOOL(1);
        }

        let mut title_buf = [0u16; 256];
        let title_len = GetWindowTextW(hwnd, &mut title_buf);
        let mut title = if title_len > 0 {
            String::from_utf16_lossy(&title_buf[..title_len as usize])
                .trim()
                .to_string()
        } else {
            String::new()
        };
        if title.is_empty() {
            let is_taskbar = matches!(
                class_name.as_str(),
                "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            );
            if (ex_style & WS_EX_NOACTIVATE.0) != 0 && !is_taskbar {
                return BOOL(1);
            }
            title = if is_taskbar {
                "Windows 任务栏".to_string()
            } else {
                class_name
            };
        }

        ctx.results.push(CaptureWindowRect {
            x: clipped.left - ctx.mon_left,
            y: clipped.top - ctx.mon_top,
            width: (clipped.right - clipped.left) as u32,
            height: (clipped.bottom - clipped.top) as u32,
            title,
        });

        if !is_layered {
            ctx.opaque_covers.push(clipped);
        }

        BOOL(1)
    }

    let mut ctx = EnumContext {
        mon_left: mon_x,
        mon_top: mon_y,
        mon_right: mon_x + (mon_w as i32),
        mon_bottom: mon_y + (mon_h as i32),
        self_pid: std::process::id(),
        opaque_covers: Vec::with_capacity(24),
        results: Vec::with_capacity(24),
    };

    unsafe {
        let _ = EnumWindows(
            Some(enum_window_proc),
            LPARAM(&mut ctx as *mut EnumContext as isize),
        );
    }

    ctx.results
}

#[cfg(not(windows))]
pub fn enumerate_monitor_window_rects(
    _mon_x: i32,
    _mon_y: i32,
    _mon_w: u32,
    _mon_h: u32,
) -> Vec<CaptureWindowRect> {
    Vec::new()
}

#[cfg(windows)]
pub fn capture_rect_png_data_url(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Result<String, String> {
    use std::ptr::null_mut;
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
        DIB_RGB_COLORS, SRCCOPY,
    };

    if width == 0 || height == 0 {
        return Err("Invalid capture dimensions".into());
    }

    let w_i32 = width as i32;
    let h_i32 = height as i32;

    let mut bgra = vec![0u8; (width as usize) * (height as usize) * 4];

    unsafe {
        let hdc_screen = GetDC(null_mut());
        if hdc_screen.is_null() {
            return Err("Failed to acquire screen DC".into());
        }

        let hdc_mem = CreateCompatibleDC(hdc_screen);
        if hdc_mem.is_null() {
            ReleaseDC(null_mut(), hdc_screen);
            return Err("Failed to create compatible DC".into());
        }

        let hbitmap = CreateCompatibleBitmap(hdc_screen, w_i32, h_i32);
        if hbitmap.is_null() {
            DeleteDC(hdc_mem);
            ReleaseDC(null_mut(), hdc_screen);
            return Err("Failed to create compatible bitmap".into());
        }

        let old_obj = SelectObject(hdc_mem, hbitmap);
        let blt_ok = BitBlt(
            hdc_mem,
            0,
            0,
            w_i32,
            h_i32,
            hdc_screen,
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );

        if blt_ok == 0 {
            SelectObject(hdc_mem, old_obj);
            DeleteObject(hbitmap);
            DeleteDC(hdc_mem);
            ReleaseDC(null_mut(), hdc_screen);
            return Err("BitBlt screen capture failed".into());
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w_i32,
                biHeight: -h_i32, // top-down DIB
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [std::mem::zeroed()],
        };

        let lines = GetDIBits(
            hdc_mem,
            hbitmap,
            0,
            height,
            bgra.as_mut_ptr() as *mut _,
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old_obj);
        DeleteObject(hbitmap);
        DeleteDC(hdc_mem);
        ReleaseDC(null_mut(), hdc_screen);

        if lines == 0 {
            return Err("GetDIBits failed to read pixel buffer".into());
        }
    }

    // Convert BGRA -> RGBA in place (auto-vectorizable tight loop)
    for px in bgra.chunks_exact_mut(4) {
        let b = px[0];
        px[0] = px[2];
        px[2] = b;
        px[3] = 255;
    }

    // Fast non-filtered PNG encoding (~10x faster on 4K desktops than default adaptive filter)
    let mut png_bytes = Vec::with_capacity((width as usize) * (height as usize) * 2);
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(&bgra, width, height, ColorType::Rgba8.into())
        .map_err(|e| format!("PNG encode error: {e}"))?;

    let b64 = BASE64.encode(&png_bytes);
    Ok(format!("data:image/png;base64,{b64}"))
}

#[cfg(not(windows))]
pub fn capture_rect_png_data_url(
    _x: i32,
    _y: i32,
    _width: u32,
    _height: u32,
) -> Result<String, String> {
    Err("Screen capture implemented for Windows".into())
}
