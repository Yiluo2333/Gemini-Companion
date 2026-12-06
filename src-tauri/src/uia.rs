#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{CloseHandle, POINT, RPC_E_CHANGED_MODE};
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
        IUIAutomationTextPattern, IUIAutomationTreeWalker, UIA_DocumentControlTypeId,
        UIA_TextPatternId, UIA_WindowControlTypeId,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId,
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
            if pid != 0 {
                if let Ok(proc_handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
                {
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
                            .to_ascii_lowercase();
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
                        if TERMINAL_EXES.contains(&base.as_str()) {
                            return true;
                        }
                    }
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

    unsafe fn extract_text_from_element(elem: &IUIAutomationElement) -> Option<String> {
        let pattern: IUIAutomationTextPattern =
            elem.GetCurrentPatternAs(UIA_TextPatternId).ok()?;
        let ranges = pattern.GetSelection().ok()?;
        let count = ranges.Length().ok()?;
        if count <= 0 {
            return None;
        }

        let mut collected = String::new();
        for i in 0..count {
            if let Ok(range) = ranges.GetElement(i) {
                if let Ok(bstr) = range.GetText(262144) {
                    let piece = bstr.to_string();
                    if !piece.is_empty() {
                        if !collected.is_empty() && !collected.ends_with('\n') {
                            collected.push('\n');
                        }
                        collected.push_str(&piece);
                    }
                }
            }
        }

        if collected.trim().is_empty() {
            None
        } else {
            Some(collected)
        }
    }

    unsafe fn extract_text_with_ancestors(
        uia: &IUIAutomation,
        start: &IUIAutomationElement,
    ) -> Option<String> {
        if let Some(txt) = extract_text_from_element(start) {
            return Some(txt);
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
            if let Some(txt) = extract_text_from_element(&parent) {
                return Some(txt);
            }
            current = parent;
        }

        None
    }

    /// Zero-clipboard, zero-keystroke selection reader using Windows UI Automation.
    pub fn grab_selected_text_via_uia() -> Option<String> {
        if is_foreground_own_process() {
            return None;
        }

        let _com = ComGuard::new();
        unsafe {
            let uia: IUIAutomation =
                CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)
                    .or_else(|_| CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER))
                    .ok()?;

            if let Ok(focused) = uia.GetFocusedElement() {
                if let Some(txt) = extract_text_with_ancestors(&uia, &focused) {
                    return Some(txt);
                }
            }

            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt).is_ok() {
                if let Ok(hovered) = uia.ElementFromPoint(pt) {
                    if let Some(txt) = extract_text_with_ancestors(&uia, &hovered) {
                        return Some(txt);
                    }
                }
            }

            None
        }
    }
}

#[cfg(windows)]
pub use imp::{
    grab_selected_text_via_uia, is_foreground_own_process, is_foreground_terminal_window,
};

#[cfg(not(windows))]
pub fn is_foreground_own_process() -> bool {
    false
}

#[cfg(not(windows))]
pub fn is_foreground_terminal_window() -> bool {
    false
}

#[cfg(not(windows))]
pub fn grab_selected_text_via_uia() -> Option<String> {
    None
}
