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
        // Prefer an installed CJK-bilingual recognizer (recognizes both CJK and Latin/ASCII)
        // over Latin-only `en-US` even when Windows UI display language is English.
        if let Ok(langs) = OcrEngine::AvailableRecognizerLanguages() {
            if let Ok(count) = langs.Size() {
                let mut available = Vec::with_capacity(count as usize);
                for i in 0..count {
                    if let Ok(lang) = langs.GetAt(i) {
                        let tag = lang
                            .LanguageTag()
                            .map(|s| s.to_string().to_ascii_lowercase())
                            .unwrap_or_default();
                        available.push((tag, lang));
                    }
                }

                let tier_matchers: &[fn(&str) -> bool] = &[
                    |t| t.starts_with("zh-hans") || t == "zh-cn" || t == "zh-sg",
                    |t| t.starts_with("zh-hant") || t.starts_with("zh-") || t == "zh",
                    |t| t.starts_with("ja"),
                ];
                for matcher in tier_matchers {
                    for (tag, lang) in &available {
                        if matcher(tag) {
                            if let Ok(engine) = OcrEngine::TryCreateFromLanguage(lang) {
                                return Ok(engine);
                            }
                        }
                    }
                }
            }
        }

        for tag in [
            "zh-Hans-CN",
            "zh-CN",
            "zh-Hans",
            "zh-Hant-TW",
            "zh-TW",
            "zh-Hant",
            "ja-JP",
            "ja",
        ] {
            if let Ok(lang) = Language::CreateLanguage(&HSTRING::from(tag)) {
                if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                    if let Ok(engine) = OcrEngine::TryCreateFromLanguage(&lang) {
                        return Ok(engine);
                    }
                }
            }
        }

        if let Ok(engine) = OcrEngine::TryCreateFromUserProfileLanguages() {
            return Ok(engine);
        }

        for tag in ["en-US", "en-GB"] {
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
        let max_side = w.max(h);

        // Proportional upscale via min(2.0, max_dim / w.max(h)) for small/medium crops
        // (including wide thin strips), or proportional downscale if exceeding max_dim.
        if max_side > max_dim {
            let scale = (max_dim as f64) / (max_side as f64);
            let nw = ((w as f64) * scale).round().clamp(1.0, max_dim as f64) as u32;
            let nh = ((h as f64) * scale).round().clamp(1.0, max_dim as f64) as u32;
            dyn_img = dyn_img.resize_exact(nw, nh, FilterType::Triangle);
            w = nw;
            h = nh;
        } else if w < 1200 || h < 360 {
            let scale = (2.0_f64).min((max_dim as f64) / (max_side as f64));
            if scale > 1.05 {
                let nw = ((w as f64) * scale).round().clamp(1.0, max_dim as f64) as u32;
                let nh = ((h as f64) * scale).round().clamp(1.0, max_dim as f64) as u32;
                dyn_img = dyn_img.resize_exact(nw, nh, FilterType::Triangle);
                w = nw;
                h = nh;
            }
        }

        // Alpha-composite transparent pixels onto solid white [255, 255, 255] before Bgra8 conversion
        let mut bgra = dyn_img.to_rgba8().into_raw();
        for px in bgra.chunks_exact_mut(4) {
            let r = px[0] as u16;
            let g = px[1] as u16;
            let b = px[2] as u16;
            let a = px[3] as u16;
            if a == 255 {
                px[0] = b as u8;
                px[1] = g as u8;
                px[2] = r as u8;
            } else if a == 0 {
                px[0] = 255;
                px[1] = 255;
                px[2] = 255;
                px[3] = 255;
            } else {
                let inv_a = 255 - a;
                px[0] = ((b * a + 255 * inv_a + 127) / 255) as u8;
                px[1] = ((g * a + 255 * inv_a + 127) / 255) as u8;
                px[2] = ((r * a + 255 * inv_a + 127) / 255) as u8;
                px[3] = 255;
            }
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
