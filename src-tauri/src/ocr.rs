#[cfg(windows)]
mod imp {
    use image::imageops::FilterType;
    use image::GenericImageView;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;
    use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    struct ComApartmentGuard {
        uninit: bool,
    }

    impl ComApartmentGuard {
        fn init_mta() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let uninit = hr.is_ok();
                if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                    return Self { uninit: false };
                }
                Self { uninit }
            }
        }
    }

    impl Drop for ComApartmentGuard {
        fn drop(&mut self) {
            if self.uninit {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    fn is_cjk_or_fullwidth(c: char) -> bool {
        matches!(
            c as u32,
            0x2E80..=0x9FFF // CJK Radicals, Symbols, Unified Ideographs
            | 0xF900..=0xFAFF // CJK Compatibility Ideographs
            | 0xFE30..=0xFE4F // CJK Compatibility Forms
            | 0xFF00..=0xFFEF // Halfwidth and Fullwidth Forms
            | 0x20000..=0x2FA1F
        )
    }

    /// Removes artificial single spaces inserted between adjacent CJK characters by `Windows.Media.Ocr`
    /// while preserving spaces around Latin words, numbers, and code tokens.
    fn normalize_cjk_ocr_line(raw: &str) -> String {
        let chars: Vec<char> = raw.trim().chars().collect();
        if chars.is_empty() {
            return String::new();
        }
        let mut out = String::with_capacity(raw.len());
        let mut i = 0;
        while i < chars.len() {
            let cur = chars[i];
            if cur == ' ' && i > 0 && i + 1 < chars.len() {
                let prev = chars[i - 1];
                let mut next_non_space_idx = i + 1;
                while next_non_space_idx < chars.len() && chars[next_non_space_idx] == ' ' {
                    next_non_space_idx += 1;
                }
                if next_non_space_idx < chars.len() {
                    let next = chars[next_non_space_idx];
                    if is_cjk_or_fullwidth(prev) && is_cjk_or_fullwidth(next) {
                        i = next_non_space_idx;
                        continue;
                    }
                }
            }
            out.push(cur);
            i += 1;
        }
        out
    }

    fn create_best_ocr_engine() -> Result<OcrEngine, String> {
        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            return Ok(engine);
        }

        for tag in ["zh-Hans-CN", "zh-CN", "zh-Hans", "en-US", "ja-JP"] {
            if let Ok(lang) = Language::CreateLanguage(&HSTRING::from(tag)) {
                if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                    if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                        return Ok(engine);
                    }
                }
            }
        }

        if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
            if let Ok(count) = langs.Size() {
                if count > 0 {
                    if let Ok(first_lang) = langs.GetAt(0) {
                        if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&first_lang) {
                            return Ok(engine);
                        }
                    }
                }
            }
        }

        Err("未找到可用的 Windows 本地 OCR 语言包，请在系统设置中安装中文或英文语言包。".into())
    }

    pub fn recognize_image_data_url(image_data_url: &str) -> Result<String, String> {
        let mut dyn_img = crate::clipboard::decode_image_data_url(image_data_url)?;
        let (mut w, mut h) = dyn_img.dimensions();
        if w == 0 || h == 0 {
            return Err("OCR 图像尺寸无效".into());
        }

        let _com = ComApartmentGuard::init_mta();
        let max_dim = OcrEngine::MaxImageDimension().unwrap_or(4096).max(512);

        // Upscale tiny crops so small UI labels / formulas recognize cleanly
        if (w < 140 || h < 52) && w * 2 <= max_dim && h * 2 <= max_dim {
            dyn_img = dyn_img.resize(w * 2, h * 2, FilterType::Triangle);
            let dims = dyn_img.dimensions();
            w = dims.0;
            h = dims.1;
        } else if w > max_dim || h > max_dim {
            dyn_img = dyn_img.resize(max_dim, max_dim, FilterType::Triangle);
            let dims = dyn_img.dimensions();
            w = dims.0;
            h = dims.1;
        }

        let mut bgra = dyn_img.to_rgba8().into_raw();
        for px in bgra.chunks_exact_mut(4) {
            px.swap(0, 2);
        }

        let writer = DataWriter::new().map_err(|e| format!("DataWriter init error: {e}"))?;
        writer
            .WriteBytes(&bgra)
            .map_err(|e| format!("DataWriter write error: {e}"))?;
        let ibuffer = writer
            .DetachBuffer()
            .map_err(|e| format!("DetachBuffer error: {e}"))?;

        let software_bitmap = SoftwareBitmap::CreateCopyFromBuffer(
            &ibuffer,
            BitmapPixelFormat::Bgra8,
            w as i32,
            h as i32,
        )
        .map_err(|e| format!("SoftwareBitmap create error: {e}"))?;

        let engine = create_best_ocr_engine()?;
        let ocr_result = engine
            .RecognizeAsync(&software_bitmap)
            .map_err(|e| format!("RecognizeAsync start error: {e}"))?
            .join()
            .map_err(|e| format!("RecognizeAsync join error: {e}"))?;

        let lines = ocr_result
            .Lines()
            .map_err(|e| format!("OcrResult Lines error: {e}"))?;
        let count = lines.Size().unwrap_or(0);
        let mut out_lines: Vec<String> = Vec::with_capacity(count as usize);

        for i in 0..count {
            if let Ok(line) = lines.GetAt(i) {
                if let Ok(hstr) = line.Text() {
                    let cleaned = normalize_cjk_ocr_line(&hstr.to_string());
                    if !cleaned.is_empty() {
                        out_lines.push(cleaned);
                    }
                }
            }
        }

        Ok(out_lines.join("\n"))
    }
}

#[cfg(windows)]
pub use imp::recognize_image_data_url;

#[cfg(not(windows))]
pub fn recognize_image_data_url(_image_data_url: &str) -> Result<String, String> {
    Err("Native Windows.Media.Ocr is only supported on Windows".into())
}
