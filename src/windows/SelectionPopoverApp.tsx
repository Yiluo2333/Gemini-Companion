import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check } from "lucide-react";

type SelectionActionType = "translate" | "explain" | "polish" | "summarize" | "ask";

interface SelectionPopoverPayload {
  text?: string;
}

const ACTION_ITEMS: Array<{
  action: SelectionActionType;
  emoji: string;
  label: string;
  title: string;
}> = [
  { action: "translate", emoji: "🌐", label: "翻译", title: "智能中英互译选中文本" },
  { action: "explain", emoji: "💡", label: "解释", title: "通俗解释概念或代码" },
  { action: "polish", emoji: "✨", label: "润色", title: "优化表达与润色文笔" },
  { action: "summarize", emoji: "📝", label: "总结", title: "提炼核心要点" },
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
  const textRef = useRef<string>("");
  const receivedEventRef = useRef<boolean>(false);
  const actingRef = useRef<boolean>(false);
  const actingResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const freshPayloadRef = useRef<boolean>(false);

  const clearActingResetTimer = useCallback(() => {
    if (actingResetTimerRef.current) {
      clearTimeout(actingResetTimerRef.current);
      actingResetTimerRef.current = null;
    }
  }, []);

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
    };
  }, [clearActingResetTimer]);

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

    // 1. Pull pending selection text on mount so first show never misses an event
    invoke<string | null>("get_pending_selection_text")
      .then((initial) => {
        if (active && initial && !receivedEventRef.current) {
          clearActingResetTimer();
          actingRef.current = false;
          freshPayloadRef.current = true;
          setHiddenOptimistic(false);
          updateSelectedText(initial);
        }
      })
      .catch(() => {});

    // 2. Listen to live selection-popover-data events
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
        actingRef.current = false;
        freshPayloadRef.current = true;
        setHiddenOptimistic(false);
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
  }, [clearActingResetTimer, updateSelectedText]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        freshPayloadRef.current = false;
        setHiddenOptimistic(true);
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
    async (action: SelectionActionType) => {
      if (actingRef.current) return;
      armActingGuard();
      freshPayloadRef.current = false;
      setHiddenOptimistic(true);

      const targetText = (await resolveCurrentText()).trim();
      if (!targetText) {
        await invoke("hide_selection_popover").catch(() => {});
        return;
      }
      invoke("hide_selection_popover").catch(() => {});
      await invoke("trigger_selection_action", {
        text: targetText,
        action,
      }).catch(() => {});
    },
    [armActingGuard, resolveCurrentText]
  );

  const handleCopy = useCallback(async () => {
    if (actingRef.current) return;
    armActingGuard();
    freshPayloadRef.current = false;
    setHiddenOptimistic(true);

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
  }, [armActingGuard, resolveCurrentText]);

  return (
    <div
      className="selection-popover-stage"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          freshPayloadRef.current = false;
          setHiddenOptimistic(true);
          invoke("hide_selection_popover").catch(() => {});
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        freshPayloadRef.current = false;
        setHiddenOptimistic(true);
        invoke("hide_selection_popover").catch(() => {});
      }}
    >
      <div
        className="selection-popover-pill"
        style={hiddenOptimistic ? { opacity: 0, pointerEvents: "none" } : undefined}
        onMouseDown={(e) => e.preventDefault()}
      >
        {ACTION_ITEMS.map((item) => (
          <button
            key={item.action}
            type="button"
            className={`sel-action-btn ${item.action === "ask" ? "ask" : ""}`}
            title={item.title}
            onClick={() => handleAction(item.action)}
          >
            <span className="sel-action-emoji" aria-hidden="true">
              {item.emoji}
            </span>
            <span>{item.label}</span>
          </button>
        ))}

        <div className="sel-divider" />

        <button
          type="button"
          className="sel-action-btn"
          title="复制选中文本"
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
    </div>
  );
};
