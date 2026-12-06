use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RichSelectionData {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prefix_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suffix_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub surrounding_context: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_process: Option<String>,
    #[serde(default)]
    pub source_hwnd: isize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ActiveWindowContextData {
    pub hwnd: isize,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible_text: Option<String>,
    pub rect: Option<(i32, i32, u32, u32)>,
}

#[cfg(windows)]
mod imp {
    use super::{ActiveWindowContextData, RichSelectionData};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT, RPC_E_CHANGED_MODE};
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, CUIAutomation8, IUIAutomation, IUIAutomationElement,
        IUIAutomationTextPattern, IUIAutomationTextRange, IUIAutomationTreeWalker,
        IUIAutomationValuePattern, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start,
        TextUnit_Character, TextUnit_Paragraph, UIA_DocumentControlTypeId, UIA_TextPatternId,
        UIA_ValuePatternId, UIA_WindowControlTypeId,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowLongW,
        GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
        IsWindowVisible, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    struct ComGuard {
        should_uninit: bool,
    }

    impl ComGuard {
        fn new() -> Self {
            unsafe {
                let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
                let should_uninit = hr.is_ok();
                if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                    return Self {
                        should_uninit: false,
                    };
                }
                Self { should_uninit }
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    pub fn get_hwnd_metadata(hwnd_raw: isize) -> (Option<String>, Option<String>) {
        if hwnd_raw == 0 {
            return (None, None);
        }
        unsafe {
            let hwnd = HWND(hwnd_raw as *mut _);
            if !IsWindow(Some(hwnd)).as_bool() {
                return (None, None);
            }

            let mut title_buf = [0u16; 512];
            let t_len = GetWindowTextW(hwnd, &mut title_buf);
            let title = if t_len > 0 {
                let s = String::from_utf16_lossy(&title_buf[..t_len as usize])
                    .trim()
                    .to_string();
                if s.is_empty() {
                    None
                } else {
                    Some(s)
                }
            } else {
                None
            };

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let proc_name = query_process_basename(pid);
            (title, proc_name)
        }
    }

    pub fn get_foreground_window_meta() -> (isize, Option<String>, Option<String>) {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return (0, None, None);
            }
            let raw = hwnd.0 as isize;
            let (title, proc_name) = get_hwnd_metadata(raw);
            (raw, title, proc_name)
        }
    }

    fn query_process_basename(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let proc_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut exe_buf = [0u16; 512];
            let mut exe_len = exe_buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                proc_handle,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(exe_buf.as_mut_ptr()),
                &mut exe_len,
            )
            .is_ok();
            let _ = CloseHandle(proc_handle);
            if ok && exe_len > 0 {
                let full_path = String::from_utf16_lossy(&exe_buf[..exe_len as usize]);
                let base = full_path
                    .rsplit(['\\', '/'])
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !base.is_empty() {
                    return Some(base);
                }
            }
            None
        }
    }

    pub fn is_foreground_own_process() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return false;
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            pid != 0 && pid == std::process::id()
        }
    }

    pub fn is_hwnd_own_process(hwnd_raw: isize) -> bool {
        if hwnd_raw == 0 {
            return false;
        }
        unsafe {
            let hwnd = HWND(hwnd_raw as *mut _);
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            pid != 0 && pid == std::process::id()
        }
    }

    /// Detects whether the active foreground window is a terminal/console emulator
    /// where synthesizing `Ctrl+C` without an active selection could send `SIGINT`
    /// and kill a running user process.
    pub fn is_foreground_terminal_window() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return false;
            }

            let mut class_buf = [0u16; 256];
            let len = GetClassNameW(hwnd, &mut class_buf);
            if len > 0 {
                let class_name = String::from_utf16_lossy(&class_buf[..len as usize]);
                let lower_cls = class_name.to_ascii_lowercase();
                const TERMINAL_CLASSES: &[&str] = &[
                    "cascadia_hosting_window_class",
                    "consolewindowclass",
                    "pseudoConsoleWindow",
                    "mintty",
                    "putty",
                    "kitty",
                    "virtualconsoleclass",
                    "org.wezfurlong.wezterm",
                ];
                if TERMINAL_CLASSES
                    .iter()
                    .any(|c| lower_cls == c.to_ascii_lowercase())
                {
                    return true;
                }
            }

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if let Some(base) = query_process_basename(pid) {
                let base_lower = base.to_ascii_lowercase();
                const TERMINAL_EXES: &[&str] = &[
                    "windowsterminal.exe",
                    "wt.exe",
                    "powershell.exe",
                    "pwsh.exe",
                    "cmd.exe",
                    "conhost.exe",
                    "openconsole.exe",
                    "mintty.exe",
                    "alacritty.exe",
                    "wezterm-gui.exe",
                    "kitty.exe",
                    "putty.exe",
                    "tabby.exe",
                    "warp.exe",
                    "hyper.exe",
                ];
                if TERMINAL_EXES.contains(&base_lower.as_str()) {
                    return true;
                }
            }

            if is_focused_element_terminal() {
                return true;
            }

            false
        }
    }

    unsafe fn is_focused_element_terminal() -> bool {
        let _com = ComGuard::new();
        let Ok(uia): Result<IUIAutomation, _> =
            CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
        else {
            return false;
        };

        let Ok(focused) = uia.GetFocusedElement() else {
            return false;
        };

        let walker = uia.ControlViewWalker().ok();
        let root = uia.GetRootElement().ok();
        let mut current = focused;

        for depth in 0..=8 {
            let ctrl_type = current.CurrentControlType().ok();
            let cls = current
                .CurrentClassName()
                .map(|b| b.to_string().to_ascii_lowercase())
                .unwrap_or_default();
            if cls.contains("monaco-editor") {
                return false;
            }
            if cls.contains("xterm") || cls.contains("terminal") || cls.contains("jediterm") {
                return true;
            }

            let aid = current
                .CurrentAutomationId()
                .map(|b| b.to_string().to_ascii_lowercase())
                .unwrap_or_default();
            if aid.contains("xterm") || aid.contains("terminal") || aid.contains("jediterm") {
                return true;
            }

            let is_top_or_doc = matches!(
                ctrl_type,
                Some(t) if t == UIA_WindowControlTypeId || t == UIA_DocumentControlTypeId
            );
            if !is_top_or_doc {
                let name = current
                    .CurrentName()
                    .map(|b| b.to_string().trim().to_ascii_lowercase())
                    .unwrap_or_default();
                if name.contains("xterm")
                    || name.contains("jediterm")
                    || name == "terminal"
                    || name.starts_with("terminal ")
                    || name.starts_with("terminal:")
                    || name.starts_with("terminal,")
                    || name.starts_with("terminal -")
                    || name.contains("integrated terminal")
                {
                    return true;
                }
            }

            if ctrl_type == Some(UIA_WindowControlTypeId) || depth == 8 {
                break;
            }

            let Some(ref w) = walker else {
                break;
            };
            let Ok(parent) = w.GetParentElement(&current) else {
                break;
            };
            if let Some(ref root_elem) = root {
                if let Ok(is_root) = uia.CompareElements(&parent, root_elem) {
                    if is_root.as_bool() {
                        break;
                    }
                }
            }
            current = parent;
        }

        false
    }

    fn normalize_uia_breaks(raw: &str) -> String {
        raw.replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\u{000b}', "\n")
            .replace('\u{2028}', "\n")
            .replace('\u{2029}', "\n")
    }

    fn clean_context_edge(raw: &str, keep_tail: bool, max_chars: usize) -> Option<String> {
        let normalized = normalize_uia_breaks(raw);
        if normalized.trim().is_empty() {
            return None;
        }
        let chars: Vec<char> = normalized.chars().collect();
        let sliced: String = if chars.len() <= max_chars {
            normalized
        } else if keep_tail {
            chars[chars.len() - max_chars..].iter().collect()
        } else {
            chars[..max_chars].iter().collect()
        };
        if sliced.trim().is_empty() {
            None
        } else {
            Some(sliced)
        }
    }

    unsafe fn detect_consumed_paragraph_break(last_range: &IUIAutomationTextRange) -> bool {
        let Ok(para_probe) = last_range.Clone() else {
            return false;
        };
        if para_probe
            .MoveEndpointByRange(
                TextPatternRangeEndpoint_Start,
                last_range,
                TextPatternRangeEndpoint_Start,
            )
            .is_err()
        {
            return false;
        }
        if para_probe
            .ExpandToEnclosingUnit(TextUnit_Paragraph)
            .is_err()
        {
            return false;
        }
        let Ok(cmp_end) = last_range.CompareEndpoints(
            TextPatternRangeEndpoint_End,
            &para_probe,
            TextPatternRangeEndpoint_End,
        ) else {
            return false;
        };
        if cmp_end < 0 {
            return false;
        }

        // Verify there is a subsequent paragraph immediately after `last_range.End`
        // whose leading break was already consumed inside `last_range`.
        let Ok(after_probe) = last_range.Clone() else {
            return false;
        };
        if after_probe
            .MoveEndpointByRange(
                TextPatternRangeEndpoint_Start,
                last_range,
                TextPatternRangeEndpoint_End,
            )
            .is_err()
        {
            return false;
        }
        let Ok(moved) =
            after_probe.MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, 8)
        else {
            return false;
        };
        if moved <= 0 {
            return false;
        }
        let Ok(after_bstr) = after_probe.GetText(16) else {
            return false;
        };
        let after_s = after_bstr.to_string();
        if after_s.is_empty() {
            return false;
        }
        let starts_with_break = after_s.starts_with([
            '\r',
            '\n',
            '\u{000b}',
            '\u{2028}',
            '\u{2029}',
        ]);
        !starts_with_break
    }

    unsafe fn extract_prefix_suffix_around_ranges(
        first_range: &IUIAutomationTextRange,
        last_range: &IUIAutomationTextRange,
    ) -> (Option<String>, Option<String>) {
        let mut prefix_opt: Option<String> = None;
        let mut suffix_opt: Option<String> = None;

        if let Ok(before_range) = first_range.Clone() {
            if before_range
                .MoveEndpointByRange(
                    TextPatternRangeEndpoint_End,
                    first_range,
                    TextPatternRangeEndpoint_Start,
                )
                .is_ok()
                && before_range
                    .MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -220)
                    .is_ok()
            {
                if let Ok(bstr) = before_range.GetText(1024) {
                    prefix_opt = clean_context_edge(&bstr.to_string(), true, 220);
                }
            }
        }

        if let Ok(after_range) = last_range.Clone() {
            if after_range
                .MoveEndpointByRange(
                    TextPatternRangeEndpoint_Start,
                    last_range,
                    TextPatternRangeEndpoint_End,
                )
                .is_ok()
                && after_range
                    .MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, 220)
                    .is_ok()
            {
                if let Ok(bstr) = after_range.GetText(1024) {
                    suffix_opt = clean_context_edge(&bstr.to_string(), false, 220);
                }
            }
        }

        (prefix_opt, suffix_opt)
    }

    unsafe fn extract_rich_from_element(
        elem: &IUIAutomationElement,
    ) -> Option<(String, Option<String>, Option<String>)> {
        let pattern: IUIAutomationTextPattern =
            elem.GetCurrentPatternAs(UIA_TextPatternId).ok()?;
        let ranges = pattern.GetSelection().ok()?;
        let count = ranges.Length().ok()?;
        if count <= 0 {
            return None;
        }

        let mut collected = String::new();
        let mut first_non_empty: Option<IUIAutomationTextRange> = None;
        let mut last_non_empty: Option<IUIAutomationTextRange> = None;

        for i in 0..count {
            if let Ok(range) = ranges.GetElement(i) {
                if let Ok(bstr) = range.GetText(262144) {
                    let piece = normalize_uia_breaks(&bstr.to_string());
                    if !piece.is_empty() {
                        if first_non_empty.is_none() {
                            first_non_empty = Some(range.clone());
                        }
                        last_non_empty = Some(range);
                        if !collected.is_empty() && !collected.ends_with('\n') {
                            collected.push('\n');
                        }
                        collected.push_str(&piece);
                    }
                }
            }
        }

        if collected.trim().is_empty() {
            return None;
        }

        if !collected.ends_with('\n') {
            if let Some(ref l) = last_non_empty {
                if detect_consumed_paragraph_break(l) {
                    collected.push('\n');
                }
            }
        }

        let (prefix, suffix) = match (&first_non_empty, &last_non_empty) {
            (Some(f), Some(l)) => extract_prefix_suffix_around_ranges(f, l),
            _ => (None, None),
        };

        Some((collected, prefix, suffix))
    }

    unsafe fn extract_rich_with_ancestors(
        uia: &IUIAutomation,
        start: &IUIAutomationElement,
    ) -> Option<(String, Option<String>, Option<String>)> {
        if let Some(res) = extract_rich_from_element(start) {
            return Some(res);
        }

        let walker: IUIAutomationTreeWalker = uia.ControlViewWalker().ok()?;
        let root = uia.GetRootElement().ok();
        let mut current = start.clone();

        for _ in 0..24 {
            let Ok(parent) = walker.GetParentElement(&current) else {
                break;
            };
            if let Some(ref root_elem) = root {
                if let Ok(is_root) = uia.CompareElements(&parent, root_elem) {
                    if is_root.as_bool() {
                        break;
                    }
                }
            }
            if let Some(res) = extract_rich_from_element(&parent) {
                return Some(res);
            }
            current = parent;
        }

        None
    }

    unsafe fn search_descendant_selection(
        walker: &IUIAutomationTreeWalker,
        elem: &IUIAutomationElement,
        depth: usize,
        visited: &mut usize,
    ) -> Option<(String, Option<String>, Option<String>)> {
        if depth > 7 || *visited > 160 {
            return None;
        }
        *visited += 1;

        if let Some(found) = extract_rich_from_element(elem) {
            return Some(found);
        }

        let Ok(mut child) = walker.GetFirstChildElement(elem) else {
            return None;
        };
        loop {
            if let Some(hit) = search_descendant_selection(walker, &child, depth + 1, visited) {
                return Some(hit);
            }
            if *visited > 160 {
                break;
            }
            let Ok(next) = walker.GetNextSiblingElement(&child) else {
                break;
            };
            child = next;
        }
        None
    }

    /// Zero-clipboard, zero-keystroke rich selection reader using Windows UI Automation,
    /// capturing both the exact highlighted substring and ±220 chars of surrounding context
    /// by cloning the `IUIAutomationTextRange` in memory without altering the visual selection.
    pub fn grab_rich_selection_via_uia() -> Option<RichSelectionData> {
        if is_foreground_own_process() {
            return None;
        }

        let (mut source_hwnd, mut source_title, mut source_process) = get_foreground_window_meta();
        let _com = ComGuard::new();
        unsafe {
            let uia: IUIAutomation =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                    .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
                    .ok()?;

            let mut matched: Option<(String, Option<String>, Option<String>)> = None;

            if let Ok(focused) = uia.GetFocusedElement() {
                matched = extract_rich_with_ancestors(&uia, &focused);
            }

            if matched.is_none() {
                let mut pt = POINT { x: 0, y: 0 };
                if GetCursorPos(&mut pt).is_ok() {
                    if let Ok(hovered) = uia.ElementFromPoint(pt) {
                        matched = extract_rich_with_ancestors(&uia, &hovered);
                    }
                }
            }

            if matched.is_none() {
                if let Some((top_hwnd, top_title, _)) = find_top_external_window_basic() {
                    if let Ok(walker) = uia.ControlViewWalker() {
                        if let Ok(win_elem) = uia.ElementFromHandle(HWND(top_hwnd as *mut _)) {
                            let mut visited = 0usize;
                            matched =
                                search_descendant_selection(&walker, &win_elem, 0, &mut visited);
                            if matched.is_some() && source_hwnd == 0 {
                                let (_, top_proc) = get_hwnd_metadata(top_hwnd);
                                source_hwnd = top_hwnd;
                                source_title = Some(top_title);
                                source_process = top_proc;
                            }
                        }
                    }
                }
            }

            let (text, prefix_context, suffix_context) = matched?;
            if source_hwnd == 0 {
                if let Some((top_hwnd, top_title, _)) = find_top_external_window_basic() {
                    let (_, top_proc) = get_hwnd_metadata(top_hwnd);
                    source_hwnd = top_hwnd;
                    source_title = Some(top_title);
                    source_process = top_proc;
                }
            }
            let surrounding_context = if prefix_context.is_some() || suffix_context.is_some() {
                Some(format!(
                    "{}{}{}",
                    prefix_context.as_deref().unwrap_or(""),
                    text,
                    suffix_context.as_deref().unwrap_or("")
                ))
            } else {
                None
            };

            Some(RichSelectionData {
                text,
                prefix_context,
                suffix_context,
                surrounding_context,
                source_title,
                source_process,
                source_hwnd,
            })
        }
    }

    unsafe fn collect_element_visible_text(
        uia: &IUIAutomation,
        walker: &IUIAutomationTreeWalker,
        elem: &IUIAutomationElement,
        out: &mut String,
        depth: usize,
        visited: &mut usize,
    ) {
        if out.len() >= 3600 || depth > 9 || *visited > 260 {
            return;
        }
        *visited += 1;

        if let Ok(pattern) = elem.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)
        {
            let mut got_from_pattern = false;
            if let Ok(vis_ranges) = pattern.GetVisibleRanges() {
                if let Ok(cnt) = vis_ranges.Length() {
                    if cnt > 0 {
                        let mut buf = String::new();
                        for i in 0..cnt.min(24) {
                            if let Ok(r) = vis_ranges.GetElement(i) {
                                if let Ok(b) = r.GetText(2400) {
                                    let s = b.to_string();
                                    if !s.trim().is_empty() {
                                        if !buf.is_empty() && !buf.ends_with('\n') {
                                            buf.push('\n');
                                        }
                                        buf.push_str(s.trim());
                                    }
                                }
                            }
                            if buf.len() >= 3200 {
                                break;
                            }
                        }
                        if !buf.trim().is_empty() {
                            if !out.is_empty() && !out.ends_with('\n') {
                                out.push('\n');
                            }
                            out.push_str(&buf);
                            got_from_pattern = true;
                        }
                    }
                }
            }

            if !got_from_pattern {
                if let Ok(doc_range) = pattern.DocumentRange() {
                    if let Ok(b) = doc_range.GetText(3200) {
                        let s = b.to_string();
                        if !s.trim().is_empty() {
                            if !out.is_empty() && !out.ends_with('\n') {
                                out.push('\n');
                            }
                            out.push_str(s.trim());
                            got_from_pattern = true;
                        }
                    }
                }
            }

            if got_from_pattern && out.len() >= 240 {
                return;
            }
        } else if let Ok(val_pat) =
            elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
        {
            if let Ok(b) = val_pat.CurrentValue() {
                let s = b.to_string();
                let trimmed = s.trim();
                if trimmed.len() >= 4 && !out.contains(trimmed) {
                    if !out.is_empty() && !out.ends_with('\n') {
                        out.push('\n');
                    }
                    let capped: String = trimmed.chars().take(1200).collect();
                    out.push_str(&capped);
                }
            }
        }

        let _ = uia;
        let Ok(mut child) = walker.GetFirstChildElement(elem) else {
            return;
        };
        loop {
            collect_element_visible_text(uia, walker, &child, out, depth + 1, visited);
            if out.len() >= 3600 || *visited > 260 {
                break;
            }
            let Ok(next) = walker.GetNextSiblingElement(&child) else {
                break;
            };
            child = next;
        }
    }

    fn find_top_external_window_basic() -> Option<(isize, String, Option<(i32, i32, u32, u32)>)> {
        struct TopWinSearch {
            self_pid: u32,
            found_hwnd: isize,
            found_title: String,
            found_rect: Option<(i32, i32, u32, u32)>,
        }

        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let ctx = &mut *(lparam.0 as *mut TopWinSearch);
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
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

            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == 0 || pid == ctx.self_pid {
                return BOOL(1);
            }

            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if (ex_style & WS_EX_TOOLWINDOW.0) != 0
                || (ex_style & WS_EX_NOACTIVATE.0) != 0
                || (ex_style & WS_EX_TRANSPARENT.0) != 0
            {
                return BOOL(1);
            }

            let mut cls_buf = [0u16; 128];
            let cls_len = GetClassNameW(hwnd, &mut cls_buf);
            if cls_len > 0 {
                let cls = String::from_utf16_lossy(&cls_buf[..cls_len as usize]);
                if matches!(
                    cls.as_str(),
                    "Progman"
                        | "WorkerW"
                        | "Shell_TrayWnd"
                        | "Shell_SecondaryTrayWnd"
                        | "Windows.UI.Core.CoreWindow"
                ) {
                    return BOOL(1);
                }
            }

            let mut title_buf = [0u16; 512];
            let t_len = GetWindowTextW(hwnd, &mut title_buf);
            if t_len <= 0 {
                return BOOL(1);
            }
            let title = String::from_utf16_lossy(&title_buf[..t_len as usize])
                .trim()
                .to_string();
            if title.is_empty() {
                return BOOL(1);
            }

            let mut rect = RECT::default();
            let got_rect = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut rect as *mut _ as *mut _,
                std::mem::size_of::<RECT>() as u32,
            )
            .is_ok()
                || GetWindowRect(hwnd, &mut rect).is_ok();

            if !got_rect {
                return BOOL(1);
            }
            let w = rect.right - rect.left;
            let h = rect.bottom - rect.top;
            if w < 140 || h < 90 {
                return BOOL(1);
            }

            ctx.found_hwnd = hwnd.0 as isize;
            ctx.found_title = title;
            ctx.found_rect = Some((rect.left, rect.top, w as u32, h as u32));
            BOOL(0)
        }

        let mut search = TopWinSearch {
            self_pid: std::process::id(),
            found_hwnd: 0,
            found_title: String::new(),
            found_rect: None,
        };

        unsafe {
            let _ = EnumWindows(
                Some(enum_proc),
                LPARAM(&mut search as *mut TopWinSearch as isize),
            );
        }

        if search.found_hwnd == 0 {
            None
        } else {
            Some((search.found_hwnd, search.found_title, search.found_rect))
        }
    }

    /// Finds the topmost visible external desktop application window in Z-order
    /// and extracts its title, process name, window bounds, and visible UIA text.
    pub fn grab_top_external_window_context() -> Option<ActiveWindowContextData> {
        let (found_hwnd, found_title, found_rect) = find_top_external_window_basic()?;
        let (_, proc_name) = get_hwnd_metadata(found_hwnd);
        let _com = ComGuard::new();
        let mut visible_text: Option<String> = None;

        unsafe {
            if let Ok(uia) = CoCreateInstance::<_, IUIAutomation>(
                &CUIAutomation8,
                None,
                CLSCTX_INPROC_SERVER,
            )
            .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
            {
                if let Ok(walker) = uia.ControlViewWalker() {
                    if let Ok(win_elem) = uia.ElementFromHandle(HWND(found_hwnd as *mut _)) {
                        let mut collected = String::new();
                        let mut visited = 0usize;
                        collect_element_visible_text(
                            &uia,
                            &walker,
                            &win_elem,
                            &mut collected,
                            0,
                            &mut visited,
                        );
                        let trimmed = collected.trim();
                        if !trimmed.is_empty() {
                            let capped: String = trimmed.chars().take(3600).collect();
                            visible_text = Some(capped);
                        }
                    }
                }
            }
        }

        Some(ActiveWindowContextData {
            hwnd: found_hwnd,
            title: found_title,
            process_name: proc_name,
            visible_text,
            rect: found_rect,
        })
    }

    unsafe fn replace_selection_via_value_pattern_walk(
        walker: &IUIAutomationTreeWalker,
        elem: &IUIAutomationElement,
        replacement: &str,
        depth: usize,
        visited: &mut usize,
    ) -> bool {
        if depth > 7 || *visited > 160 {
            return false;
        }
        *visited += 1;

        if let (Ok(tp), Ok(vp)) = (
            elem.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId),
            elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId),
        ) {
            if vp.CurrentIsReadOnly().map(|b| !b.as_bool()).unwrap_or(false) {
                if let (Ok(ranges), Ok(doc)) = (tp.GetSelection(), tp.DocumentRange()) {
                    if ranges.Length().unwrap_or(0) > 0 {
                        if let Ok(sel) = ranges.GetElement(0) {
                            if let (Ok(before), Ok(after)) = (doc.Clone(), doc.Clone()) {
                                if before
                                    .MoveEndpointByRange(
                                        TextPatternRangeEndpoint_End,
                                        &sel,
                                        TextPatternRangeEndpoint_Start,
                                    )
                                    .is_ok()
                                    && after
                                        .MoveEndpointByRange(
                                            TextPatternRangeEndpoint_Start,
                                            &sel,
                                            TextPatternRangeEndpoint_End,
                                        )
                                        .is_ok()
                                {
                                    let pre_s = before
                                        .GetText(-1)
                                        .map(|b| b.to_string())
                                        .unwrap_or_default();
                                    let suf_s = after
                                        .GetText(-1)
                                        .map(|b| b.to_string())
                                        .unwrap_or_default();
                                    let combined = format!("{pre_s}{replacement}{suf_s}");
                                    let hstr = windows::core::BSTR::from(combined);
                                    if vp.SetValue(&hstr).is_ok() {
                                        return true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let Ok(mut child) = walker.GetFirstChildElement(elem) else {
            return false;
        };
        loop {
            if replace_selection_via_value_pattern_walk(
                walker,
                &child,
                replacement,
                depth + 1,
                visited,
            ) {
                return true;
            }
            if *visited > 160 {
                break;
            }
            let Ok(next) = walker.GetNextSiblingElement(&child) else {
                break;
            };
            child = next;
        }
        false
    }

    pub fn try_uia_replace_selection_in_hwnd(target_hwnd: isize, replacement: &str) -> bool {
        if target_hwnd == 0 {
            return false;
        }
        let _com = ComGuard::new();
        unsafe {
            let Ok(uia) = CoCreateInstance::<_, IUIAutomation>(
                &CUIAutomation8,
                None,
                CLSCTX_INPROC_SERVER,
            )
            .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)) else {
                return false;
            };
            let Ok(walker) = uia.ControlViewWalker() else {
                return false;
            };
            let Ok(win_elem) = uia.ElementFromHandle(HWND(target_hwnd as *mut _)) else {
                return false;
            };
            let mut visited = 0usize;
            replace_selection_via_value_pattern_walk(&walker, &win_elem, replacement, 0, &mut visited)
        }
    }
}

#[cfg(windows)]
pub use imp::{
    get_foreground_window_meta, grab_rich_selection_via_uia, grab_top_external_window_context,
    is_foreground_own_process, is_foreground_terminal_window, is_hwnd_own_process,
    try_uia_replace_selection_in_hwnd,
};

#[cfg(not(windows))]
pub fn try_uia_replace_selection_in_hwnd(_target_hwnd: isize, _replacement: &str) -> bool {
    false
}

#[cfg(not(windows))]
pub fn get_foreground_window_meta() -> (isize, Option<String>, Option<String>) {
    (0, None, None)
}

#[cfg(not(windows))]
pub fn is_foreground_own_process() -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_hwnd_own_process(_hwnd_raw: isize) -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_foreground_terminal_window() -> bool {
    false
}

#[cfg(not(windows))]
pub fn grab_rich_selection_via_uia() -> Option<RichSelectionData> {
    None
}

#[cfg(not(windows))]
pub fn grab_top_external_window_context() -> Option<ActiveWindowContextData> {
    None
}
