use arboard::{Clipboard, ImageData};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ColorType, DynamicImage, ImageEncoder};
use serde::Serialize;
use std::borrow::Cow;
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImageStatus {
    pub has_image: bool,
    pub hash: String,
    pub width: usize,
    pub height: usize,
}

static CLIPBOARD_SEQ_CACHE: OnceLock<Mutex<(u32, ClipboardImageStatus)>> = OnceLock::new();

fn hash_image_sample(width: usize, height: usize, bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in width.to_le_bytes().iter().chain(height.to_le_bytes().iter()) {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let step = (bytes.len() / 512).max(1);
    for b in bytes.iter().step_by(step) {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", hash)
}

#[cfg(windows)]
pub fn get_clipboard_sequence_number() -> u32 {
    unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() }
}

#[cfg(not(windows))]
pub fn get_clipboard_sequence_number() -> u32 {
    0
}

pub fn inspect_clipboard_image() -> ClipboardImageStatus {
    let seq = get_clipboard_sequence_number();
    let cache_mutex = CLIPBOARD_SEQ_CACHE.get_or_init(|| {
        Mutex::new((
            0,
            ClipboardImageStatus {
                has_image: false,
                hash: String::new(),
                width: 0,
                height: 0,
            },
        ))
    });

    if seq != 0 {
        if let Ok(guard) = cache_mutex.lock() {
            if guard.0 == seq {
                return guard.1.clone();
            }
        }
    }

    let mut status = ClipboardImageStatus {
        has_image: false,
        hash: String::new(),
        width: 0,
        height: 0,
    };

    if let Ok(mut cb) = Clipboard::new() {
        if let Ok(img) = cb.get_image() {
            if img.width > 0 && img.height > 0 {
                let hash = hash_image_sample(img.width, img.height, img.bytes.as_ref());
                status = ClipboardImageStatus {
                    has_image: true,
                    hash,
                    width: img.width,
                    height: img.height,
                };
            }
        }
    }

    if seq != 0 {
        if let Ok(mut guard) = cache_mutex.lock() {
            *guard = (seq, status.clone());
        }
    }

    status
}

pub fn read_clipboard_image_data_url() -> Result<String, String> {
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard open error: {e}"))?;
    let img = cb
        .get_image()
        .map_err(|e| format!("No image in clipboard: {e}"))?;

    let mut png_bytes = Vec::with_capacity(img.width * img.height);
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(
            img.bytes.as_ref(),
            img.width as u32,
            img.height as u32,
            ColorType::Rgba8.into(),
        )
        .map_err(|e| format!("Clipboard PNG encode error: {e}"))?;

    let b64 = BASE64.encode(&png_bytes);
    Ok(format!("data:image/png;base64,{b64}"))
}

pub fn decode_image_data_url(image_data_url: &str) -> Result<DynamicImage, String> {
    let trimmed = image_data_url.trim();
    if trimmed.is_empty() {
        return Err("Empty image data URL".into());
    }
    let b64_payload = match trimmed.find(',') {
        Some(idx) if trimmed[..idx].contains("base64") => &trimmed[idx + 1..],
        _ => trimmed,
    };
    let clean_b64: String = b64_payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let raw_bytes = BASE64
        .decode(clean_b64.as_bytes())
        .map_err(|e| format!("Base64 decode error: {e}"))?;
    image::load_from_memory(&raw_bytes).map_err(|e| format!("Image decode error: {e}"))
}

pub fn encode_image_data_url_to_png_bytes(image_data_url: &str) -> Result<Vec<u8>, String> {
    let trimmed = image_data_url.trim();
    if let Some(rest) = trimmed.strip_prefix("data:image/png;base64,") {
        let clean: String = rest.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        if let Ok(bytes) = BASE64.decode(clean.as_bytes()) {
            if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
                return Ok(bytes);
            }
        }
    }

    let dyn_img = decode_image_data_url(trimmed)?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut png_bytes = Vec::with_capacity((w as usize) * (h as usize));
    let encoder =
        PngEncoder::new_with_quality(&mut png_bytes, CompressionType::Fast, FilterType::NoFilter);
    encoder
        .write_image(rgba.as_raw(), w, h, ColorType::Rgba8.into())
        .map_err(|e| format!("PNG encode error: {e}"))?;
    Ok(png_bytes)
}

pub fn copy_image_data_url_to_clipboard_internal(image_data_url: &str) -> Result<(), String> {
    let dyn_img = decode_image_data_url(image_data_url)?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard open error: {e}"))?;
    cb.set_image(ImageData {
        width: w as usize,
        height: h as usize,
        bytes: Cow::Borrowed(rgba.as_raw()),
    })
    .map_err(|e| format!("Clipboard set_image error: {e}"))?;
    Ok(())
}

fn sanitize_windows_filename(
    raw: &str,
    fallback_stem: &str,
    fallback_ext: &str,
) -> (String, String) {
    let trimmed = raw.trim().trim_end_matches(['.', ' ']);
    let (raw_stem, raw_ext) = match trimmed.rfind('.') {
        Some(idx) if idx > 0 && idx + 1 < trimmed.len() => (&trimmed[..idx], &trimmed[idx + 1..]),
        _ => (trimmed, fallback_ext),
    };

    let clean_ext: String = raw_ext
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    let final_ext = if clean_ext.is_empty() {
        fallback_ext.to_string()
    } else {
        clean_ext
    };

    let mut clean_stem: String = raw_stem
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                c
            }
        })
        .collect::<String>()
        .trim()
        .trim_end_matches(['.', ' '])
        .chars()
        .take(140)
        .collect();

    if clean_stem.is_empty() {
        clean_stem = fallback_stem.to_string();
    }

    (format!("{clean_stem}.{final_ext}"), final_ext)
}

#[cfg(windows)]
struct StaComGuard {
    should_uninit: bool,
}

#[cfg(windows)]
impl StaComGuard {
    fn new() -> Self {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self {
            should_uninit: hr.is_ok(),
        }
    }
}

#[cfg(windows)]
impl Drop for StaComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                windows::Win32::System::Com::CoUninitialize();
            }
        }
    }
}

#[cfg(windows)]
fn resolve_valid_owner_hwnd(owner_hwnd: Option<isize>) -> windows::Win32::Foundation::HWND {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;
    if let Some(raw) = owner_hwnd {
        if raw != 0 {
            let candidate = HWND(raw as *mut _);
            if unsafe { IsWindow(Some(candidate)).as_bool() } {
                return candidate;
            }
        }
    }
    HWND::default()
}

#[cfg(windows)]
pub fn save_image_data_url_dialog(
    owner_hwnd: Option<isize>,
    image_data_url: &str,
) -> Result<Option<String>, String> {
    use windows::core::PWSTR;
    use windows::Win32::UI::Controls::Dialogs::{
        GetSaveFileNameW, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };

    let png_bytes = encode_image_data_url_to_png_bytes(image_data_url)?;
    let _com = StaComGuard::new();

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let default_name = format!("Gemini_Capture_{ts}.png");

    let mut file_buf = vec![0u16; 2048];
    for (i, u) in default_name.encode_utf16().enumerate() {
        if i + 1 < file_buf.len() {
            file_buf[i] = u;
        }
    }

    let filter: Vec<u16> = "PNG 图片 (*.png)\0*.png\0所有文件 (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let def_ext: Vec<u16> = "png\0".encode_utf16().collect();
    let title: Vec<u16> = "保存截图\0".encode_utf16().collect();

    let initial_dir_wide: Option<Vec<u16>> = std::env::var_os("USERPROFILE").map(|p| {
        let base = std::path::PathBuf::from(p);
        let dir = if base.join("Pictures").is_dir() {
            base.join("Pictures")
        } else if base.join("Desktop").is_dir() {
            base.join("Desktop")
        } else {
            base
        };
        let mut v: Vec<u16> = dir.to_string_lossy().encode_utf16().collect();
        v.push(0);
        v
    });

    let accepted = unsafe {
        let mut ofn = OPENFILENAMEW {
            lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
            hwndOwner: resolve_valid_owner_hwnd(owner_hwnd),
            lpstrFilter: windows::core::PCWSTR(filter.as_ptr()),
            lpstrFile: PWSTR(file_buf.as_mut_ptr()),
            nMaxFile: file_buf.len() as u32,
            lpstrTitle: windows::core::PCWSTR(title.as_ptr()),
            lpstrDefExt: windows::core::PCWSTR(def_ext.as_ptr()),
            Flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            ..Default::default()
        };
        if let Some(ref dir_w) = initial_dir_wide {
            ofn.lpstrInitialDir = windows::core::PCWSTR(dir_w.as_ptr());
        }
        GetSaveFileNameW(&mut ofn).as_bool()
    };

    if !accepted {
        return Ok(None);
    }

    let nul_pos = file_buf
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(file_buf.len());
    let chosen_path = String::from_utf16_lossy(&file_buf[..nul_pos]);
    if chosen_path.trim().is_empty() {
        return Ok(None);
    }

    std::fs::write(&chosen_path, &png_bytes)
        .map_err(|e| format!("Failed to save image to '{chosen_path}': {e}"))?;
    Ok(Some(chosen_path))
}

#[cfg(not(windows))]
pub fn save_image_data_url_dialog(
    _owner_hwnd: Option<isize>,
    _image_data_url: &str,
) -> Result<Option<String>, String> {
    Err("Save dialog is only implemented on Windows".into())
}

#[cfg(windows)]
pub fn save_text_file_dialog(
    owner_hwnd: Option<isize>,
    default_filename: &str,
    content: &str,
) -> Result<Option<String>, String> {
    use windows::core::PWSTR;
    use windows::Win32::UI::Controls::Dialogs::{
        GetSaveFileNameW, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };

    let _com = StaComGuard::new();
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let fallback_stem = format!("Gemini_Export_{ts}");
    let (safe_filename, ext) = sanitize_windows_filename(default_filename, &fallback_stem, "md");

    let mut file_buf = vec![0u16; 2048];
    for (i, u) in safe_filename.encode_utf16().enumerate() {
        if i + 1 < file_buf.len() {
            file_buf[i] = u;
        }
    }

    let filter_str = match ext.as_str() {
        "md" | "markdown" => {
            "Markdown 文档 (*.md)\0*.md\0文本文件 (*.txt)\0*.txt\0所有文件 (*.*)\0*.*\0\0"
                .to_string()
        }
        "txt" => "文本文件 (*.txt)\0*.txt\0所有文件 (*.*)\0*.*\0\0".to_string(),
        other => {
            let upper = other.to_ascii_uppercase();
            format!(
                "{upper} 文件 (*.{other})\0*.{other}\0文本文件 (*.txt)\0*.txt\0所有文件 (*.*)\0*.*\0\0"
            )
        }
    };
    let filter: Vec<u16> = filter_str.encode_utf16().collect();
    let def_ext: Vec<u16> = format!("{ext}\0").encode_utf16().collect();
    let title: Vec<u16> = "导出文件\0".encode_utf16().collect();

    let initial_dir_wide: Option<Vec<u16>> = std::env::var_os("USERPROFILE").map(|p| {
        let base = std::path::PathBuf::from(p);
        let dir = if base.join("Desktop").is_dir() {
            base.join("Desktop")
        } else if base.join("Documents").is_dir() {
            base.join("Documents")
        } else {
            base
        };
        let mut v: Vec<u16> = dir.to_string_lossy().encode_utf16().collect();
        v.push(0);
        v
    });

    let accepted = unsafe {
        let mut ofn = OPENFILENAMEW {
            lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
            hwndOwner: resolve_valid_owner_hwnd(owner_hwnd),
            lpstrFilter: windows::core::PCWSTR(filter.as_ptr()),
            lpstrFile: PWSTR(file_buf.as_mut_ptr()),
            nMaxFile: file_buf.len() as u32,
            lpstrTitle: windows::core::PCWSTR(title.as_ptr()),
            lpstrDefExt: windows::core::PCWSTR(def_ext.as_ptr()),
            Flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR,
            ..Default::default()
        };
        if let Some(ref dir_w) = initial_dir_wide {
            ofn.lpstrInitialDir = windows::core::PCWSTR(dir_w.as_ptr());
        }
        GetSaveFileNameW(&mut ofn).as_bool()
    };

    if !accepted {
        return Ok(None);
    }

    let nul_pos = file_buf
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(file_buf.len());
    let chosen_path = String::from_utf16_lossy(&file_buf[..nul_pos]);
    if chosen_path.trim().is_empty() {
        return Ok(None);
    }

    std::fs::write(&chosen_path, content.as_bytes())
        .map_err(|e| format!("Failed to write file '{chosen_path}': {e}"))?;
    Ok(Some(chosen_path))
}

#[cfg(not(windows))]
pub fn save_text_file_dialog(
    _owner_hwnd: Option<isize>,
    _default_filename: &str,
    _content: &str,
) -> Result<Option<String>, String> {
    Err("Save dialog is only implemented on Windows".into())
}

pub fn copy_plain_text_to_clipboard_internal(text: &str) -> Result<(), String> {
    let mut last_err = String::from("Clipboard unavailable");
    for attempt in 0..8 {
        match Clipboard::new() {
            Ok(mut cb) => match cb.set_text(text.to_owned()) {
                Ok(()) => return Ok(()),
                Err(e) => last_err = format!("Clipboard set_text error: {e}"),
            },
            Err(e) => last_err = format!("Clipboard open error: {e}"),
        }
        if attempt + 1 < 8 {
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    Err(last_err)
}

pub fn read_clipboard_text() -> Option<String> {
    for attempt in 0..8 {
        if let Ok(mut cb) = Clipboard::new() {
            match cb.get_text() {
                Ok(txt) => {
                    return if txt.trim().is_empty() {
                        None
                    } else {
                        Some(txt)
                    };
                }
                Err(arboard::Error::ContentNotAvailable) if attempt >= 2 => {
                    return None;
                }
                Err(_) => {}
            }
        }
        if attempt + 1 < 8 {
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    None
}

#[cfg(windows)]
mod win_clip_guard {
    use std::ptr::copy_nonoverlapping;
    use windows::core::w;
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData, OpenClipboard,
        RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE,
    };

    const MAX_FORMAT_BYTES: usize = 64 * 1024 * 1024;
    const MAX_TOTAL_SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;

    fn is_hglobal_safe_format(fmt: u32) -> bool {
        // Standard HGLOBAL-backed formats:
        // 1=CF_TEXT, 7=CF_OEMTEXT, 8=CF_DIB, 13=CF_UNICODETEXT, 15=CF_HDROP (copied files!),
        // 16=CF_LOCALE, 17=CF_DIBV5, plus registered formats >= 0xC000 ("PNG", "HTML Format", "Rich Text Format", etc.)
        // Excludes GDI handle formats like CF_BITMAP(2), CF_METAFILEPICT(3), CF_PALETTE(9), CF_ENHMETAFILE(14),
        // which Windows synthesizes automatically from CF_DIB / CF_DIBV5.
        matches!(fmt, 1 | 7 | 8 | 13 | 15 | 16 | 17) || (0xC000..=0xFFFF).contains(&fmt)
    }

    fn open_clipboard_with_retry() -> bool {
        for _ in 0..8 {
            if unsafe { OpenClipboard(Some(HWND::default())).is_ok() } {
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        false
    }

    pub fn snapshot_clipboard_formats() -> Option<Vec<(u32, Vec<u8>)>> {
        if !open_clipboard_with_retry() {
            return None;
        }

        let mut items: Vec<(u32, Vec<u8>)> = Vec::new();
        let mut total_bytes: usize = 0;
        unsafe {
            let ignore_f1 = RegisterClipboardFormatW(w!(
                "ExcludeClipboardContentFromMonitorProcessing"
            ));
            let ignore_f2 = RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory"));
            let ignore_f3 = RegisterClipboardFormatW(w!("CanUploadToCloudClipboard"));

            let mut fmt = EnumClipboardFormats(0);
            while fmt != 0 {
                if fmt != ignore_f1
                    && fmt != ignore_f2
                    && fmt != ignore_f3
                    && is_hglobal_safe_format(fmt)
                {
                    if let Ok(handle) = GetClipboardData(fmt) {
                        let hmem = HGLOBAL(handle.0);
                        if !hmem.0.is_null() {
                            let size = GlobalSize(hmem);
                            if size > 0
                                && size <= MAX_FORMAT_BYTES
                                && total_bytes.saturating_add(size) <= MAX_TOTAL_SNAPSHOT_BYTES
                            {
                                let ptr = GlobalLock(hmem);
                                if !ptr.is_null() {
                                    let mut buf = vec![0u8; size];
                                    copy_nonoverlapping(ptr as *const u8, buf.as_mut_ptr(), size);
                                    let _ = GlobalUnlock(hmem);
                                    total_bytes = total_bytes.saturating_add(size);
                                    items.push((fmt, buf));
                                }
                            }
                        }
                    }
                }
                fmt = EnumClipboardFormats(fmt);
            }
            let _ = CloseClipboard();
        }
        Some(items)
    }

    unsafe fn set_hglobal_bytes(fmt: u32, data: &[u8]) {
        if data.is_empty() {
            return;
        }
        if let Ok(hmem) = GlobalAlloc(GMEM_MOVEABLE, data.len()) {
            let dst = GlobalLock(hmem);
            if !dst.is_null() {
                copy_nonoverlapping(data.as_ptr(), dst as *mut u8, data.len());
                let _ = GlobalUnlock(hmem);
                if SetClipboardData(fmt, Some(HANDLE(hmem.0))).is_err() {
                    let _ = GlobalFree(Some(hmem));
                }
            } else {
                let _ = GlobalFree(Some(hmem));
            }
        }
    }

    pub fn restore_clipboard_formats_silently(snapshot: &[(u32, Vec<u8>)]) {
        if !open_clipboard_with_retry() {
            return;
        }
        unsafe {
            let _ = EmptyClipboard();

            // Tag clipboard operation so Windows Win+V / Cloud Clipboard & 3rd-party monitors ignore this restore
            let f_exclude =
                RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing"));
            let f_hist = RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory"));
            let f_cloud = RegisterClipboardFormatW(w!("CanUploadToCloudClipboard"));
            let zero_dword = 0u32.to_le_bytes();
            if f_exclude != 0 {
                set_hglobal_bytes(f_exclude, &zero_dword);
            }
            if f_hist != 0 {
                set_hglobal_bytes(f_hist, &zero_dword);
            }
            if f_cloud != 0 {
                set_hglobal_bytes(f_cloud, &zero_dword);
            }

            for (fmt, bytes) in snapshot {
                set_hglobal_bytes(*fmt, bytes);
            }

            let _ = CloseClipboard();
        }
    }

    pub fn set_unicode_text_silently(text: &str) -> bool {
        if !open_clipboard_with_retry() {
            return false;
        }
        unsafe {
            let _ = EmptyClipboard();

            let f_exclude =
                RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing"));
            let f_hist = RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory"));
            let f_cloud = RegisterClipboardFormatW(w!("CanUploadToCloudClipboard"));
            let zero_dword = 0u32.to_le_bytes();
            if f_exclude != 0 {
                set_hglobal_bytes(f_exclude, &zero_dword);
            }
            if f_hist != 0 {
                set_hglobal_bytes(f_hist, &zero_dword);
            }
            if f_cloud != 0 {
                set_hglobal_bytes(f_cloud, &zero_dword);
            }

            let mut utf16: Vec<u16> = text.encode_utf16().collect();
            utf16.push(0);
            let byte_slice =
                std::slice::from_raw_parts(utf16.as_ptr() as *const u8, utf16.len() * 2);
            set_hglobal_bytes(13, byte_slice); // 13 = CF_UNICODETEXT

            let _ = CloseClipboard();
        }
        true
    }

    pub fn clipboard_has_trailing_paragraph_mark() -> bool {
        if !open_clipboard_with_retry() {
            return false;
        }
        let mut has_para_break = false;
        unsafe {
            let f_html = RegisterClipboardFormatW(w!("HTML Format"));
            if f_html != 0 {
                if let Ok(handle) = GetClipboardData(f_html) {
                    let hmem = HGLOBAL(handle.0);
                    if !hmem.0.is_null() {
                        let size = GlobalSize(hmem).min(512 * 1024);
                        if size > 0 {
                            let ptr = GlobalLock(hmem);
                            if !ptr.is_null() {
                                let slice = std::slice::from_raw_parts(ptr as *const u8, size);
                                let raw_html = String::from_utf8_lossy(slice);
                                let _ = GlobalUnlock(hmem);
                                let lower = raw_html.to_ascii_lowercase();
                                if let Some(end_idx) = lower.rfind("<!--endfragment-->") {
                                    let before_end = lower[..end_idx].trim_end();
                                    if before_end.ends_with("</p>")
                                        || before_end.ends_with("</div>")
                                        || before_end.ends_with("</li>")
                                        || before_end.ends_with("</h1>")
                                        || before_end.ends_with("</h2>")
                                        || before_end.ends_with("</h3>")
                                        || before_end.ends_with("</h4>")
                                    {
                                        has_para_break = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if !has_para_break {
                let f_rtf = RegisterClipboardFormatW(w!("Rich Text Format"));
                if f_rtf != 0 {
                    if let Ok(handle) = GetClipboardData(f_rtf) {
                        let hmem = HGLOBAL(handle.0);
                        if !hmem.0.is_null() {
                            let size = GlobalSize(hmem).min(512 * 1024);
                            if size > 0 {
                                let ptr = GlobalLock(hmem);
                                if !ptr.is_null() {
                                    let slice = std::slice::from_raw_parts(ptr as *const u8, size);
                                    let nul_pos =
                                        slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
                                    let rtf_str =
                                        String::from_utf8_lossy(&slice[..nul_pos]).trim_end().to_string();
                                    let _ = GlobalUnlock(hmem);
                                    if let Some(without_brace) = rtf_str.strip_suffix('}') {
                                        let tail = without_brace.trim_end();
                                        if tail.ends_with("\\par") {
                                            has_para_break = true;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let _ = CloseClipboard();
        }
        has_para_break
    }
}

#[cfg(windows)]
fn simulate_ctrl_c() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
        VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU,
        VK_RSHIFT, VK_RWIN, VK_SHIFT,
    };

    fn key_event(vk: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    unsafe {
        let is_down = |vk: u16| (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;

        // Tap VK_LCONTROL down+up if Alt is currently held to suppress Windows SC_KEYMENU
        // menu-bar focus steal when the user releases Alt after pressing Alt+P.
        if is_down(VK_MENU) || is_down(VK_LMENU) || is_down(VK_RMENU) {
            let mask_tap = [
                key_event(VK_LCONTROL, false),
                key_event(VK_LCONTROL, true),
            ];
            SendInput(
                mask_tap.len() as u32,
                mask_tap.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
        }

        // Wait up to ~660ms (44 * 15ms) for physical Alt, Shift, Win, and 0-9 / A-Z
        // to be physically released before sending Ctrl+C.
        for _ in 0..44 {
            let alt_down = is_down(VK_MENU) || is_down(VK_LMENU) || is_down(VK_RMENU);
            let shift_down = is_down(VK_SHIFT) || is_down(VK_LSHIFT) || is_down(VK_RSHIFT);
            let win_down = is_down(VK_LWIN) || is_down(VK_RWIN);
            let alnum_down = (b'0'..=b'9')
                .chain(b'A'..=b'Z')
                .any(|vk| is_down(vk as u16));
            if !alt_down && !shift_down && !win_down && !alnum_down {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }

        if crate::uia::is_foreground_own_process() || crate::uia::is_foreground_terminal_window() {
            return;
        }

        let mut release_inputs: Vec<INPUT> = Vec::new();
        for vk in [
            VK_MENU,
            VK_LMENU,
            VK_RMENU,
            VK_SHIFT,
            VK_LSHIFT,
            VK_RSHIFT,
            VK_CONTROL,
            VK_LCONTROL,
            VK_RCONTROL,
            VK_LWIN,
            VK_RWIN,
        ] {
            if is_down(vk) {
                release_inputs.push(key_event(vk, true));
            }
        }
        for vk in (b'0'..=b'9').chain(b'A'..=b'Z') {
            if is_down(vk as u16) {
                release_inputs.push(key_event(vk as u16, true));
            }
        }

        if !release_inputs.is_empty() {
            SendInput(
                release_inputs.len() as u32,
                release_inputs.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            );
            std::thread::sleep(Duration::from_millis(16));
        } else {
            std::thread::sleep(Duration::from_millis(8));
        }

        let copy_seq = [
            key_event(VK_LCONTROL, false),
            key_event(b'C' as u16, false),
            key_event(b'C' as u16, true),
            key_event(VK_LCONTROL, true),
        ];
        SendInput(
            copy_seq.len() as u32,
            copy_seq.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );
    }
}

#[cfg(windows)]
fn ocr_context_around_cursor(sel_text: &str) -> (Option<String>, Option<String>, Option<String>) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };

    if sel_text.chars().count() > 140 {
        return (None, None, None);
    }

    let (cx, cy) = crate::capture::get_cursor_physical_pos();
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    if vw <= 100 || vh <= 100 {
        return (None, None, None);
    }

    let crop_w = 760.min(vw);
    let crop_h = 220.min(vh);
    let rx = (cx - crop_w / 2).clamp(vx, (vx + vw - crop_w).max(vx));
    let ry = (cy - crop_h / 2).clamp(vy, (vy + vh - crop_h).max(vy));

    let Ok(data_url) =
        crate::capture::capture_rect_png_data_url(rx, ry, crop_w as u32, crop_h as u32)
    else {
        return (None, None, None);
    };
    let Ok(ocr_raw) = crate::ocr::recognize_image_data_url(&data_url) else {
        return (None, None, None);
    };

    let cleaned = ocr_raw.trim().to_string();
    let sel_trim = sel_text.trim();
    if cleaned.is_empty() || cleaned == sel_trim || cleaned.chars().count() <= sel_trim.chars().count()
    {
        return (None, None, None);
    }

    if let Some(byte_idx) = cleaned.find(sel_trim) {
        let pre = &cleaned[..byte_idx];
        let suf = &cleaned[byte_idx + sel_trim.len()..];
        let pre_opt = if pre.trim().is_empty() {
            None
        } else {
            Some(pre.to_string())
        };
        let suf_opt = if suf.trim().is_empty() {
            None
        } else {
            Some(suf.to_string())
        };
        return (pre_opt, suf_opt, Some(cleaned));
    }

    (None, None, Some(cleaned))
}

/// Reads currently selected screen text AND surrounding context safely:
/// 1) Zero-clipboard Windows UI Automation (`IUIAutomationTextPattern::GetSelection` + cloned `ITextRange` ±220 chars) first;
/// 2) Skips `Ctrl+C` fallback on terminal/console windows to prevent accidental `SIGINT`;
/// 3) Uses `GetClipboardSequenceNumber` + full multi-format HGLOBAL snapshot/restore
///    with Win+V history suppression, plus local offline cursor-strip OCR context fallback.
pub fn grab_selected_screen_rich(app: &tauri::AppHandle) -> Option<crate::uia::RichSelectionData> {
    let Some(state) = app.try_state::<crate::windows::AppState>() else {
        return None;
    };
    if state
        .selection_grab_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return None;
    }
    let _in_flight_guard = crate::windows::AtomicFlagResetGuard(&state.selection_grab_in_flight);

    if let Some(rich_uia) = crate::uia::grab_rich_selection_via_uia() {
        return Some(rich_uia);
    }

    if crate::uia::is_foreground_own_process() || crate::uia::is_foreground_terminal_window() {
        return None;
    }

    #[cfg(windows)]
    {
        let (source_hwnd, source_title, source_process) = crate::uia::get_foreground_window_meta();
        let snapshot = win_clip_guard::snapshot_clipboard_formats();
        let seq_before = get_clipboard_sequence_number();

        simulate_ctrl_c();

        let mut changed = false;
        for _ in 0..16 {
            std::thread::sleep(Duration::from_millis(16));
            let cur_seq = get_clipboard_sequence_number();
            if cur_seq != seq_before {
                changed = true;
                break;
            }
        }

        if !changed {
            // Target app did not write to clipboard -> nothing selected, original clipboard untouched!
            return None;
        }

        let mut captured = read_clipboard_text();
        if let Some(ref mut s) = captured {
            if !s.ends_with(['\n', '\r']) && win_clip_guard::clipboard_has_trailing_paragraph_mark()
            {
                s.push_str("\r\n");
            }
        }

        if let Some(ref saved_formats) = snapshot {
            win_clip_guard::restore_clipboard_formats_silently(saved_formats);
        }

        let text = captured?;
        if text.trim().is_empty() {
            return None;
        }

        let (prefix_context, suffix_context, surrounding_context) = ocr_context_around_cursor(&text);
        Some(crate::uia::RichSelectionData {
            text,
            prefix_context,
            suffix_context,
            surrounding_context,
            source_title,
            source_process,
            source_hwnd,
        })
    }

    #[cfg(not(windows))]
    {
        None
    }
}

/// Focuses the original source `HWND`, pastes `text` over the active selection via `Ctrl+V`
/// without polluting Windows clipboard history, and restores the user's prior clipboard snapshot.
pub fn paste_text_to_hwnd_preserving_clipboard(
    target_hwnd: isize,
    text: &str,
) -> Result<(), String> {
    if text.is_empty() {
        return Err("Empty replacement text".into());
    }
    if target_hwnd == 0 {
        return Err("Missing target window handle".into());
    }
    if crate::uia::is_hwnd_own_process(target_hwnd) {
        return Err("Target window belongs to companion process".into());
    }

    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
        use windows::Win32::UI::WindowsAndMessaging::{
            BringWindowToTop, GetAncestor, GetForegroundWindow, GetGUIThreadInfo, GetWindow,
            GetWindowThreadProcessId, IsIconic, IsWindow, SendMessageTimeoutW,
            SetForegroundWindow, ShowWindow, SwitchToThisWindow, GA_ROOT, GUITHREADINFO, GW_CHILD,
            SMTO_ABORTIFHUNG, SW_RESTORE, WM_PASTE,
        };
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
            KEYEVENTF_KEYUP, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU,
            VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_SHIFT,
        };

        fn key_ev(vk: u16, up: bool) -> INPUT {
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: vk,
                        wScan: 0,
                        dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            }
        }

        unsafe {
            let hwnd = HWND(target_hwnd as *mut _);
            if !IsWindow(Some(hwnd)).as_bool() {
                return Err("Source window has already been closed".into());
            }
            let target_root = {
                let r = GetAncestor(hwnd, GA_ROOT);
                if r.0.is_null() { hwnd } else { r }
            };

            let is_target_foreground = || {
                let fg = GetForegroundWindow();
                if fg.0.is_null() {
                    return false;
                }
                if fg == hwnd || fg == target_root {
                    return true;
                }
                let fg_root = GetAncestor(fg, GA_ROOT);
                !fg_root.0.is_null() && fg_root == target_root
            };

            let snapshot = win_clip_guard::snapshot_clipboard_formats();
            if !win_clip_guard::set_unicode_text_silently(text) {
                return Err("Clipboard busy".into());
            }

            if IsIconic(target_root).as_bool() {
                let _ = ShowWindow(target_root, SW_RESTORE);
                std::thread::sleep(Duration::from_millis(35));
            }

            if !is_target_foreground() {
                let cur_fg = GetForegroundWindow();
                let fg_tid = if !cur_fg.0.is_null() {
                    GetWindowThreadProcessId(cur_fg, None)
                } else {
                    0
                };
                let target_tid = GetWindowThreadProcessId(target_root, None);
                let cur_tid = GetCurrentThreadId();

                let attached_fg = fg_tid != 0
                    && fg_tid != cur_tid
                    && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
                let attached_target = target_tid != 0
                    && target_tid != cur_tid
                    && target_tid != fg_tid
                    && AttachThreadInput(cur_tid, target_tid, true).as_bool();

                // Hold VK_MENU across SetForegroundWindow to satisfy win32kfull CanForceForeground,
                // then tap VK_LCONTROL before releasing VK_MENU so menu bars never activate.
                let alt_down = [key_ev(VK_MENU, false)];
                SendInput(1, alt_down.as_ptr(), std::mem::size_of::<INPUT>() as i32);

                let _ = BringWindowToTop(target_root);
                let _ = SetForegroundWindow(target_root);

                let alt_mask_up = [
                    key_ev(VK_LCONTROL, false),
                    key_ev(VK_LCONTROL, true),
                    key_ev(VK_MENU, true),
                ];
                SendInput(
                    alt_mask_up.len() as u32,
                    alt_mask_up.as_ptr(),
                    std::mem::size_of::<INPUT>() as i32,
                );

                if !is_target_foreground() {
                    SwitchToThisWindow(target_root, true);
                }

                if attached_target {
                    let _ = AttachThreadInput(cur_tid, target_tid, false);
                }
                if attached_fg {
                    let _ = AttachThreadInput(cur_tid, fg_tid, false);
                }

                for _ in 0..12 {
                    if is_target_foreground() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
            }
            std::thread::sleep(Duration::from_millis(24));

            if is_target_foreground() {
                let is_down = |vk: u16| (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;
                let mut release_inputs: Vec<INPUT> = Vec::new();
                for vk in [
                    VK_MENU,
                    VK_LMENU,
                    VK_RMENU,
                    VK_SHIFT,
                    VK_LSHIFT,
                    VK_RSHIFT,
                    VK_CONTROL,
                    VK_LCONTROL,
                    VK_RCONTROL,
                    VK_LWIN,
                    VK_RWIN,
                ] {
                    if is_down(vk) {
                        release_inputs.push(key_ev(vk, true));
                    }
                }
                if !release_inputs.is_empty() {
                    SendInput(
                        release_inputs.len() as u32,
                        release_inputs.as_ptr(),
                        std::mem::size_of::<INPUT>() as i32,
                    );
                    std::thread::sleep(Duration::from_millis(12));
                }

                let paste_seq = [
                    key_ev(VK_LCONTROL, false),
                    key_ev(b'V' as u16, false),
                    key_ev(b'V' as u16, true),
                    key_ev(VK_LCONTROL, true),
                ];
                SendInput(
                    paste_seq.len() as u32,
                    paste_seq.as_ptr(),
                    std::mem::size_of::<INPUT>() as i32,
                );

                // Allow target app (Chromium / Office / Electron / Win32 Edit) to complete async WM_PASTE read
                std::thread::sleep(Duration::from_millis(135));
            } else {
                // Non-foreground fallback (e.g. display idle / focus-locked session):
                // 1) Try UIA ValuePattern surgical selection replacement;
                // 2) Send direct WM_PASTE to focused child control inside target window.
                if !crate::uia::try_uia_replace_selection_in_hwnd(target_root.0 as isize, text) {
                    let target_tid = GetWindowThreadProcessId(target_root, None);
                    let mut paste_hwnd = hwnd;
                    let mut gui = GUITHREADINFO {
                        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                        ..Default::default()
                    };
                    if target_tid != 0 && GetGUIThreadInfo(target_tid, &mut gui).is_ok() {
                        if !gui.hwndFocus.0.is_null() {
                            paste_hwnd = gui.hwndFocus;
                        }
                    }
                    if paste_hwnd == target_root {
                        if let Ok(child) = GetWindow(target_root, GW_CHILD) {
                            if !child.0.is_null() {
                                paste_hwnd = child;
                            }
                        }
                    }
                    let _ = SendMessageTimeoutW(
                        paste_hwnd,
                        WM_PASTE,
                        WPARAM(0),
                        LPARAM(0),
                        SMTO_ABORTIFHUNG,
                        500,
                        None,
                    );
                    std::thread::sleep(Duration::from_millis(60));
                }
            }

            if let Some(ref saved) = snapshot {
                win_clip_guard::restore_clipboard_formats_silently(saved);
            }
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let _ = (target_hwnd, text);
        Err("Paste-back is supported on Windows".into())
    }
}
