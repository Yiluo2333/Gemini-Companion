import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  enable as enableAutostart,
  disable as disableAutostart,
  isEnabled as isAutostartEnabled,
} from "@tauri-apps/plugin-autostart";
import { useShallow } from "zustand/react/shallow";
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  LogOut,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import {
  DEFAULT_PROMPT_TEMPLATES,
  DEFAULT_SETTINGS,
  useCompanionStore,
} from "../store/useCompanionStore";
import { HotkeyBindReport, HotkeySlotStatus, PromptTemplate, ThemeMode } from "../types";

type HotkeySlotKey = "toggle" | "capture" | "selection";

const CURRENT_APP_VERSION = "0.3.0";
const GITHUB_REPO_URL = "https://github.com/Yiluo2333/Gemini-Companion";
const GITHUB_RELEASES_URL = "https://github.com/Yiluo2333/Gemini-Companion/releases";
const GITHUB_LATEST_API_URL =
  "https://api.github.com/repos/Yiluo2333/Gemini-Companion/releases/latest";

interface GitHubReleaseAsset {
  name?: string;
  browser_download_url?: string;
}

interface GitHubLatestReleaseResponse {
  tag_name?: string;
  name?: string;
  html_url?: string;
  assets?: GitHubReleaseAsset[];
}

interface ReleaseCheckState {
  status: "idle" | "checking" | "up-to-date" | "available" | "error";
  latestTag?: string;
  downloadUrl?: string;
  releasePageUrl?: string;
  errorText?: string;
}

function compareSemver(remoteTag: string, localVer: string): number {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^[vV]/, "");
    const [core, pre] = clean.split("-", 2);
    const nums = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return {
      major: nums[0] || 0,
      minor: nums[1] || 0,
      patch: nums[2] || 0,
      hasPre: Boolean(pre),
    };
  };
  const r = parse(remoteTag);
  const l = parse(localVer);
  if (r.major !== l.major) return r.major > l.major ? 1 : -1;
  if (r.minor !== l.minor) return r.minor > l.minor ? 1 : -1;
  if (r.patch !== l.patch) return r.patch > l.patch ? 1 : -1;
  if (l.hasPre && !r.hasPre) return 1;
  if (!l.hasPre && r.hasPre) return -1;
  return 0;
}

function codeToAcceleratorKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return code;

  const map: Record<string, string> = {
    Space: "Space",
    Tab: "Tab",
    Enter: "Enter",
    NumpadEnter: "Enter",
    Backquote: "Backquote",
    Minus: "Minus",
    Equal: "Equal",
    BracketLeft: "BracketLeft",
    BracketRight: "BracketRight",
    Backslash: "Backslash",
    Semicolon: "Semicolon",
    Quote: "Quote",
    Comma: "Comma",
    Period: "Period",
    Slash: "Slash",
    Insert: "Insert",
    Delete: "Delete",
    Backspace: "Backspace",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    NumpadAdd: "NumpadAdd",
    NumpadSubtract: "NumpadSubtract",
    NumpadMultiply: "NumpadMultiply",
    NumpadDivide: "NumpadDivide",
  };
  return map[code] || null;
}

const DISPLAY_KEY_LABELS: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

function formatShortcutLabel(shortcut: string): string {
  if (!shortcut.trim()) return "点击按键设置";
  return shortcut
    .split("+")
    .map((part) => {
      const p = part.trim();
      if (p === "Super") return "Win";
      return DISPLAY_KEY_LABELS[p] || p;
    })
    .join(" + ");
}

export const SettingsDrawer: React.FC = () => {
  const {
    settings,
    updateSettings,
    hotkeyReport,
    setHotkeyReport,
    authState,
    loginWindowVisible,
    setActiveDrawer,
  } = useCompanionStore(
    useShallow((s) => ({
      settings: s.settings,
      updateSettings: s.updateSettings,
      hotkeyReport: s.hotkeyReport,
      setHotkeyReport: s.setHotkeyReport,
      authState: s.authState,
      loginWindowVisible: s.loginWindowVisible,
      setActiveDrawer: s.setActiveDrawer,
    }))
  );

  const [recordingSlot, setRecordingSlot] = useState<HotkeySlotKey | null>(null);
  const [livePreview, setLivePreview] = useState<string>("");
  const recordingSlotRef = useRef<HotkeySlotKey | null>(null);

  const [addingTpl, setAddingTpl] = useState(false);
  const [tplTrigger, setTplTrigger] = useState("");
  const [tplLabel, setTplLabel] = useState("");
  const [tplPrompt, setTplPrompt] = useState("");

  const [releaseState, setReleaseState] = useState<ReleaseCheckState>({
    status: "idle",
  });

  const applyAndVerifyHotkeys = async (next: {
    toggleHotkey: string;
    captureHotkey: string;
    selectionHotkey: string;
  }) => {
    updateSettings(next);
    try {
      const report = await invoke<HotkeyBindReport>("update_global_hotkeys", next);
      setHotkeyReport(report);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    let cancelled = false;

    // Reconcile `settings.autoStart` with OS autostart registration on mount
    isAutostartEnabled()
      .then((enabled) => {
        if (cancelled) return;
        const cur = useCompanionStore.getState().settings.autoStart;
        if (Boolean(enabled) !== cur) {
          updateSettings({ autoStart: Boolean(enabled) });
        }
      })
      .catch(() => {});

    if (!hotkeyReport) {
      invoke<HotkeyBindReport>("update_global_hotkeys", {
        toggleHotkey: settings.toggleHotkey,
        captureHotkey: settings.captureHotkey,
        selectionHotkey: settings.selectionHotkey,
      })
        .then((report) => {
          if (!cancelled) setHotkeyReport(report);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      if (recordingSlotRef.current) {
        invoke<HotkeyBindReport | null>("set_hotkeys_suspended", { suspended: false })
          .then((rep) => {
            if (rep) setHotkeyReport(rep);
          })
          .catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startRecording = async (slot: HotkeySlotKey) => {
    if (recordingSlot === slot) {
      cancelRecording();
      return;
    }
    recordingSlotRef.current = slot;
    setRecordingSlot(slot);
    setLivePreview("请直接按键...");
    try {
      await invoke("set_hotkeys_suspended", { suspended: true });
    } catch {
      // ignore
    }
  };

  const cancelRecording = async () => {
    if (!recordingSlotRef.current) return;
    recordingSlotRef.current = null;
    setRecordingSlot(null);
    setLivePreview("");
    try {
      const rep = await invoke<HotkeyBindReport | null>("set_hotkeys_suspended", {
        suspended: false,
      });
      if (rep && !recordingSlotRef.current) {
        setHotkeyReport(rep);
      }
    } catch {
      // ignore
    }
  };

  const commitSlotShortcut = async (slot: HotkeySlotKey, newShortcut: string) => {
    recordingSlotRef.current = null;
    setRecordingSlot(null);
    setLivePreview("");
    const current = useCompanionStore.getState().settings;
    const next = {
      toggleHotkey: slot === "toggle" ? newShortcut : current.toggleHotkey,
      captureHotkey: slot === "capture" ? newShortcut : current.captureHotkey,
      selectionHotkey: slot === "selection" ? newShortcut : current.selectionHotkey,
    };
    await applyAndVerifyHotkeys(next);
  };

  useEffect(() => {
    if (!recordingSlot) return;

    const onWinKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const hasMod = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey;

      if (e.key === "Escape" && !hasMod) {
        cancelRecording();
        return;
      }

      if ((e.key === "Backspace" || e.key === "Delete") && !hasMod) {
        commitSlotShortcut(recordingSlot, "");
        return;
      }

      const mods: string[] = [];
      if (e.ctrlKey) mods.push("Ctrl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      if (e.metaKey) mods.push("Super");

      if (
        e.key === "Control" ||
        e.key === "Alt" ||
        e.key === "Shift" ||
        e.key === "Meta"
      ) {
        setLivePreview(
          mods.length > 0
            ? `${mods.map((m) => (m === "Super" ? "Win" : m)).join(" + ")} + ...`
            : "请直接按键..."
        );
        return;
      }

      const mainKey = codeToAcceleratorKey(e.code);
      if (!mainKey) {
        setLivePreview("暂不支持该键，请换键...");
        return;
      }

      const isFunctionOrSpecial =
        /^F([1-9]|1[0-9]|2[0-4])$/.test(mainKey) || mainKey === "Insert";
      if (!hasMod && !isFunctionOrSpecial) {
        setLivePreview("请搭配 Alt / Ctrl / Shift");
        return;
      }

      const accelerator = [...mods, mainKey].join("+");
      commitSlotShortcut(recordingSlot, accelerator);
    };

    const onWinKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const mods: string[] = [];
      if (e.ctrlKey) mods.push("Ctrl");
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      if (e.metaKey) mods.push("Win");
      if (mods.length === 0) {
        setLivePreview("请直接按键...");
      } else {
        setLivePreview(`${mods.join(" + ")} + ...`);
      }
    };

    const onWinPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest(".hotkey-recorder-btn")) {
        return;
      }
      cancelRecording();
    };

    window.addEventListener("keydown", onWinKeyDown, { capture: true });
    window.addEventListener("keyup", onWinKeyUp, { capture: true });
    window.addEventListener("pointerdown", onWinPointerDown, { capture: true });

    return () => {
      window.removeEventListener("keydown", onWinKeyDown, { capture: true });
      window.removeEventListener("keyup", onWinKeyUp, { capture: true });
      window.removeEventListener("pointerdown", onWinPointerDown, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordingSlot]);

  const handleResetDefaultHotkeys = async () => {
    recordingSlotRef.current = null;
    setRecordingSlot(null);
    setLivePreview("");
    await applyAndVerifyHotkeys({
      toggleHotkey: DEFAULT_SETTINGS.toggleHotkey,
      captureHotkey: DEFAULT_SETTINGS.captureHotkey,
      selectionHotkey: DEFAULT_SETTINGS.selectionHotkey,
    });
  };

  const renderConflictBadge = (slotStatus?: HotkeySlotStatus) => {
    if (!slotStatus) return null;
    if (slotStatus.status === "disabled") {
      return <span className="hotkey-status-badge muted">未设置</span>;
    }
    if (slotStatus.status === "conflict") {
      return (
        <span
          className="hotkey-status-badge conflict"
          title={slotStatus.message || "热键冲突"}
        >
          <AlertTriangle size={10} />
          <span>冲突</span>
        </span>
      );
    }
    return (
      <span className="hotkey-status-badge ok" title="快捷键注册成功，无冲突">
        <Check size={10} />
        <span>无冲突</span>
      </span>
    );
  };

  const renderHotkeyRow = (
    slot: HotkeySlotKey,
    label: string,
    currentValue: string,
    slotStatus?: HotkeySlotStatus
  ) => {
    const isRec = recordingSlot === slot;
    const isConflict = slotStatus?.status === "conflict";
    return (
      <div className="setting-row hotkey-setting-row">
        <div className="hotkey-label-wrap">
          <div className="hotkey-label-line">
            <span>{label}</span>
            {renderConflictBadge(slotStatus)}
          </div>
          {isConflict && slotStatus?.message && (
            <span className="hotkey-conflict-reason">{slotStatus.message}</span>
          )}
        </div>

        <button
          type="button"
          className={`hotkey-recorder-btn ${isRec ? "recording" : ""} ${
            isConflict ? "conflict" : ""
          }`}
          title="点击后直接按下快捷键设置（Backspace 清空，Esc 取消）"
          onClick={() => startRecording(slot)}
        >
          {isRec ? livePreview : formatShortcutLabel(currentValue)}
        </button>
      </div>
    );
  };

  const handleAutostartChange = async (checked: boolean) => {
    updateSettings({ autoStart: checked });
    try {
      if (checked) {
        await enableAutostart();
      } else {
        await disableAutostart();
      }
    } catch {
      // ignore
    }
  };

  const handleSelectionPopoverChange = (checked: boolean) => {
    updateSettings({ selectionPopoverEnabled: checked });
    invoke("set_selection_popover_enabled", { enabled: checked }).catch(() => {});
  };

  const handleSaveNewTemplate = () => {
    const cleanTrigger = tplTrigger.replace(/^\/+/, "").trim().toLowerCase();
    const cleanLabel = tplLabel.trim();
    const cleanPrompt = tplPrompt.trim();
    if (!cleanTrigger || !cleanPrompt) return;

    const newItem: PromptTemplate = {
      id: `tpl_${Date.now()}`,
      trigger: cleanTrigger,
      label: cleanLabel || cleanTrigger,
      prompt: `${cleanPrompt}\n\n`,
    };
    const nextList = [
      ...(settings.promptTemplates || []).filter((t) => t.trigger !== cleanTrigger),
      newItem,
    ];
    updateSettings({ promptTemplates: nextList });
    setTplTrigger("");
    setTplLabel("");
    setTplPrompt("");
    setAddingTpl(false);
  };

  const handleRemoveTemplate = (id: string) => {
    const nextList = (settings.promptTemplates || []).filter((t) => t.id !== id);
    updateSettings({ promptTemplates: nextList });
  };

  const handleCheckForUpdates = async () => {
    if (releaseState.status === "checking") return;
    setReleaseState({ status: "checking" });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8500);

    try {
      const resp = await fetch(GITHUB_LATEST_API_URL, {
        headers: {
          Accept: "application/vnd.github+json",
        },
        signal: controller.signal,
      });

      if (resp.status === 404) {
        setReleaseState({
          status: "up-to-date",
          latestTag: `v${CURRENT_APP_VERSION}`,
        });
        return;
      }

      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const data = (await resp.json()) as GitHubLatestReleaseResponse;
      const remoteTag = (data.tag_name || "").trim();
      if (!remoteTag) {
        setReleaseState({
          status: "up-to-date",
          latestTag: `v${CURRENT_APP_VERSION}`,
        });
        return;
      }

      const cmp = compareSemver(remoteTag, CURRENT_APP_VERSION);
      const releasePageUrl = data.html_url || GITHUB_RELEASES_URL;
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const setupAsset =
        assets.find((a) =>
          (a.name || "").toLowerCase().endsWith("-setup.exe")
        ) ||
        assets.find((a) => (a.name || "").toLowerCase().endsWith(".msi")) ||
        assets.find((a) => (a.name || "").toLowerCase().endsWith(".exe"));

      if (cmp > 0) {
        setReleaseState({
          status: "available",
          latestTag: remoteTag.startsWith("v") ? remoteTag : `v${remoteTag}`,
          downloadUrl: setupAsset?.browser_download_url || releasePageUrl,
          releasePageUrl,
        });
      } else {
        setReleaseState({
          status: "up-to-date",
          latestTag: remoteTag.startsWith("v") ? remoteTag : `v${remoteTag}`,
          releasePageUrl,
        });
      }
    } catch {
      setReleaseState({
        status: "error",
        errorText: "网络受限或请求超时，可直接前往 GitHub Releases 查看",
      });
    } finally {
      clearTimeout(timeoutId);
    }
  };

  return (
    <div className="drawer-body">
      <div className="drawer-header">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <Settings size={13} />
          <span>设置</span>
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setActiveDrawer("none")}
        >
          <X size={13.5} />
        </button>
      </div>

      <div className="panel-scroll" data-no-drag="true">
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-label">
              <strong>Gemini 网页会话状态</strong>
              <span className="setting-sub">自动复用系统代理 / TUN</span>
            </div>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: "2px 8px",
                borderRadius: 999,
                background: authState.loggedIn
                  ? "var(--md-success-bg)"
                  : "var(--md-danger-bg)",
                color: authState.loggedIn ? "var(--md-success)" : "var(--md-danger)",
              }}
            >
              {authState.loggedIn
                ? "● 已连接"
                : authState.hasGuestComposer
                ? "● 访客态"
                : "○ 待登录"}
            </span>
          </div>

          <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
            <button
              type="button"
              className="pill-btn active"
              onClick={() =>
                invoke("gemini_set_login_window_visible", {
                  visible: !loginWindowVisible,
                })
              }
            >
              <ExternalLink size={11.5} />
              <span>{loginWindowVisible ? "隐藏网页会话窗" : "打开网页会话窗"}</span>
            </button>

            <button
              type="button"
              className="pill-btn"
              onClick={() => invoke("gemini_reload_session", { logout: false })}
            >
              <RefreshCw size={11.5} />
              <span>重载连接</span>
            </button>

            <button
              type="button"
              className="pill-btn"
              onClick={() => invoke("gemini_reload_session", { logout: true })}
            >
              <LogOut size={11.5} />
              <span>切换账号</span>
            </button>
          </div>
        </div>

        {/* 斜杠快捷指令模板库 */}
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-label">
              <strong>斜杠快捷指令模板 (`/`)</strong>
              <span className="setting-sub">在输入框键入 / 即可快速调出预设提示词</span>
            </div>
            <div style={{ display: "inline-flex", gap: 4 }}>
              <button
                type="button"
                className="pill-btn"
                style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                onClick={() =>
                  updateSettings({ promptTemplates: DEFAULT_PROMPT_TEMPLATES })
                }
                title="恢复默认斜杠模板"
              >
                <RotateCcw size={10} />
              </button>
              <button
                type="button"
                className="pill-btn active"
                style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                onClick={() => setAddingTpl(!addingTpl)}
              >
                <Plus size={11} />
                <span>新增</span>
              </button>
            </div>
          </div>

          {addingTpl && (
            <div className="tpl-editor-box">
              <div style={{ display: "flex", gap: 5 }}>
                <input
                  type="text"
                  className="md-input"
                  style={{ width: "42%" }}
                  placeholder="触发词 如 review"
                  value={tplTrigger}
                  onChange={(e) => setTplTrigger(e.target.value)}
                />
                <input
                  type="text"
                  className="md-input"
                  style={{ flex: 1 }}
                  placeholder="显示名称 如 🔍 代码评审"
                  value={tplLabel}
                  onChange={(e) => setTplLabel(e.target.value)}
                />
              </div>
              <textarea
                className="md-textarea"
                placeholder="输入预设提示词正文..."
                value={tplPrompt}
                onChange={(e) => setTplPrompt(e.target.value)}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 5 }}>
                <button
                  type="button"
                  className="pill-btn"
                  style={{ height: 22, fontSize: 10.5 }}
                  onClick={() => setAddingTpl(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="pill-btn active"
                  style={{ height: 22, fontSize: 10.5 }}
                  onClick={handleSaveNewTemplate}
                >
                  保存模板
                </button>
              </div>
            </div>
          )}

          <div className="tpl-list-compact">
            {(settings.promptTemplates || []).map((tpl) => (
              <div key={tpl.id} className="tpl-item-row">
                <div className="tpl-item-info">
                  <span className="slash-trigger">/{tpl.trigger}</span>
                  <span className="tpl-item-label">{tpl.label}</span>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 20, height: 20 }}
                  title="删除模板"
                  onClick={() => handleRemoveTemplate(tpl.id)}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="setting-card">
          <div className="setting-label">
            <strong>全局默认指令前缀 (可选)</strong>
          </div>
          <textarea
            className="md-textarea"
            placeholder="留空则按原样发送提问..."
            value={settings.globalSystemPrompt}
            onChange={(e) => updateSettings({ globalSystemPrompt: e.target.value })}
          />
        </div>

        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-label">
              <strong>全局快捷键与划词联动</strong>
              <span className="setting-sub">点击右侧按键框后直接按下组合键即可生效</span>
            </div>
            <button
              type="button"
              className="pill-btn"
              style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
              title="恢复默认全局快捷键"
              onClick={handleResetDefaultHotkeys}
            >
              <RotateCcw size={10.5} />
              <span>默认</span>
            </button>
          </div>

          {renderHotkeyRow(
            "toggle",
            "唤起 / 折叠悬浮窗",
            settings.toggleHotkey,
            hotkeyReport?.toggle
          )}

          {renderHotkeyRow(
            "capture",
            "直接区域截图提问",
            settings.captureHotkey,
            hotkeyReport?.capture
          )}

          {renderHotkeyRow(
            "selection",
            "屏幕划词直达",
            settings.selectionHotkey,
            hotkeyReport?.selection
          )}

          <label className="setting-row" style={{ cursor: "pointer", marginTop: 2 }}>
            <div className="setting-label">
              <span>划词弹出快捷动作胶囊</span>
              <span className="setting-sub">
                {`按下 ${formatShortcutLabel(
                  settings.selectionHotkey || "Alt+Q"
                )} 取词时在光标旁弹出「翻译/解释/润色/总结」小浮条`}
              </span>
            </div>
            <input
              type="checkbox"
              checked={settings.selectionPopoverEnabled}
              onChange={(e) => handleSelectionPopoverChange(e.target.checked)}
            />
          </label>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <div className="setting-label">
              <span>划词自动关联前后文语境</span>
              <span className="setting-sub">
                取词时通过 UIA 游标克隆与局部离线 OCR 自动附带所在段落上下文，消除短词歧义并支持精准原位替换
              </span>
            </div>
            <input
              type="checkbox"
              checked={settings.contextAwareSelection !== false}
              onChange={(e) =>
                updateSettings({ contextAwareSelection: e.target.checked })
              }
            />
          </label>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <div className="setting-label">
              <span>长任务后台完成轻气泡提醒</span>
              <span className="setting-sub">
                收起为悬浮球或未展开对话抽屉时，回复生成结束自动滑出 5 秒摘要预览气泡
              </span>
            </div>
            <input
              type="checkbox"
              checked={settings.completionToastEnabled !== false}
              onChange={(e) =>
                updateSettings({ completionToastEnabled: e.target.checked })
              }
            />
          </label>
        </div>

        <div className="setting-card">
          <div className="setting-row">
            <strong>外观、尺寸与悬浮球参数</strong>
            {settings.customPanelSize && (
              <button
                type="button"
                className="pill-btn"
                style={{ height: 21, padding: "0 7px", fontSize: 10.5 }}
                onClick={() => updateSettings({ customPanelSize: null })}
                title="清除手动拖拽保存的窗口宽高"
              >
                重置窗口尺寸
              </button>
            )}
          </div>

          <div className="setting-row">
            <span>主题</span>
            <select
              className="md-input"
              value={settings.theme}
              onChange={(e) => updateSettings({ theme: e.target.value as ThemeMode })}
            >
              <option value="light">浅色 (Light)</option>
              <option value="dark">深色 (Dark)</option>
              <option value="system">跟随系统</option>
            </select>
          </div>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <span>默认宽屏阅读视图 (580×680)</span>
            <input
              type="checkbox"
              checked={settings.wideMode}
              onChange={(e) =>
                updateSettings({ wideMode: e.target.checked, customPanelSize: null })
              }
            />
          </label>

          <div className="setting-row">
            <span>悬浮球尺寸 ({settings.starSize}px)</span>
            <input
              type="range"
              min={28}
              max={54}
              value={settings.starSize}
              onChange={(e) => updateSettings({ starSize: Number(e.target.value) })}
            />
          </div>

          <div className="setting-row">
            <span>常态不透明度 ({Math.round(settings.starOpacity * 100)}%)</span>
            <input
              type="range"
              min={45}
              max={100}
              value={Math.round(settings.starOpacity * 100)}
              onChange={(e) =>
                updateSettings({ starOpacity: Number(e.target.value) / 100 })
              }
            />
          </div>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <span>靠屏幕左右边缘自动半隐藏</span>
            <input
              type="checkbox"
              checked={settings.edgeAutoHide}
              onChange={(e) => updateSettings({ edgeAutoHide: e.target.checked })}
            />
          </label>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <span>失焦自动折叠回悬浮球（未钉住时）</span>
            <input
              type="checkbox"
              checked={settings.collapseOnBlur}
              onChange={(e) => updateSettings({ collapseOnBlur: e.target.checked })}
            />
          </label>

          <label className="setting-row" style={{ cursor: "pointer" }}>
            <span>随系统开机自启</span>
            <input
              type="checkbox"
              checked={settings.autoStart}
              onChange={(e) => handleAutostartChange(e.target.checked)}
            />
          </label>
        </div>

        {/* 关于与版本更新检查卡片 */}
        <div className="setting-card">
          <div className="setting-row">
            <div className="setting-label">
              <strong>关于与检查更新 (v{CURRENT_APP_VERSION})</strong>
              <span className="setting-sub">
                Gemini Desktop Companion · 当前版本 v{CURRENT_APP_VERSION}
              </span>
            </div>

            <div style={{ display: "inline-flex", gap: 4, flexShrink: 0 }}>
              <button
                type="button"
                className="pill-btn active"
                style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
                disabled={releaseState.status === "checking"}
                onClick={() => void handleCheckForUpdates()}
              >
                <RefreshCw
                  size={10.5}
                  className={releaseState.status === "checking" ? "spin-icon" : ""}
                />
                <span>
                  {releaseState.status === "checking" ? "检查中..." : "检查更新"}
                </span>
              </button>

              <button
                type="button"
                className="pill-btn"
                style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                title="在默认浏览器打开 GitHub 开源仓库"
                onClick={() =>
                  invoke("open_external_url", { url: GITHUB_REPO_URL }).catch(() => {})
                }
              >
                <ExternalLink size={10.5} />
                <span>GitHub</span>
              </button>
            </div>
          </div>

          {releaseState.status === "up-to-date" && (
            <div
              style={{
                fontSize: 11,
                color: "var(--md-success)",
                background: "var(--md-success-bg)",
                padding: "4px 8px",
                borderRadius: 8,
                display: "flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <Check size={12} />
              <span>当前已是最新版本 (v{CURRENT_APP_VERSION})</span>
            </div>
          )}

          {releaseState.status === "available" && (
            <div
              style={{
                fontSize: 11,
                background: "var(--md-primary-container)",
                color: "var(--md-on-primary-container)",
                padding: "6px 9px",
                borderRadius: 9,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontWeight: 600 }}>
                ✦ 发现新版本 {releaseState.latestTag}
              </span>
              <div style={{ display: "inline-flex", gap: 4 }}>
                <button
                  type="button"
                  className="pill-btn active"
                  style={{ height: 22, padding: "0 8px", fontSize: 10.5 }}
                  onClick={() =>
                    invoke("open_external_url", {
                      url: releaseState.downloadUrl || GITHUB_RELEASES_URL,
                    }).catch(() => {})
                  }
                >
                  <Download size={10.5} />
                  <span>一键下载新版本</span>
                </button>
                {releaseState.releasePageUrl &&
                  releaseState.releasePageUrl !== releaseState.downloadUrl && (
                    <button
                      type="button"
                      className="pill-btn"
                      style={{ height: 22, padding: "0 7px", fontSize: 10.5 }}
                      onClick={() =>
                        invoke("open_external_url", {
                          url: releaseState.releasePageUrl,
                        }).catch(() => {})
                      }
                    >
                      <span>日志</span>
                    </button>
                  )}
              </div>
            </div>
          )}

          {releaseState.status === "error" && (
            <div
              style={{
                fontSize: 11,
                color: "var(--md-text-secondary)",
                background: "var(--md-surface-container)",
                padding: "5px 8px",
                borderRadius: 8,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
              }}
            >
              <span>{releaseState.errorText}</span>
              <button
                type="button"
                className="pill-btn"
                style={{ height: 21, padding: "0 7px", fontSize: 10.5, flexShrink: 0 }}
                onClick={() =>
                  invoke("open_external_url", { url: GITHUB_RELEASES_URL }).catch(
                    () => {}
                  )
                }
              >
                <ExternalLink size={10} />
                <span>打开 Releases</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
