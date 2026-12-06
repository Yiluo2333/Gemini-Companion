import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, ChevronDown } from "lucide-react";
import { POLISH_STYLE_PRESETS } from "../utils/contextFormatter";

type BaseActionType =
  | "translate"
  | "explain"
  | "polish"
  | "replace"
  | "summarize"
  | "collect"
  | "ask";

interface SelectionPopoverPayload {
  text?: string;
}

const ACTION_ITEMS: Array<{
  action: BaseActionType;
  emoji: string;
  label: string;
  title: string;
  hasStyles?: boolean;
}> = [
  { action: "translate", emoji: "🌐", label: "翻译", title: "结合语境中英互译选中文本" },
  { action: "explain", emoji: "💡", label: "解释", title: "结合上下文解释含义或代码" },
  {
    action: "polish",
    emoji: "✨",
    label: "润色",
    title: "点击直接流畅润色 · 悬停可选择精炼/扩写/学术/商务等风格",
    hasStyles: true,
  },
  {
    action: "replace",
    emoji: "⇄",
    label: "替换",
    title: "点击直接原位润色替换 · 悬停可选择不同改写风格写回原窗口",
    hasStyles: true,
  },
  { action: "summarize", emoji: "📝", label: "总结", title: "提炼核心要点" },
  {
    action: "collect",
    emoji: "📥",
    label: "暂存",
    title: "连同所在段落语境收入灵感暂存篮，可跨页连续收集后合并提问",
  },
  { action: "ask", emoji: "💬", label: "追问", title: "带入悬浮窗补充追问" },
];

function syncOverlayThemeFromSettings() {
  try {
    const raw = localStorage.getItem("gemini_companion_settings_v2");
    const parsed = raw ? (JSON.parse(raw) as { theme?: string }) : null;
    const pref = parsed?.theme || "system";
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const resolved =
      pref === "dark" || pref === "light" ? pref : mq.matches ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", resolved);
  } catch {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    document.documentElement.setAttribute("data-theme", mq.matches ? "dark" : "light");
  }
}

export const SelectionPopoverApp: React.FC = () => {
  const [text, setText] = useState<string>("");
  const [copied, setCopied] = useState<boolean>(false);
  const [hiddenOptimistic, setHiddenOptimistic] = useState<boolean>(false);
  const [styleMenuMode, setStyleMenuMode] = useState<"polish" | "replace" | null>(
    null
  );
  const textRef = useRef<string>("");
  const receivedEventRef = useRef<boolean>(false);
  const actingRef = useRef<boolean>(false);
  const actingResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collapseStyleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const freshPayloadRef = useRef<boolean>(false);

  const clearActingResetTimer = useCallback(() => {
    if (actingResetTimerRef.current) {
      clearTimeout(actingResetTimerRef.current);
      actingResetTimerRef.current = null;
    }
  }, []);

  const clearStyleCollapseTimer = useCallback(() => {
    if (collapseStyleTimerRef.current) {
      clearTimeout(collapseStyleTimerRef.current);
      collapseStyleTimerRef.current = null;
    }
  }, []);

  const openStyleSubbar = useCallback(
    (mode: "polish" | "replace") => {
      clearStyleCollapseTimer();
      setStyleMenuMode((prev) => {
        if (prev !== mode) {
          invoke("set_selection_popover_expanded", { expanded: true }).catch(
            () => {}
          );
        }
        return mode;
      });
    },
    [clearStyleCollapseTimer]
  );

  const scheduleCloseStyleSubbar = useCallback(
    (delayMs = 150) => {
      clearStyleCollapseTimer();
      collapseStyleTimerRef.current = setTimeout(() => {
        setStyleMenuMode(null);
        invoke("set_selection_popover_expanded", { expanded: false }).catch(
          () => {}
        );
      }, delayMs);
    },
    [clearStyleCollapseTimer]
  );

  const closeStyleSubbarImmediate = useCallback(() => {
    clearStyleCollapseTimer();
    setStyleMenuMode(null);
    invoke("set_selection_popover_expanded", { expanded: false }).catch(() => {});
  }, [clearStyleCollapseTimer]);

  const armActingGuard = useCallback(() => {
    actingRef.current = true;
    clearActingResetTimer();
    actingResetTimerRef.current = setTimeout(() => {
      actingRef.current = false;
      actingResetTimerRef.current = null;
    }, 400);
  }, [clearActingResetTimer]);

  const updateSelectedText = useCallback((nextText: string) => {
    textRef.current = nextText;
    setText(nextText);
    setCopied(false);
  }, []);

  useEffect(() => {
    return () => {
      clearActingResetTimer();
      clearStyleCollapseTimer();
    };
  }, [clearActingResetTimer, clearStyleCollapseTimer]);

  useEffect(() => {
    syncOverlayThemeFromSettings();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onThemeChange = () => syncOverlayThemeFromSettings();
    mq.addEventListener("change", onThemeChange);
    window.addEventListener("storage", onThemeChange);
    return () => {
      mq.removeEventListener("change", onThemeChange);
      window.removeEventListener("storage", onThemeChange);
    };
  }, []);

  useEffect(() => {
    let active = true;

    invoke<string | null>("get_pending_selection_text")
      .then((initial) => {
        if (active && initial && !receivedEventRef.current) {
          clearActingResetTimer();
          actingRef.current = false;
          freshPayloadRef.current = true;
          setHiddenOptimistic(false);
          setStyleMenuMode(null);
          updateSelectedText(initial);
        }
      })
      .catch(() => {});

    const unlistenPromise = listen<SelectionPopoverPayload | string>(
      "selection-popover-data",
      (event) => {
        const incoming =
          typeof event.payload === "string"
            ? event.payload
            : event.payload && typeof event.payload.text === "string"
              ? event.payload.text
              : "";
        clearActingResetTimer();
        clearStyleCollapseTimer();
        actingRef.current = false;
        freshPayloadRef.current = true;
        setHiddenOptimistic(false);
        setStyleMenuMode(null);
        if (incoming) {
          receivedEventRef.current = true;
          updateSelectedText(incoming);
        }
      }
    );

    const onVisibilityOrWake = () => {
      if (document.visibilityState === "visible" && freshPayloadRef.current) {
        clearActingResetTimer();
        actingRef.current = false;
        setHiddenOptimistic(false);
      }
    };

    const onMouseMove = () => {
      if (freshPayloadRef.current) {
        actingRef.current = false;
        setHiddenOptimistic((prev) => (prev ? false : prev));
      }
    };

    document.addEventListener("visibilitychange", onVisibilityOrWake);
    window.addEventListener("focus", onVisibilityOrWake);
    window.addEventListener("mousemove", onMouseMove);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisibilityOrWake);
      window.removeEventListener("focus", onVisibilityOrWake);
      window.removeEventListener("mousemove", onMouseMove);
      unlistenPromise.then((un) => un());
    };
  }, [clearActingResetTimer, clearStyleCollapseTimer, updateSelectedText]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        freshPayloadRef.current = false;
        setHiddenOptimistic(true);
        setStyleMenuMode(null);
        invoke("hide_selection_popover").catch(() => {});
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const resolveCurrentText = useCallback(async (): Promise<string> => {
    if (textRef.current.trim()) {
      return textRef.current;
    }
    const pending = await invoke<string | null>("get_pending_selection_text").catch(
      () => null
    );
    if (pending) {
      updateSelectedText(pending);
      return pending;
    }
    return text;
  }, [text, updateSelectedText]);

  const handleAction = useCallback(
    async (action: string) => {
      if (actingRef.current) return;
      armActingGuard();
      clearStyleCollapseTimer();
      freshPayloadRef.current = false;
      setHiddenOptimistic(true);
      setStyleMenuMode(null);

      const rawTargetText = await resolveCurrentText();
      if (!rawTargetText.trim()) {
        await invoke("hide_selection_popover").catch(() => {});
        return;
      }
      invoke("hide_selection_popover").catch(() => {});
      await invoke("trigger_selection_action", {
        text: rawTargetText,
        action,
      }).catch(() => {});
    },
    [armActingGuard, clearStyleCollapseTimer, resolveCurrentText]
  );

  const handleCopy = useCallback(async () => {
    if (actingRef.current) return;
    armActingGuard();
    clearStyleCollapseTimer();
    freshPayloadRef.current = false;
    setHiddenOptimistic(true);
    setStyleMenuMode(null);

    const targetText = await resolveCurrentText();
    if (targetText) {
      try {
        await invoke("copy_plain_text_to_clipboard", { text: targetText });
      } catch {
        try {
          await navigator.clipboard.writeText(targetText);
        } catch {
          const ta = document.createElement("textarea");
          ta.value = targetText;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.focus();
          ta.select();
          try {
            document.execCommand("copy");
          } catch {
            // ignore fallback error
          }
          document.body.removeChild(ta);
        }
      }
      setCopied(true);
    }
    await invoke("hide_selection_popover").catch(() => {});
  }, [armActingGuard, clearStyleCollapseTimer, resolveCurrentText]);

  return (
    <div
      className="selection-popover-stage"
      onMouseLeave={() => {
        if (styleMenuMode) {
          scheduleCloseStyleSubbar(180);
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          freshPayloadRef.current = false;
          setHiddenOptimistic(true);
          setStyleMenuMode(null);
          invoke("hide_selection_popover").catch(() => {});
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        freshPayloadRef.current = false;
        setHiddenOptimistic(true);
        setStyleMenuMode(null);
        invoke("hide_selection_popover").catch(() => {});
      }}
    >
      <div
        className="selection-popover-stack"
        style={hiddenOptimistic ? { opacity: 0, pointerEvents: "none" } : undefined}
        onMouseDown={(e) => e.preventDefault()}
      >
        <div className="selection-popover-pill">
          {ACTION_ITEMS.map((item) => {
            const isStyleActive = styleMenuMode === item.action;
            return (
              <button
                key={item.action}
                type="button"
                className={`sel-action-btn ${item.action === "ask" ? "ask" : ""} ${
                  isStyleActive ? "style-open" : ""
                }`}
                title={item.title}
                onMouseEnter={() => {
                  if (item.action === "polish" || item.action === "replace") {
                    openStyleSubbar(item.action);
                  } else if (styleMenuMode) {
                    closeStyleSubbarImmediate();
                  }
                }}
                onClick={() => handleAction(item.action)}
              >
                <span className="sel-action-emoji" aria-hidden="true">
                  {item.emoji}
                </span>
                <span>{item.label}</span>
                {item.hasStyles && (
                  <ChevronDown
                    size={9.5}
                    style={{ opacity: 0.68, marginLeft: -1 }}
                  />
                )}
              </button>
            );
          })}

          <div className="sel-divider" />

          <button
            type="button"
            className="sel-action-btn"
            title="复制选中文本"
            onMouseEnter={() => {
              if (styleMenuMode) closeStyleSubbarImmediate();
            }}
            onClick={handleCopy}
          >
            {copied ? (
              <Check size={12.5} />
            ) : (
              <span className="sel-action-emoji" aria-hidden="true">
                📋
              </span>
            )}
            <span>复制</span>
          </button>
        </div>

        {styleMenuMode && (
          <div
            className="selection-style-subbar"
            onMouseEnter={clearStyleCollapseTimer}
          >
            <span className="sel-style-mode-tag">
              {styleMenuMode === "replace" ? "⇄ 替换风格" : "✨ 润色风格"}
            </span>
            {POLISH_STYLE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="sel-style-chip"
                title={preset.title}
                onClick={() =>
                  handleAction(
                    preset.id === "standard"
                      ? styleMenuMode
                      : `${styleMenuMode}:${preset.id}`
                  )
                }
              >
                <span aria-hidden="true">{preset.emoji}</span>
                <span>{preset.shortLabel}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
