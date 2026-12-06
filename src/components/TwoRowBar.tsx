import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import {
  AppWindow,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  FileText,
  Ghost,
  GripVertical,
  Loader2,
  Lock,
  LogIn,
  Maximize2,
  MessageSquareText,
  Minimize2,
  Paperclip,
  Pin,
  Plus,
  Quote,
  SendHorizontal,
  Settings,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  cancelActiveGenerationIfRunning,
  hasConflictedHotkeySlot,
  ingestFilesIntoStore,
  useCompanionStore,
} from "../store/useCompanionStore";
import { GeminiStarSvg } from "./FloatingStar";
import {
  ActiveWindowCaptureResult,
  ContextSnippet,
  GeminiModelOption,
  PromptTemplate,
} from "../types";
import {
  POLISH_STYLE_PRESETS,
  buildMarkedSurroundingContext,
  buildSelectionActionPrompt,
  formatSnippetShortBadge,
  formatSnippetSourceLabel,
  hasRichSurroundingContext,
} from "../utils/contextFormatter";
import { isSameModel } from "../utils/modelName";
import type { SendPromptOptions } from "../windows/CompanionApp";

interface TwoRowBarProps {
  onSend: (
    overrideTextOrOpts?: string | SendPromptOptions,
    overrideImages?: string[]
  ) => void;
  onStartScreenshot: () => void;
  onCollapse: () => void;
  collapseBtnRef?: React.RefObject<HTMLButtonElement>;
  barRef?: React.RefObject<HTMLDivElement>;
}

interface QuickIntentChip {
  id: string;
  label: string;
  title?: string;
  hideKbd?: boolean;
  onTrigger: () => void;
  loading?: boolean;
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export const TwoRowBar: React.FC<TwoRowBarProps> = ({
  onSend,
  onStartScreenshot,
  onCollapse,
  collapseBtnRef,
  barRef,
}) => {
  const {
    isExpanded,
    expandDirection,
    inputText,
    inputSource,
    setInputText,
    quotedText,
    setQuotedText,
    contextSnippets,
    addContextSnippet,
    removeContextSnippet,
    clearContextSnippets,
    lastSourceHwnd,
    lastSourceTitle,
    lastSourceRawSelection,
    attachedImages,
    addAttachedImage,
    removeAttachedImage,
    attachedFiles,
    removeAttachedFile,
    selectedModelBadge,
    setSelectedModelBadge,
    availableModels,
    thinkingLevels,
    selectedThinkingLevel,
    setSelectedThinkingLevel,
    isTemporaryChat,
    setTemporaryChatLocal,
    completionToast,
    dismissCompletionToast,
    modelMenuOpen,
    setModelMenuOpen,
    slashMenuOpen,
    setSlashMenuOpen,
    expandedComposer,
    setExpandedComposer,
    focusComposerTick,
    setLightbox,
    isGenerating,
    isPinned,
    setPinned,
    activeDrawer,
    setActiveDrawer,
    hasChatPanelContent,
    isNotebookSession,
    currentSessionTitle,
    createNewSession,
    loggedIn,
    hasGuestComposer,
    isStandaloneNotebookHost,
    activeGemTitle,
    promptTemplates,
    captureHotkey,
    contextAwareSelection,
    hasHotkeyConflict,
  } = useCompanionStore(
    useShallow((s) => {
      const curSess = s.sessions.find((x) => x.id === s.currentSessionId);
      return {
        isExpanded: s.isExpanded,
        expandDirection: s.expandDirection,
        inputText: s.inputText,
        inputSource: s.inputSource,
        setInputText: s.setInputText,
        quotedText: s.quotedText,
        setQuotedText: s.setQuotedText,
        contextSnippets: s.contextSnippets,
        addContextSnippet: s.addContextSnippet,
        removeContextSnippet: s.removeContextSnippet,
        clearContextSnippets: s.clearContextSnippets,
        lastSourceHwnd: s.lastSourceHwnd,
        lastSourceTitle: s.lastSourceTitle,
        lastSourceRawSelection: s.lastSourceRawSelection,
        attachedImages: s.attachedImages,
        addAttachedImage: s.addAttachedImage,
        removeAttachedImage: s.removeAttachedImage,
        attachedFiles: s.attachedFiles,
        removeAttachedFile: s.removeAttachedFile,
        selectedModelBadge: s.selectedModelBadge,
        setSelectedModelBadge: s.setSelectedModelBadge,
        availableModels: s.availableModels,
        thinkingLevels: s.thinkingLevels,
        selectedThinkingLevel: s.selectedThinkingLevel,
        setSelectedThinkingLevel: s.setSelectedThinkingLevel,
        isTemporaryChat: s.isTemporaryChat,
        setTemporaryChatLocal: s.setTemporaryChatLocal,
        completionToast: s.completionToast,
        dismissCompletionToast: s.dismissCompletionToast,
        modelMenuOpen: s.modelMenuOpen,
        setModelMenuOpen: s.setModelMenuOpen,
        slashMenuOpen: s.slashMenuOpen,
        setSlashMenuOpen: s.setSlashMenuOpen,
        expandedComposer: s.expandedComposer,
        setExpandedComposer: s.setExpandedComposer,
        focusComposerTick: s.focusComposerTick,
        setLightbox: s.setLightbox,
        isGenerating: s.isGenerating,
        isPinned: s.isPinned,
        setPinned: s.setPinned,
        activeDrawer: s.activeDrawer,
        setActiveDrawer: s.setActiveDrawer,
        hasChatPanelContent:
          (curSess?.messages.length || 0) > 0 ||
          (curSess?.pastChats?.length || 0) > 0 ||
          curSess?.kind === "notebook",
        isNotebookSession: curSess?.kind === "notebook",
        currentSessionTitle: curSess?.title || "",
        createNewSession: s.createNewSession,
        loggedIn: s.authState.loggedIn,
        hasGuestComposer: s.authState.hasGuestComposer,
        isStandaloneNotebookHost: Boolean(s.authState.isNotebookMode),
        activeGemTitle: s.activeGemTitle,
        promptTemplates: s.settings.promptTemplates,
        captureHotkey: s.settings.captureHotkey,
        contextAwareSelection: s.settings.contextAwareSelection !== false,
        hasHotkeyConflict: hasConflictedHotkeySlot(s.hotkeyReport),
      };
    })
  );

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastModelDiscoverAtRef = useRef<number>(0);
  const [slashIndex, setSlashIndex] = useState(0);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [winCtxLoading, setWinCtxLoading] = useState(false);
  const [intentStyleMode, setIntentStyleMode] = useState<"polish" | "replace" | null>(
    null
  );

  useEffect(() => {
    setIntentStyleMode(null);
  }, [inputText, quotedText, attachedImages.length, isExpanded]);

  useEffect(() => {
    if (!completionToast || activeDrawer === "chat") return;
    const t = setTimeout(() => {
      dismissCompletionToast();
    }, 5200);
    return () => clearTimeout(t);
  }, [completionToast, activeDrawer, dismissCompletionToast]);

  const popMenuUpward = expandDirection === "up";

  // Auto-focus composer at end of text upon expand, selection grab, or screenshot attach
  useEffect(() => {
    if (!isExpanded) return;
    const raf = requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isExpanded, focusComposerTick]);

  // Dynamic textarea height adjustment
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!inputText && !expandedComposer) {
      el.style.height = "18px";
      return;
    }
    el.style.height = "18px";
    const maxH = expandedComposer ? 168 : 54;
    const minH = expandedComposer ? 92 : 18;
    el.style.height = `${Math.max(minH, Math.min(el.scrollHeight, maxH))}px`;
  }, [inputText, expandedComposer]);

  // Filtered `/slash` templates
  const filteredTemplates = useMemo(() => {
    if (!slashMenuOpen || !inputText.startsWith("/")) return [];
    const query = inputText.slice(1).trim().toLowerCase();
    const list = promptTemplates || [];
    if (!query) return list;
    return list.filter(
      (t) =>
        t.trigger.toLowerCase().includes(query) ||
        t.label.toLowerCase().includes(query)
    );
  }, [slashMenuOpen, inputText, promptTemplates]);

  useEffect(() => {
    setSlashIndex(0);
    if (slashMenuOpen && filteredTemplates.length === 0) {
      setSlashMenuOpen(false);
    }
  }, [filteredTemplates.length, slashMenuOpen, setSlashMenuOpen]);

  const applySlashTemplate = (tpl: PromptTemplate) => {
    setSlashMenuOpen(false);
    setInputText(tpl.prompt, "manual");
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(tpl.prompt.length, tpl.prompt.length);
      }
    });
  };

  const handleOfflineOcrOnFirstImage = async () => {
    if (attachedImages.length === 0 || ocrLoading) return;
    setOcrLoading(true);
    try {
      const recognized = await invoke<string>("ocr_image_data_url", {
        imageDataUrl: attachedImages[0],
      });
      if (recognized && recognized.trim()) {
        setInputText(recognized.trim(), "selection");
      } else {
        setInputText("（未在截图中识别到清晰文字）", "manual");
      }
      useCompanionStore.getState().bumpFocusTick();
    } catch (err) {
      setInputText(`（离线 OCR 调用失败：${String(err)}）`, "manual");
    } finally {
      setOcrLoading(false);
    }
  };

  // Dynamic Quick Intent Chips (Image mode or Selection Text mode)
  const intentChips: QuickIntentChip[] = useMemo(() => {
    if (isGenerating) return [];

    if (attachedImages.length > 0 && !inputText.trim()) {
      return [
        {
          id: "img_solve",
          label: "📖 解析解答",
          onTrigger: () =>
            onSend({
              overrideText: "请详细解析图片中的内容并给出清晰准确的解答。",
              displayText: "📖 解析截图内容",
              clearComposer: true,
            }),
        },
        {
          id: "img_ocr",
          label: ocrLoading ? "识别中..." : "🔤 离线OCR",
          loading: ocrLoading,
          onTrigger: () => void handleOfflineOcrOnFirstImage(),
        },
        {
          id: "img_latex",
          label: "∑ 转LaTeX",
          onTrigger: () =>
            onSend({
              overrideText:
                "请识别图片中的数学公式或结构内容，输出标准 Markdown + LaTeX 源码并附必要说明。",
              displayText: "∑ 提取图中公式转 LaTeX",
              clearComposer: true,
            }),
        },
        {
          id: "img_trans",
          label: "🌐 截图翻译",
          onTrigger: () =>
            onSend({
              overrideText:
                "请识别图片中的文字并精准翻译（外文译为中文，中文译为英文），保持原有段落层次。",
              displayText: "🌐 翻译截图内容",
              clearComposer: true,
            }),
        },
      ];
    }

    const selectionBody =
      inputSource === "selection" && inputText.trim()
        ? inputText.trim()
        : quotedText && !inputText.trim()
        ? quotedText.trim()
        : "";

    if (selectionBody) {
      const singleSelectionSnippet =
        !inputText.trim() &&
        contextSnippets.length === 1 &&
        contextSnippets[0].kind !== "window"
          ? contextSnippets[0]
          : null;

      const targetHwnd =
        singleSelectionSnippet?.sourceHwnd || lastSourceHwnd || null;
      const rawOriginalText =
        singleSelectionSnippet?.text ||
        (inputSource === "selection" && inputText.trim()
          ? inputText
          : lastSourceRawSelection || selectionBody);

      const snippetForPrompt: ContextSnippet = singleSelectionSnippet || {
        id: "bar_inline_sel",
        text: rawOriginalText,
        sourceHwnd: targetHwnd || undefined,
        sourceTitle: lastSourceTitle || undefined,
        kind: "selection",
      };

      const canReplaceInSource = Boolean(
        targetHwnd && targetHwnd !== 0 && contextSnippets.length <= 1
      );

      const runPresetAction = (actionId: string, autoReplace = false) => {
        setIntentStyleMode(null);
        setActiveDrawer("chat");
        const { composedText, displayLabel } = buildSelectionActionPrompt(
          actionId,
          snippetForPrompt,
          contextAwareSelection
        );
        onSend({
          overrideText: composedText,
          overrideQuote: null,
          displayText: displayLabel,
          clearComposer: true,
          autoReplaceHwnd:
            autoReplace && targetHwnd ? targetHwnd : undefined,
          autoReplaceOriginalRaw: autoReplace ? rawOriginalText : undefined,
        });
      };

      if (intentStyleMode === "polish" || intentStyleMode === "replace") {
        const isReplace = intentStyleMode === "replace";
        const modeTitle = isReplace ? "原位替换" : "润色";
        return [
          {
            id: "style_back",
            label: "←",
            title: "返回上一级快捷操作 (Esc)",
            hideKbd: true,
            onTrigger: () => setIntentStyleMode(null),
          },
          ...POLISH_STYLE_PRESETS.map((preset, idx) => ({
            id: `style_${intentStyleMode}_${preset.id}`,
            label: `${preset.emoji} ${preset.shortLabel}`,
            title: `${modeTitle} · ${preset.fullLabel}：${preset.title} (Alt+${idx + 2})`,
            hideKbd: true,
            onTrigger: () =>
              runPresetAction(`${intentStyleMode}:${preset.id}`, isReplace),
          })),
        ];
      }

      const baseChips: QuickIntentChip[] = [
        {
          id: "txt_trans",
          label: "🌐 翻译",
          onTrigger: () => runPresetAction("translate", false),
        },
        {
          id: "txt_explain",
          label: "💡 解释",
          onTrigger: () => runPresetAction("explain", false),
        },
        {
          id: "txt_polish",
          label: "✨ 润色 ▾",
          title: "点击选择润色风格（流畅 / 精炼 / 扩写 / 学术 / 商务 / 自然）",
          onTrigger: () => setIntentStyleMode("polish"),
        },
      ];

      if (canReplaceInSource) {
        baseChips.push({
          id: "txt_replace",
          label: "⇄ 替换 ▾",
          title: "点击选择改写风格并直接原位写回原窗口",
          onTrigger: () => setIntentStyleMode("replace"),
        });
      }

      baseChips.push({
        id: "txt_sum",
        label: "📝 总结",
        hideKbd: canReplaceInSource,
        onTrigger: () => runPresetAction("summarize", false),
      });

      return baseChips;
    }

    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    attachedImages,
    inputText,
    inputSource,
    quotedText,
    contextSnippets,
    lastSourceHwnd,
    lastSourceTitle,
    lastSourceRawSelection,
    contextAwareSelection,
    intentStyleMode,
    isGenerating,
    ocrLoading,
    onSend,
  ]);

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (files && files.length > 0) {
      e.preventDefault();
      void ingestFilesIntoStore(files);
      return;
    }

    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") {
            addAttachedImage(reader.result);
          }
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const isIme = e.nativeEvent.isComposing || e.keyCode === 229;

    if (e.key === "Escape" && intentStyleMode && !isIme) {
      e.preventDefault();
      e.stopPropagation();
      setIntentStyleMode(null);
      return;
    }

    // Alt+1..9 triggers dynamic intent chips (including 6-style presets)
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !isIme) {
      const digit = Number(e.key);
      if (digit >= 1 && digit <= 9 && intentChips[digit - 1]) {
        e.preventDefault();
        intentChips[digit - 1].onTrigger();
        return;
      }
    }

    // Slash menu keyboard navigation
    if (slashMenuOpen && filteredTemplates.length > 0 && !isIme) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % filteredTemplates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex(
          (i) => (i - 1 + filteredTemplates.length) % filteredTemplates.length
        );
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        const chosen = filteredTemplates[slashIndex] || filteredTemplates[0];
        if (chosen) applySlashTemplate(chosen);
        return;
      }
    }

    // Recall previous user message on ArrowUp in empty composer
    if (e.key === "ArrowUp" && !inputText && !isIme) {
      const st = useCompanionStore.getState();
      const curSess = st.sessions.find((x) => x.id === st.currentSessionId);
      const msgs = curSess?.messages || [];
      for (let i = msgs.length - 1; i >= 0; i--) {
        const candidate = msgs[i].rawPrompt || msgs[i].content;
        if (msgs[i].role === "user" && candidate) {
          e.preventDefault();
          setInputText(candidate, "manual");
          requestAnimationFrame(() => {
            textareaRef.current?.setSelectionRange(candidate.length, candidate.length);
          });
          break;
        }
      }
      return;
    }

    // Send on Enter ( strictly guarded against IME composition! )
    if (e.key === "Enter" && !e.shiftKey && !isIme) {
      e.preventDefault();
      const canSend =
        Boolean(inputText.trim()) ||
        attachedImages.length > 0 ||
        attachedFiles.length > 0 ||
        Boolean(quotedText);
      if (!isGenerating && canSend) {
        onSend();
      }
    }
  };

  const handleToggleModelMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !modelMenuOpen;
    setModelMenuOpen(next);
    if (next) {
      const now = Date.now();
      if (availableModels.length === 0 || now - lastModelDiscoverAtRef.current > 900) {
        lastModelDiscoverAtRef.current = now;
        invoke("gemini_discover_models").catch(() => {});
      }
    }
  };

  const handleSelectModel = (opt: GeminiModelOption) => {
    if (opt.locked) return;
    setSelectedModelBadge(opt.badge);
    setModelMenuOpen(false);
    invoke("gemini_switch_model", { modelTarget: opt.id }).catch(() => {});
  };

  const handleSelectThinking = (levelId: string) => {
    setSelectedThinkingLevel(levelId);
    invoke("gemini_set_thinking_level", { level: levelId }).catch(() => {});
  };

  const handleNewChat = () => {
    cancelActiveGenerationIfRunning();
    createNewSession();
    invoke("gemini_new_chat").catch(() => {});
  };

  const handleToggleTemporaryChat = () => {
    const next = !isTemporaryChat;
    cancelActiveGenerationIfRunning();
    setTemporaryChatLocal(next);
    createNewSession();
    invoke("gemini_set_temporary_chat", { enabled: next }).catch(() => {});
  };

  const handleGrabActiveWindowContext = async () => {
    if (winCtxLoading) return;
    setWinCtxLoading(true);
    try {
      const winCtx = await invoke<ActiveWindowCaptureResult>(
        "grab_active_window_context"
      );
      if (winCtx.visibleText && winCtx.visibleText.trim().length >= 12) {
        addContextSnippet(
          {
            text: winCtx.title || "当前窗口",
            surroundingContext: winCtx.visibleText.trim(),
            sourceTitle: winCtx.title,
            sourceProcess: winCtx.processName,
            sourceHwnd: winCtx.hwnd,
            kind: "window",
          },
          "append"
        );
      } else if (winCtx.screenshotDataUrl) {
        addAttachedImage(winCtx.screenshotDataUrl);
      } else if (winCtx.title) {
        addContextSnippet(
          {
            text: winCtx.title,
            surroundingContext: `窗口标题：${winCtx.title}`,
            sourceTitle: winCtx.title,
            sourceProcess: winCtx.processName,
            sourceHwnd: winCtx.hwnd,
            kind: "window",
          },
          "append"
        );
      }
      useCompanionStore.getState().bumpFocusTick();
    } catch (err) {
      console.warn("grab_active_window_context error:", err);
    } finally {
      setWinCtxLoading(false);
    }
  };

  const handleStop = () => {
    cancelActiveGenerationIfRunning();
  };

  const handleFilePickerChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      await ingestFilesIntoStore(e.target.files);
      e.target.value = "";
    }
  };

  const needsLoginBanner = !loggedIn && !hasGuestComposer;
  const showExpandEditorBtn =
    expandedComposer || inputText.length > 56 || inputText.includes("\n");
  const canSendNow =
    Boolean(inputText.trim()) ||
    attachedImages.length > 0 ||
    attachedFiles.length > 0 ||
    contextSnippets.length > 0 ||
    Boolean(quotedText);

  return (
    <div
      ref={barRef}
      className={`two-row-container ${activeDrawer !== "none" ? "has-drawer" : ""}`}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={handleFilePickerChange}
      />

      {needsLoginBanner && (
        <div
          className="context-banner"
          role="button"
          tabIndex={0}
          data-no-drag="true"
          onClick={() => invoke("gemini_set_login_window_visible", { visible: true })}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              invoke("gemini_set_login_window_visible", { visible: true });
            }
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
            <LogIn size={12} />
            点击登录 Google 账号以连接 Gemini
          </span>
          <strong>登录 →</strong>
        </div>
      )}

      {/* 长任务后台完成轻气泡横条（当面板展开但未打开对话抽屉时） */}
      {completionToast && activeDrawer !== "chat" && (
        <div
          className="inline-completion-banner"
          data-no-drag="true"
          onClick={() => {
            dismissCompletionToast();
            setActiveDrawer("chat");
          }}
        >
          <Sparkles size={11.5} style={{ flexShrink: 0, color: "var(--md-primary)" }} />
          <span className="inline-completion-text" title={completionToast.preview}>
            <strong>已完成：</strong>
            {completionToast.preview}
          </span>
          <button
            type="button"
            className="quote-banner-close"
            title="关闭提示"
            onClick={(e) => {
              e.stopPropagation();
              dismissCompletionToast();
            }}
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* 单段语境引用 / 多片段灵感暂存篮 */}
      {contextSnippets.length === 1 ? (
        (() => {
          const single = contextSnippets[0];
          const srcLabel = formatSnippetSourceLabel(single);
          const markedCtx = contextAwareSelection
            ? buildMarkedSurroundingContext(single)
            : "";
          const hasCtx =
            single.kind === "window" ||
            (contextAwareSelection && hasRichSurroundingContext(single));
          const tip =
            single.kind === "window"
              ? `【已关联窗口】${srcLabel || single.text}\n\n${(
                  single.surroundingContext || ""
                ).slice(0, 320)}`
              : markedCtx
              ? `${srcLabel ? `【来源】${srcLabel}\n` : ""}【已关联前后文语境】\n${markedCtx}`
              : single.text;
          return (
            <div className="quote-banner" data-no-drag="true" title={tip}>
              {single.kind === "window" ? (
                <AppWindow
                  size={11.5}
                  style={{ flexShrink: 0, color: "var(--md-primary)" }}
                />
              ) : (
                <Quote
                  size={11}
                  style={{ flexShrink: 0, color: "var(--md-primary)" }}
                />
              )}
              {hasCtx && (
                <span className="snippet-ctx-tag">
                  {single.kind === "window" ? "窗口语境" : "含语境"}
                </span>
              )}
              <span className="quote-banner-text">
                {single.text.replace(/\s+/g, " ")}
              </span>
              <button
                type="button"
                className="quote-banner-close"
                title="取消引用"
                onClick={() => clearContextSnippets()}
              >
                <X size={11} />
              </button>
            </div>
          );
        })()
      ) : contextSnippets.length >= 2 ? (
        <div className="snippet-basket" data-no-drag="true">
          <div className="snippet-basket-chips">
            {contextSnippets.map((snip, idx) => {
              const srcLabel = formatSnippetSourceLabel(snip);
              const marked = contextAwareSelection
                ? buildMarkedSurroundingContext(snip)
                : "";
              const hasCtx =
                snip.kind === "window" ||
                (contextAwareSelection && Boolean(marked));
              const tip =
                snip.kind === "window"
                  ? `【#${idx + 1} 窗口上下文】${srcLabel || snip.text}\n\n${(
                      snip.surroundingContext || ""
                    ).slice(0, 280)}`
                  : `${srcLabel ? `【#${idx + 1} 来源】${srcLabel}\n` : ""}${
                      marked
                        ? `【前后文语境】\n${marked}`
                        : `【选中内容】\n${snip.text}`
                    }`;
              return (
                <div key={snip.id} className="snippet-chip" title={tip}>
                  <span className="snippet-chip-idx">#{idx + 1}</span>
                  {hasCtx && <span className="snippet-chip-dot" />}
                  <span className="snippet-chip-text">
                    {formatSnippetShortBadge(snip)}
                  </span>
                  <button
                    type="button"
                    className="file-chip-remove"
                    title="移除此片段"
                    onClick={() => removeContextSnippet(snip.id)}
                  >
                    <X size={9.5} />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="snippet-clear-btn"
            title="清空暂存篮全部片段"
            onClick={() => clearContextSnippets()}
          >
            <Trash2 size={10.5} />
          </button>
        </div>
      ) : quotedText ? (
        <div className="quote-banner" data-no-drag="true">
          <Quote size={11} style={{ flexShrink: 0, color: "var(--md-primary)" }} />
          <span className="quote-banner-text" title={quotedText}>
            {quotedText.replace(/\s+/g, " ")}
          </span>
          <button
            type="button"
            className="quote-banner-close"
            title="取消引用"
            onClick={() => setQuotedText(null)}
          >
            <X size={11} />
          </button>
        </div>
      ) : null}

      {/* 附图与本地文件芯片栏 */}
      {(attachedImages.length > 0 || attachedFiles.length > 0) && (
        <div className="attachments-strip" data-no-drag="true">
          {attachedImages.map((img, idx) => (
            <div
              key={`img_${idx}`}
              className="attachment-thumb"
              title="点击放大查看截图"
              onClick={() => setLightbox({ src: img, title: `待发送截图 ${idx + 1}` })}
            >
              <img src={img} alt={`截图 ${idx + 1}`} />
              <button
                type="button"
                className="attachment-remove"
                title="移除截图"
                onClick={(e) => {
                  e.stopPropagation();
                  removeAttachedImage(idx);
                }}
              >
                <X size={9} />
              </button>
            </div>
          ))}

          {attachedFiles.map((file) => (
            <div key={file.id} className="file-chip" title={file.name}>
              <FileText size={12} style={{ flexShrink: 0, color: "var(--md-primary)" }} />
              <span className="file-chip-name">{file.name}</span>
              {file.size ? (
                <span className="file-chip-size">{formatBytes(file.size)}</span>
              ) : null}
              <button
                type="button"
                className="file-chip-remove"
                title="移除文件"
                onClick={() => removeAttachedFile(file.id)}
              >
                <X size={10} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 动态意图快捷芯片栏 (Alt+1~9) */}
      {intentChips.length > 0 && (
        <div className="intent-chips-bar" data-no-drag="true">
          {intentChips.map((chip, idx) => (
            <button
              key={chip.id}
              type="button"
              className="intent-chip"
              disabled={chip.loading}
              title={chip.title || `点击执行或按 Alt+${idx + 1}`}
              onClick={chip.onTrigger}
            >
              {chip.loading && <Loader2 size={10.5} className="spin-icon" />}
              <span>{chip.label}</span>
              {!chip.hideKbd && <kbd className="intent-chip-kbd">Alt+{idx + 1}</kbd>}
            </button>
          ))}
        </div>
      )}

      {/* 第 1 行：紧凑对话框 */}
      <div className={`row-1-dialog ${expandedComposer ? "expanded-editor" : ""}`}>
        <div
          className="drag-grip"
          data-force-drag="true"
          title="按住此处或面板空白处拖拽移动悬浮窗"
        >
          <GripVertical size={13} />
        </div>

        <textarea
          ref={textareaRef}
          rows={1}
          className={`dialog-textarea ${expandedComposer ? "expanded" : ""}`}
          placeholder={
            contextSnippets.length >= 2
              ? `已收集 ${contextSnippets.length} 段带语境片段，输入综合问题...`
              : quotedText
              ? "针对引用片段追问（已自动关联段落语境）..."
              : isTemporaryChat
              ? "临时无痕对话中（不保存历史与记忆）..."
              : isNotebookSession
              ? `在「${currentSessionTitle || "Notebook"}」中提问...`
              : attachedImages.length > 0 || attachedFiles.length > 0
              ? "补充要求或直接 Enter 发送..."
              : "输入问题、敲 / 调模板、或拖入文件..."
          }
          value={inputText}
          onChange={(e) => setInputText(e.target.value, "manual")}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
        />

        {showExpandEditorBtn && (
          <button
            type="button"
            className="collapse-star-mini"
            title={expandedComposer ? "收起多行编辑框" : "展开多行大编辑框"}
            onClick={() => setExpandedComposer(!expandedComposer)}
          >
            {expandedComposer ? <Minimize2 size={11.5} /> : <Maximize2 size={11.5} />}
          </button>
        )}

        {isGenerating ? (
          <button
            type="button"
            className="send-btn stop"
            title="停止生成"
            onClick={handleStop}
          >
            <Square size={10} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            className="send-btn"
            title="发送 (Enter)"
            disabled={!canSendNow}
            onClick={() => onSend()}
          >
            <SendHorizontal size={12} />
          </button>
        )}

        <button
          ref={collapseBtnRef}
          type="button"
          className="collapse-star-mini"
          title="收起为悬浮球 (Esc)"
          onClick={onCollapse}
        >
          <GeminiStarSvg size={15} />
        </button>
      </div>

      {/* 第 2 行：截图、传文件、模型与思考档位、新建/对话/历史/钉住/设置 */}
      <div className="row-2-toolbar">
        <div className="toolbar-group">
          <button
            type="button"
            className="pill-btn"
            title={`区域截图编辑后发送 (${captureHotkey})`}
            onClick={onStartScreenshot}
          >
            <Camera size={12.5} />
            <span>截图</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            title="上传本地文件 / PDF / 代码 / 图片（亦支持直接拖入窗口）"
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip size={13} />
          </button>

          <button
            type="button"
            className="icon-btn"
            disabled={winCtxLoading}
            title="一键关联当前活动窗口的标题与可见上下文（无文本树时自动截取窗口画面）"
            onClick={() => void handleGrabActiveWindowContext()}
          >
            {winCtxLoading ? (
              <Loader2 size={12.5} className="spin-icon" />
            ) : (
              <AppWindow size={13} />
            )}
          </button>

          {!isStandaloneNotebookHost && (
            <button
              type="button"
              className={`pill-btn model-pill-btn ${modelMenuOpen ? "active" : ""}`}
              title={
                activeGemTitle
                  ? `当前角色: ${activeGemTitle} · 点击切换模型与 Thinking`
                  : "切换网页端实时模型与 Thinking level"
              }
              onClick={handleToggleModelMenu}
            >
              <span className="model-pill-label">
                {activeGemTitle
                  ? `💎 ${activeGemTitle}`
                  : `✦ ${selectedModelBadge || "Gemini"}`}
              </span>
              <ChevronDown size={11} style={{ flexShrink: 0 }} />
            </button>
          )}
        </div>

        <div className="toolbar-group">
          {!isStandaloneNotebookHost && (
            <button
              type="button"
              className={`icon-btn temp-chat-btn ${isTemporaryChat ? "active" : ""}`}
              title={
                isTemporaryChat
                  ? "当前处于临时无痕对话（不留历史与记忆）· 点击退出"
                  : "开启临时无痕对话（不保存对话历史与个人记忆）"
              }
              onClick={handleToggleTemporaryChat}
            >
              <Ghost size={13.5} />
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            title="发起新对话 (Ctrl+N)"
            onClick={handleNewChat}
          >
            <Plus size={14} />
          </button>

          {hasChatPanelContent && (
            <button
              type="button"
              className={`icon-btn ${activeDrawer === "chat" ? "active" : ""}`}
              title="展开 / 收起当前对话面板"
              onClick={() =>
                setActiveDrawer(activeDrawer === "chat" ? "none" : "chat")
              }
            >
              <MessageSquareText size={13.5} />
            </button>
          )}

          <button
            type="button"
            className={`icon-btn ${activeDrawer === "history" ? "active" : ""}`}
            title="搜索历史对话、Gems 角色与 Notebook"
            onClick={() =>
              setActiveDrawer(activeDrawer === "history" ? "none" : "history")
            }
          >
            <BookOpen size={13.5} />
          </button>

          <button
            type="button"
            className={`icon-btn ${isPinned ? "active" : ""}`}
            title={isPinned ? "已钉住常驻" : "钉住防止失焦收起"}
            onClick={() => setPinned(!isPinned)}
          >
            <Pin size={13} />
          </button>

          <button
            type="button"
            className={`icon-btn ${activeDrawer === "settings" ? "active" : ""}`}
            style={{ position: "relative" }}
            title={
              hasHotkeyConflict
                ? "检测到全局快捷键冲突 · 点击打开设置调整"
                : "设置参数与指令模板"
            }
            onClick={() =>
              setActiveDrawer(activeDrawer === "settings" ? "none" : "settings")
            }
          >
            <Settings size={13.5} />
            {hasHotkeyConflict && (
              <span
                aria-hidden="true"
                style={{
                  position: "absolute",
                  top: 2,
                  right: 2,
                  width: 6.5,
                  height: 6.5,
                  borderRadius: "999px",
                  background: "var(--md-danger)",
                  boxShadow: "0 0 0 1.5px var(--md-bg-surface)",
                  pointerEvents: "none",
                }}
              />
            )}
          </button>
        </div>
      </div>

      {/* `/` 斜杠快捷指令浮层菜单 */}
      {slashMenuOpen && filteredTemplates.length > 0 && (
        <div
          className={`floating-popover-panel slash-menu-panel ${
            popMenuUpward ? "pop-up" : "pop-down"
          }`}
          data-no-drag="true"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="popover-section-header">
            <Sparkles size={11} />
            <span>快捷指令模板（↑↓ 选择 · Enter 套用）</span>
          </div>
          {filteredTemplates.map((tpl, idx) => (
            <button
              key={tpl.id}
              type="button"
              className={`slash-option-row ${idx === slashIndex ? "selected" : ""}`}
              onMouseEnter={() => setSlashIndex(idx)}
              onClick={() => applySlashTemplate(tpl)}
            >
              <div className="slash-opt-left">
                <span className="slash-trigger">/{tpl.trigger}</span>
                <span className="slash-label">{tpl.label}</span>
              </div>
              <span className="slash-preview">{tpl.prompt.replace(/\s+/g, " ")}</span>
            </button>
          ))}
        </div>
      )}

      {/* 绝对定位浮层：模型列表 + Thinking Level 切换面板 */}
      {modelMenuOpen && !isStandaloneNotebookHost && (
        <div
          className={`floating-popover-panel model-menu-panel ${
            popMenuUpward ? "pop-up" : "pop-down"
          }`}
          data-no-drag="true"
          onClick={(e) => e.stopPropagation()}
        >
          {availableModels.length === 0 ? (
            <div style={{ fontSize: 11.5, color: "var(--md-text-muted)", padding: "6px 8px" }}>
              正在从 Gemini 网页端实时读取可用模型...
            </div>
          ) : (
            availableModels.map((opt) => {
              const isSelected =
                opt.selected ||
                isSameModel(opt.badge, selectedModelBadge) ||
                isSameModel(opt.id, selectedModelBadge);
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`model-option-row ${isSelected ? "selected" : ""} ${
                    opt.locked ? "locked" : ""
                  }`}
                  onClick={() => handleSelectModel(opt)}
                >
                  <div className="model-opt-title">{opt.badge || opt.title}</div>
                  <div>
                    {opt.locked ? (
                      <Lock size={12.5} color="var(--md-text-muted)" />
                    ) : isSelected ? (
                      <Check size={13.5} color="var(--md-primary)" />
                    ) : null}
                  </div>
                </button>
              );
            })
          )}

          {thinkingLevels.length > 0 && (
            <div className="thinking-bar">
              <span
                style={{ fontSize: 11, fontWeight: 600, color: "var(--md-text-secondary)" }}
              >
                Thinking
              </span>
              <div className="thinking-seg-group">
                {thinkingLevels.map((lvl) => (
                  <button
                    key={lvl.id}
                    type="button"
                    className={`thinking-seg-btn ${
                      selectedThinkingLevel.toLowerCase() === lvl.title.toLowerCase()
                        ? "active"
                        : ""
                    }`}
                    onClick={() => handleSelectThinking(lvl.title)}
                  >
                    {lvl.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
