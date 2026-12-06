import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Copy, Download, UploadCloud, X, ZoomIn, ZoomOut } from "lucide-react";
import {
  inferMimeType,
  ingestFilesIntoStore,
  useCompanionStore,
} from "../store/useCompanionStore";
import { useWindowDrag } from "../utils/useWindowDrag";
import { isNativeFileDialogOpen, saveImageWithDialog } from "../utils/markdownExport";
import { FloatingStar } from "../components/FloatingStar";
import { TwoRowBar } from "../components/TwoRowBar";
import { ChatDrawer } from "../components/ChatDrawer";
import { HistoryDrawer } from "../components/HistoryDrawer";
import { SettingsDrawer } from "../components/SettingsDrawer";
import { ContextMenu } from "../components/ContextMenu";
import {
  AttachedFileItem,
  ExpandDirection,
  ExpandHorizontal,
  GeminiAuthState,
  GeminiModelsStatePayload,
  GeminiSidebarPayload,
  GeminiStreamEvent,
  GeminiThreadLoadedPayload,
  GeminiTtsStatePayload,
  HotkeyBindReport,
  SelectionActionPayload,
} from "../types";

interface LayoutResult {
  expandDirection: ExpandDirection;
  expandHorizontal: ExpandHorizontal;
  dockedSide: string | null;
  starOffsetX?: number;
  starOffsetY?: number;
  effectiveLogicalHeight?: number | null;
}

interface ClipboardStatus {
  hasImage: boolean;
  hash: string;
}

interface StarExpandPrep {
  expandDirection: ExpandDirection;
  expandHorizontal: ExpandHorizontal;
  hasImage: boolean;
  hash: string;
}

export interface SendPromptOptions {
  overrideText?: string;
  overrideImages?: string[];
  overrideFiles?: AttachedFileItem[];
  overrideQuote?: string | null;
  displayText?: string;
}

const SELECTION_ACTION_PROMPTS: Record<string, { label: string; prefix: string }> = {
  translate: {
    label: "🌐 翻译选中文本",
    prefix:
      "请将以下内容精准自然地翻译（若为中文则译为地道英文，若为外文则译为流畅中文，保留专业术语与原有格式）：\n\n",
  },
  explain: {
    label: "💡 解释选中内容",
    prefix: "请通俗清晰地解释以下内容的核心含义、背景知识与关键细节：\n\n",
  },
  polish: {
    label: "✨ 润色选中文本",
    prefix: "请润色并优化以下文本的表达，使其更清晰、地道、专业，并简要说明修改点：\n\n",
  },
  summarize: {
    label: "📝 总结选中内容",
    prefix: "请提炼以下内容的核心结论，给出结构化简明要点总结：\n\n",
  },
};

let initialStartupBootstrapped = false;

function hasConflictedHotkeySlot(report: HotkeyBindReport | null | undefined): boolean {
  if (!report) return false;
  return [report.toggle, report.capture, report.selection].some(
    (slot) => Boolean(slot?.shortcut?.trim()) && slot.status === "conflict"
  );
}

export const CompanionApp: React.FC = () => {
  const {
    isExpanded,
    setExpanded,
    expandDirection,
    expandHorizontal,
    activeDrawer,
    modelMenuOpen,
    slashMenuOpen,
    contextMenuOpen,
    contextMenuPos,
    setContextMenuOpen,
    expandedComposer,
    quotedText,
    attachedImages,
    attachedFiles,
    clipboardHintHash,
    inputText,
    lightbox,
    setLightbox,
    settings,
    updateSettings,
    hydrateSessionsFromIdb,
    setClipboardHintHash,
    setAuthState,
    setModelsState,
    setSidebarWorkspace,
    loadWebThreadIntoSession,
    setLoginWindowVisible,
    updateAssistantStream,
    finishAssistantStream,
    setHotkeyReport,
    setSpeakingState,
  } = useCompanionStore();

  const shellRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const collapseBtnRef = useRef<HTMLButtonElement>(null);
  const lastBarHeightRef = useRef<number>(82);
  const lastLogoOffsetsRef = useRef<[number, number]>([30.5, 29.0]);
  const ackedRequestIdsRef = useRef<Set<string>>(new Set());
  const ackWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ackHardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const htmlDropHandledAtRef = useRef<number>(0);
  const suppressBlurCollapseUntilRef = useRef<number>(0);

  const [liveResizeSize, setLiveResizeSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [effectiveHeight, setEffectiveHeight] = useState<number | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [lightboxCopied, setLightboxCopied] = useState(false);
  const [lightboxSaved, setLightboxSaved] = useState(false);

  const panelDragHandlers = useWindowDrag({ isExpanded: true });

  const clearAckWatchdogs = useCallback(() => {
    if (ackWatchdogTimerRef.current) {
      clearTimeout(ackWatchdogTimerRef.current);
      ackWatchdogTimerRef.current = null;
    }
    if (ackHardTimerRef.current) {
      clearTimeout(ackHardTimerRef.current);
      ackHardTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setLightboxZoom(1);
    setLightboxCopied(false);
    setLightboxSaved(false);
  }, [lightbox?.src]);

  useEffect(() => {
    const applyTheme = () => {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      const resolved =
        settings.theme === "system" ? (mq.matches ? "dark" : "light") : settings.theme;
      document.documentElement.setAttribute("data-theme", resolved);
    };
    applyTheme();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", applyTheme);
    return () => mq.removeEventListener("change", applyTheme);
  }, [settings.theme]);

  useEffect(() => {
    if (initialStartupBootstrapped) return;
    initialStartupBootstrapped = true;

    void hydrateSessionsFromIdb();

    const bindLatestHotkeys = async (): Promise<HotkeyBindReport | null> => {
      const latestSettings = useCompanionStore.getState().settings;
      try {
        const report = await invoke<HotkeyBindReport>("update_global_hotkeys", {
          toggleHotkey: latestSettings.toggleHotkey,
          captureHotkey: latestSettings.captureHotkey,
          selectionHotkey: latestSettings.selectionHotkey,
        });
        setHotkeyReport(report);
        return report;
      } catch {
        return null;
      }
    };

    void bindLatestHotkeys().then((initialReport) => {
      if (!initialReport || hasConflictedHotkeySlot(initialReport)) {
        setTimeout(() => {
          const cur = useCompanionStore.getState().hotkeyReport;
          if (!cur || hasConflictedHotkeySlot(cur)) {
            void bindLatestHotkeys();
          }
        }, 500);

        setTimeout(() => {
          const cur = useCompanionStore.getState().hotkeyReport;
          if (!cur || hasConflictedHotkeySlot(cur)) {
            void bindLatestHotkeys();
          }
        }, 1400);
      }
    });

    invoke("set_selection_popover_enabled", {
      enabled: settings.selectionPopoverEnabled,
    }).catch(() => {});

    invoke("gemini_probe_status").catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getResolvedDrawerDimensions = useCallback(() => {
    const st = useCompanionStore.getState();
    if (liveResizeSize) {
      return liveResizeSize;
    }
    if (st.settings.customPanelSize) {
      return st.settings.customPanelSize;
    }
    if (st.settings.wideMode) {
      return { width: 580, height: 680 };
    }
    return { width: 392, height: 428 };
  }, [liveResizeSize]);

  const getMeasuredBarHeight = useCallback(() => {
    const rawH = barRef.current?.offsetHeight || 0;
    if (rawH > 0) {
      // 12px shell padding (6px top + 6px bottom) + 2px card border
      lastBarHeightRef.current = Math.ceil(rawH + 14);
    }
    return lastBarHeightRef.current;
  }, []);

  const syncWindowBoundsNow = useCallback(() => {
    const st = useCompanionStore.getState();
    const starBox = st.settings.starSize + 18;

    if (!st.isExpanded && !st.contextMenuOpen) {
      setEffectiveHeight((prev) => (prev === null ? prev : null));
      invoke<LayoutResult>("sync_companion_layout", {
        expanded: false,
        logicalWidth: starBox,
        logicalHeight: starBox,
        starBoxLogical: starBox,
        edgeAutoHide: st.settings.edgeAutoHide,
        cursorTargetLogical: null,
        barHeightLogical: null,
        preferredDrawerHeightLogical: null,
        isCollapsedMenu: false,
        logoOffsetsLogical: lastLogoOffsetsRef.current,
      })
        .then((res) =>
          st.setLayoutInfo(
            res.expandDirection,
            res.expandHorizontal,
            res.dockedSide,
            null,
            null
          )
        )
        .catch(() => {});
      return;
    }

    if (!st.isExpanded && st.contextMenuOpen) {
      setEffectiveHeight((prev) => (prev === null ? prev : null));
      invoke<LayoutResult>("sync_companion_layout", {
        expanded: true,
        logicalWidth: 488,
        logicalHeight: 432,
        starBoxLogical: starBox,
        edgeAutoHide: st.settings.edgeAutoHide,
        cursorTargetLogical: null,
        barHeightLogical: null,
        preferredDrawerHeightLogical: null,
        isCollapsedMenu: true,
        logoOffsetsLogical: lastLogoOffsetsRef.current,
      })
        .then((res) =>
          st.setLayoutInfo(
            res.expandDirection,
            res.expandHorizontal,
            res.dockedSide,
            res.starOffsetX,
            res.starOffsetY
          )
        )
        .catch(() => {});
      return;
    }

    const hasDrawer = st.activeDrawer !== "none";
    const drawerDims = getResolvedDrawerDimensions();
    const barHeightLogical = getMeasuredBarHeight();
    let targetWidth = hasDrawer
      ? drawerDims.width
      : st.settings.customPanelSize?.width || (st.settings.wideMode ? 480 : 356);
    let targetHeight = barHeightLogical;

    if (hasDrawer) {
      targetHeight = drawerDims.height;
    } else if (barRef.current) {
      targetHeight = barHeightLogical;
    } else if (cardRef.current) {
      targetHeight = Math.ceil(cardRef.current.offsetHeight + 12);
    }

    // Reserve floating space when popovers or lightbox open without an active drawer
    if (st.modelMenuOpen) {
      targetHeight = Math.max(targetHeight, 300);
    }
    if (st.slashMenuOpen) {
      targetHeight = Math.max(targetHeight, 268);
    }
    if (st.contextMenuOpen) {
      targetWidth = Math.max(targetWidth, 456);
      targetHeight = Math.max(targetHeight, 432);
    }
    if (st.lightbox) {
      targetWidth = Math.max(targetWidth, 460);
      targetHeight = Math.max(targetHeight, 440);
    }

    if (barRef.current && collapseBtnRef.current) {
      const barRect = barRef.current.getBoundingClientRect();
      const btnRect = collapseBtnRef.current.getBoundingClientRect();
      if (barRect.width > 120 && btnRect.width > 0 && btnRect.height > 0) {
        const rightOff = barRect.right - (btnRect.left + btnRect.width / 2) + 7;
        const topOff = btnRect.top + btnRect.height / 2 - barRect.top + 7;
        lastLogoOffsetsRef.current = [rightOff, topOff];
      }
    }

    invoke<LayoutResult>("sync_companion_layout", {
      expanded: true,
      logicalWidth: targetWidth,
      logicalHeight: targetHeight,
      starBoxLogical: starBox,
      edgeAutoHide: st.settings.edgeAutoHide,
      cursorTargetLogical: null,
      barHeightLogical,
      preferredDrawerHeightLogical: drawerDims.height,
      isCollapsedMenu: false,
      logoOffsetsLogical: lastLogoOffsetsRef.current,
    })
      .then((res) => {
        st.setLayoutInfo(
          res.expandDirection,
          res.expandHorizontal,
          res.dockedSide,
          res.starOffsetX,
          res.starOffsetY
        );
        const effH =
          typeof res.effectiveLogicalHeight === "number" &&
          res.effectiveLogicalHeight > 0 &&
          Math.abs(res.effectiveLogicalHeight - targetHeight) > 1
            ? Math.round(res.effectiveLogicalHeight)
            : null;
        setEffectiveHeight((prev) => (prev === effH ? prev : effH));
      })
      .catch(() => {});
  }, [getMeasuredBarHeight, getResolvedDrawerDimensions]);

  useLayoutEffect(() => {
    syncWindowBoundsNow();
    if (!isExpanded) return;

    const ro = new ResizeObserver(() => {
      syncWindowBoundsNow();
    });
    if (cardRef.current) ro.observe(cardRef.current);
    if (barRef.current) ro.observe(barRef.current);
    return () => ro.disconnect();
  }, [
    isExpanded,
    expandDirection,
    activeDrawer,
    modelMenuOpen,
    slashMenuOpen,
    contextMenuOpen,
    expandedComposer,
    quotedText,
    lightbox,
    attachedImages.length,
    attachedFiles.length,
    clipboardHintHash,
    inputText,
    settings.starSize,
    settings.edgeAutoHide,
    settings.wideMode,
    settings.customPanelSize,
    liveResizeSize,
    syncWindowBoundsNow,
  ]);

  const checkClipboardOnExpand = useCallback(async () => {
    try {
      const status = await invoke<ClipboardStatus>("check_clipboard_image");
      const currentDismissed = useCompanionStore.getState().dismissedClipboardHash;
      if (status.hasImage && status.hash && status.hash !== currentDismissed) {
        setClipboardHintHash(status.hash);
      } else {
        setClipboardHintHash(null);
      }
    } catch {
      // ignore
    }
  }, [setClipboardHintHash]);

  const handleExpand = useCallback(async () => {
    const st = useCompanionStore.getState();
    const starBox = st.settings.starSize + 18;
    const drawerDims = getResolvedDrawerDimensions();
    try {
      const prep = await invoke<StarExpandPrep>("prepare_star_expand", {
        starBoxLogical: starBox,
        barHeightLogical: getMeasuredBarHeight(),
        preferredDrawerHeightLogical: drawerDims.height,
      });
      st.setLayoutInfo(prep.expandDirection, prep.expandHorizontal, st.dockedSide);
      if (prep.hasImage && prep.hash && prep.hash !== st.dismissedClipboardHash) {
        st.setClipboardHintHash(prep.hash);
      } else {
        st.setClipboardHintHash(null);
      }
    } catch {
      checkClipboardOnExpand();
    }
    setExpanded(true);
    invoke("gemini_probe_status").catch(() => {});
  }, [
    setExpanded,
    checkClipboardOnExpand,
    getMeasuredBarHeight,
    getResolvedDrawerDimensions,
  ]);

  const handleCollapse = useCallback(() => {
    setExpanded(false);
  }, [setExpanded]);

  useEffect(() => {
    const win = getCurrentWindow();
    const unlistenPromise = win.onFocusChanged(({ payload: focused }) => {
      const st = useCompanionStore.getState();
      if (!focused) {
        if (isNativeFileDialogOpen()) {
          return;
        }
        if (st.contextMenuOpen) {
          st.setContextMenuOpen(false);
        }
        if (
          st.isExpanded &&
          !st.isPinned &&
          st.settings.collapseOnBlur &&
          !st.isGenerating &&
          Date.now() >= suppressBlurCollapseUntilRef.current
        ) {
          st.setExpanded(false);
        }
      }
    });
    return () => {
      unlistenPromise.then((u) => u());
    };
  }, []);

  // Global keyboard shortcuts & layered Escape handling
  useEffect(() => {
    if (!isExpanded) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "m") {
        e.preventDefault();
        const st = useCompanionStore.getState();
        const nextWide = !st.settings.wideMode;
        st.updateSettings({ wideMode: nextWide, customPanelSize: null });
        if (st.activeDrawer === "none") {
          st.setActiveDrawer("chat");
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        const st = useCompanionStore.getState();
        st.createNewSession();
        invoke("gemini_new_chat").catch(() => {});
        return;
      }

      if (e.key === "Escape") {
        const st = useCompanionStore.getState();
        if (st.lightbox) {
          e.preventDefault();
          st.setLightbox(null);
          return;
        }
        if (st.contextMenuOpen) {
          e.preventDefault();
          st.setContextMenuOpen(false);
          return;
        }
        if (st.slashMenuOpen) {
          e.preventDefault();
          st.setSlashMenuOpen(false);
          return;
        }
        if (st.modelMenuOpen) {
          e.preventDefault();
          st.setModelMenuOpen(false);
          return;
        }
        if (st.expandedComposer) {
          e.preventDefault();
          st.setExpandedComposer(false);
          return;
        }
        if (st.quotedText) {
          e.preventDefault();
          st.setQuotedText(null);
          return;
        }
        if (st.activeDrawer !== "none") {
          e.preventDefault();
          st.setActiveDrawer("none");
          return;
        }
        if (!st.isPinned) {
          e.preventDefault();
          st.setExpanded(false);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isExpanded]);

  const handleSendToGemini = useCallback(
    async (
      overrideTextOrOpts?: string | SendPromptOptions,
      overrideImagesArg?: string[]
    ) => {
      const opts: SendPromptOptions =
        typeof overrideTextOrOpts === "string"
          ? { overrideText: overrideTextOrOpts, overrideImages: overrideImagesArg }
          : overrideTextOrOpts || {};

      const st = useCompanionStore.getState();
      const rawText = (opts.overrideText ?? st.inputText).trim();
      const imgs = opts.overrideImages ?? st.attachedImages;
      const files = opts.overrideFiles ?? st.attachedFiles;
      const quote = opts.overrideQuote !== undefined ? opts.overrideQuote : st.quotedText;

      if (!rawText && imgs.length === 0 && files.length === 0 && !quote) return;

      const currentSess = st.sessions.find((x) => x.id === st.currentSessionId);
      const sessionWebUrl = currentSess?.webUrl || undefined;

      const parts: string[] = [];
      if (st.settings.globalSystemPrompt.trim()) {
        parts.push(st.settings.globalSystemPrompt.trim());
      }
      if (quote && quote.trim()) {
        const quotedLines = quote
          .trim()
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n");
        parts.push(`以下是引用的上下文片段：\n${quotedLines}`);
      }
      if (rawText) {
        parts.push(rawText);
      } else if (imgs.length > 0) {
        parts.push("请解析图片中的内容并给出解答。");
      } else if (files.length > 0) {
        parts.push("请阅读并分析所附文件的内容，提炼核心要点。");
      }

      const composedPrompt = parts.join("\n\n");
      const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

      st.startUserTurn(
        {
          id: `usr_${requestId}`,
          role: "user",
          content: opts.displayText ?? rawText,
          quotedText: quote || undefined,
          images: imgs.length > 0 ? [...imgs] : undefined,
          files: files.length > 0 ? [...files] : undefined,
          createdAt: Date.now(),
        },
        requestId
      );

      invoke("set_gemini_generating_state", { generating: true }).catch(() => {});

      // 3.5s `started` ACK watchdog to detect expired login or stalled web bridge
      clearAckWatchdogs();
      ackWatchdogTimerRef.current = setTimeout(() => {
        if (ackedRequestIdsRef.current.has(requestId)) return;
        const cur = useCompanionStore.getState();
        if (cur.activeRequestId !== requestId || !cur.isGenerating) return;
        invoke("gemini_probe_status").catch(() => {});
        setTimeout(() => {
          if (ackedRequestIdsRef.current.has(requestId)) return;
          const after = useCompanionStore.getState();
          if (after.activeRequestId !== requestId || !after.isGenerating) return;
          if (!after.authState.loggedIn && !after.authState.hasGuestComposer) {
            clearAckWatchdogs();
            after.finishAssistantStream(requestId, {
              errorMsg: "尚未登录或会话已过期，已自动弹出登录窗，登录后点击「重试」即可。",
            });
            invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
            invoke("gemini_set_login_window_visible", { visible: true }).catch(() => {});
          }
        }, 800);
      }, 3500);

      const hardTimeoutMs = sessionWebUrl ? 12000 : 8500;
      ackHardTimerRef.current = setTimeout(() => {
        if (ackedRequestIdsRef.current.has(requestId)) return;
        const cur = useCompanionStore.getState();
        if (cur.activeRequestId !== requestId || !cur.isGenerating) return;
        clearAckWatchdogs();
        cur.finishAssistantStream(requestId, {
          errorMsg:
            "未收到网页端桥接启动回执（可能页面正在跳转或需重新连接），请点击下方「重试」或在设置中「重载连接」。",
        });
        invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
      }, hardTimeoutMs);

      try {
        await invoke("gemini_send_prompt", {
          payloadJson: JSON.stringify({
            requestId,
            text: composedPrompt,
            images: imgs,
            files: files.map((f) => ({
              name: f.name,
              mimeType: f.mimeType,
              dataUrl: f.dataUrl,
            })),
            model: st.selectedModelBadge,
            sessionWebUrl,
          }),
        });
      } catch (err) {
        clearAckWatchdogs();
        st.finishAssistantStream(requestId, { errorMsg: String(err) });
        invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
      }
    },
    [clearAckWatchdogs]
  );

  const handleRegenerate = useCallback(
    async (assistantMsgId?: string) => {
      const st = useCompanionStore.getState();
      if (st.isGenerating) return;
      const payload = st.prepareRegenerateTurn(assistantMsgId);
      if (!payload) return;
      await handleSendToGemini({
        overrideText: payload.text,
        overrideImages: payload.images,
        overrideFiles: payload.files,
        overrideQuote: payload.quotedText,
      });
    },
    [handleSendToGemini]
  );

  const handleQuickPasteAsk = useCallback(async () => {
    const st = useCompanionStore.getState();
    st.setExpanded(true);
    try {
      const imgStatus = await invoke<ClipboardStatus>("check_clipboard_image");
      if (imgStatus.hasImage) {
        const dataUrl = await invoke<string>("get_clipboard_image_data_url");
        if (dataUrl) {
          st.dismissClipboardHint(imgStatus.hash);
          await handleSendToGemini("", [dataUrl]);
          return;
        }
      }
      const txt = await invoke<string | null>("get_clipboard_text");
      if (txt && txt.trim()) {
        await handleSendToGemini(txt.trim(), []);
      }
    } catch {
      // ignore
    }
  }, [handleSendToGemini]);

  const handleStartScreenshot = useCallback(() => {
    invoke("start_screenshot", { quickSend: false }).catch((err) => {
      console.error("start_screenshot error:", err);
    });
  }, []);

  const handleExpandedContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("textarea, input")) {
      return;
    }
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0 && target.closest(".chat-scroll-area")) {
      return;
    }
    e.preventDefault();
    if (contextMenuOpen) {
      setContextMenuOpen(false);
      return;
    }

    const shellRect = shellRef.current?.getBoundingClientRect();
    const stageW = Math.max(shellRect?.width || 392, 456);
    const stageH = Math.max(shellRect?.height || 428, 432);
    const rawX = e.clientX - (shellRect?.left || 0);
    const rawY = e.clientY - (shellRect?.top || 0);

    // Primary card is 194px, submenu + gap is 206px (total 400px)
    const MENU_W = 194;
    const SUB_SPAN = 206;
    const MENU_H = 368;

    let subSide: "left" | "right";
    let x: number;
    if (rawX + MENU_W + SUB_SPAN + 8 <= stageW) {
      subSide = "right";
      x = Math.max(8, rawX);
    } else if (rawX - SUB_SPAN >= 8 && rawX + MENU_W + 8 <= stageW) {
      subSide = "left";
      x = rawX;
    } else if (rawX < stageW / 2) {
      subSide = "right";
      x = Math.max(8, Math.min(rawX, stageW - MENU_W - SUB_SPAN - 8));
    } else {
      subSide = "left";
      x = Math.max(SUB_SPAN + 8, Math.min(rawX, stageW - MENU_W - 8));
    }

    const y = Math.max(8, Math.min(rawY, Math.max(8, stageH - MENU_H - 8)));
    setContextMenuOpen(true, { x: Math.round(x), y: Math.round(y), subSide });
  };

  // Free Edge & Corner Resize Dragging
  const startResizeDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    horizEdge: "left" | "right" | null,
    vertEdge: "top" | "bottom" | null
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const startScreenX = e.screenX;
    const startScreenY = e.screenY;
    const initial = getResolvedDrawerDimensions();
    const pointerId = e.pointerId;
    const targetEl = e.currentTarget;

    try {
      targetEl.setPointerCapture(pointerId);
    } catch {
      // ignore
    }

    let latest = { ...initial };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      let nextW = initial.width;
      let nextH = initial.height;

      if (horizEdge === "left") {
        nextW = initial.width + (startScreenX - ev.screenX);
      } else if (horizEdge === "right") {
        nextW = initial.width + (ev.screenX - startScreenX);
      }

      if (vertEdge === "top") {
        nextH = initial.height + (startScreenY - ev.screenY);
      } else if (vertEdge === "bottom") {
        nextH = initial.height + (ev.screenY - startScreenY);
      }

      latest = {
        width: Math.round(Math.max(348, Math.min(900, nextW))),
        height: Math.round(Math.max(330, Math.min(860, nextH))),
      };
      setLiveResizeSize(latest);
    };

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      try {
        targetEl.releasePointerCapture(pointerId);
      } catch {
        // ignore
      }
      setLiveResizeSize(null);
      updateSettings({ customPanelSize: latest });
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };

  // Tauri WebView native drag-drop fallback (auto-expand collapsed star & ingest paths if asset available)
  useEffect(() => {
    let unlistenDrop: (() => void) | null = null;
    let expandHoverTimer: ReturnType<typeof setTimeout> | null = null;

    try {
      getCurrentWebview()
        .onDragDropEvent(async (event) => {
          const payload = event.payload;
          if (payload.type === "enter" || payload.type === "over") {
            const st = useCompanionStore.getState();
            if (!st.isExpanded) {
              if (!expandHoverTimer) {
                expandHoverTimer = setTimeout(() => {
                  expandHoverTimer = null;
                  void handleExpand();
                }, 260);
              }
            } else {
              setIsFileDragOver(true);
            }
          } else if (payload.type === "leave") {
            if (expandHoverTimer) {
              clearTimeout(expandHoverTimer);
              expandHoverTimer = null;
            }
            setIsFileDragOver(false);
          } else if (payload.type === "drop") {
            if (expandHoverTimer) {
              clearTimeout(expandHoverTimer);
              expandHoverTimer = null;
            }
            setIsFileDragOver(false);
            const st = useCompanionStore.getState();
            if (!st.isExpanded) {
              await handleExpand();
            }
            // Skip if HTML5 onDrop already ingested these files
            if (Date.now() - htmlDropHandledAtRef.current < 500) {
              return;
            }
            const paths = (payload as { paths?: string[] }).paths || [];
            for (const rawPath of paths) {
              try {
                const name = rawPath.split(/[\\/]/).pop() || "file";
                const mimeType = inferMimeType(name);
                const resp = await fetch(convertFileSrc(rawPath));
                if (!resp.ok) continue;
                const blob = await resp.blob();
                if (blob.size > 25 * 1024 * 1024) continue;
                const dataUrl = await new Promise<string | null>((resolve) => {
                  const reader = new FileReader();
                  reader.onload = () =>
                    resolve(typeof reader.result === "string" ? reader.result : null);
                  reader.onerror = () => resolve(null);
                  reader.readAsDataURL(blob);
                });
                if (!dataUrl) continue;
                if (mimeType.startsWith("image/")) {
                  useCompanionStore.getState().addAttachedImage(dataUrl);
                } else {
                  useCompanionStore.getState().addAttachedFile({
                    id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    name,
                    mimeType,
                    dataUrl,
                    size: blob.size,
                  });
                }
                useCompanionStore.getState().bumpFocusTick();
              } catch {
                // ignore if asset protocol disabled; HTML5 drop & file button cover it
              }
            }
          }
        })
        .then((fn) => {
          unlistenDrop = fn;
        })
        .catch(() => {});
    } catch {
      // ignore
    }

    return () => {
      if (expandHoverTimer) clearTimeout(expandHoverTimer);
      if (unlistenDrop) unlistenDrop();
    };
  }, [handleExpand]);

  useEffect(() => {
    const unlisteners: Array<Promise<() => void>> = [];

    unlisteners.push(
      listen("hotkey-toggle-companion", () => {
        const st = useCompanionStore.getState();
        if (st.isExpanded) {
          st.setExpanded(false);
        } else {
          st.setExpanded(true);
          st.bumpFocusTick();
          checkClipboardOnExpand();
        }
      })
    );

    unlisteners.push(
      listen<{ imageDataUrl: string; action: string; promptText?: string | null }>(
        "screenshot-captured",
        ({ payload }) => {
          const st = useCompanionStore.getState();
          st.setExpanded(true);
          if (payload.action === "send") {
            const combined = payload.imageDataUrl
              ? [...st.attachedImages, payload.imageDataUrl]
              : [...st.attachedImages];
            void handleSendToGemini(payload.promptText || st.inputText, combined);
          } else if (payload.action === "ocr") {
            if (payload.imageDataUrl) {
              st.addAttachedImage(payload.imageDataUrl);
            }
            if (payload.promptText && payload.promptText.trim()) {
              st.setInputText(payload.promptText.trim(), "selection");
            }
            st.bumpFocusTick();
          } else {
            if (payload.imageDataUrl) {
              st.addAttachedImage(payload.imageDataUrl);
            }
            if (payload.promptText && payload.promptText.trim()) {
              st.setInputText(payload.promptText.trim(), "selection");
            }
            st.bumpFocusTick();
          }
        }
      )
    );

    unlisteners.push(
      listen<string>("selection-grabbed", ({ payload }) => {
        const st = useCompanionStore.getState();
        suppressBlurCollapseUntilRef.current = Date.now() + 2500;
        st.setExpanded(true);
        if (payload && payload.trim()) {
          st.setInputText(payload.trim(), "selection");
        }
        st.bumpFocusTick();
      })
    );

    unlisteners.push(
      listen<SelectionActionPayload>("selection-action-triggered", ({ payload }) => {
        const st = useCompanionStore.getState();
        const rawSelected = (payload?.text || "").trim();
        if (!rawSelected) return;
        suppressBlurCollapseUntilRef.current = Date.now() + 2500;
        st.setExpanded(true);

        if (payload.action === "ask") {
          st.setQuotedText(rawSelected);
          st.bumpFocusTick();
          return;
        }

        const preset = SELECTION_ACTION_PROMPTS[payload.action];
        if (preset) {
          st.setActiveDrawer("chat");
          void handleSendToGemini({
            overrideText: `${preset.prefix}${rawSelected}`,
            overrideImages: [],
            overrideFiles: [],
            overrideQuote: null,
            displayText: `${preset.label}：\n${rawSelected}`,
          });
        } else {
          st.setInputText(rawSelected, "selection");
          st.bumpFocusTick();
        }
      })
    );

    unlisteners.push(
      listen<GeminiAuthState>("gemini-auth-state", ({ payload }) => {
        setAuthState(payload);
        if (payload.loggedIn && useCompanionStore.getState().loginWindowVisible) {
          invoke("gemini_set_login_window_visible", { visible: false }).catch(() => {});
        }
      })
    );

    unlisteners.push(
      listen<GeminiModelsStatePayload>("gemini-models-state", ({ payload }) => {
        if (payload && Array.isArray(payload.models)) {
          setModelsState(
            payload.models,
            payload.activeBadge,
            payload.thinkingLevels,
            payload.activeThinkingLevel
          );
        }
      })
    );

    unlisteners.push(
      listen<GeminiSidebarPayload>("gemini-sidebar-data", ({ payload }) => {
        setSidebarWorkspace(
          payload.chats || [],
          payload.notebooks || [],
          Boolean(payload.onNotebookHost),
          payload.gems
        );
      })
    );

    unlisteners.push(
      listen<GeminiThreadLoadedPayload>("gemini-thread-loaded", ({ payload }) => {
        loadWebThreadIntoSession(
          payload.kind,
          payload.title,
          payload.url,
          payload.messages || [],
          payload.pastChats,
          payload.notebookTitle
        );
      })
    );

    unlisteners.push(
      listen<boolean>("gemini-login-window-visibility", ({ payload }) => {
        setLoginWindowVisible(Boolean(payload));
      })
    );

    unlisteners.push(
      listen<GeminiTtsStatePayload>("gemini-tts-state", ({ payload }) => {
        setSpeakingState(Boolean(payload?.speaking));
      })
    );

    unlisteners.push(
      listen<GeminiStreamEvent>("gemini-stream-event", ({ payload }) => {
        if (payload.type === "started") {
          ackedRequestIdsRef.current.add(payload.requestId);
          clearAckWatchdogs();
          if (payload.sessionWebUrl) {
            useCompanionStore
              .getState()
              .updateCurrentSessionWebUrl(payload.sessionWebUrl);
          }
          if (payload.currentModel) {
            updateAssistantStream(payload.requestId, { model: payload.currentModel });
          }
          return;
        }

        if (payload.type === "auth-required") {
          ackedRequestIdsRef.current.add(payload.requestId);
          clearAckWatchdogs();
          finishAssistantStream(payload.requestId, {
            errorMsg: payload.message || "请先登录 Gemini 网页端账号。",
          });
          invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
          invoke("gemini_set_login_window_visible", { visible: true }).catch(() => {});
          return;
        }

        if (payload.type === "delta") {
          ackedRequestIdsRef.current.add(payload.requestId);
          clearAckWatchdogs();
          updateAssistantStream(payload.requestId, {
            markdown: payload.markdown || "",
            thinking: payload.thinking,
            model: payload.currentModel,
            sessionWebUrl: payload.sessionWebUrl,
            generatedImages: payload.generatedImages,
            citations: payload.citations,
            canvas: payload.canvas,
          });
        } else if (payload.type === "done") {
          ackedRequestIdsRef.current.add(payload.requestId);
          clearAckWatchdogs();
          finishAssistantStream(payload.requestId, {
            markdown: payload.markdown,
            thinking: payload.thinking,
            model: payload.currentModel,
            sessionWebUrl: payload.sessionWebUrl,
            generatedImages: payload.generatedImages,
            citations: payload.citations,
            canvas: payload.canvas,
          });
          invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
        } else if (payload.type === "error") {
          ackedRequestIdsRef.current.add(payload.requestId);
          clearAckWatchdogs();
          finishAssistantStream(payload.requestId, {
            errorMsg: payload.message || "生成回复时遇到异常",
          });
          invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
        }
      })
    );

    unlisteners.push(
      listen("star-pos-reset", () => {
        useCompanionStore.getState().setExpanded(false);
      })
    );

    return () => {
      unlisteners.forEach((p) => p.then((un) => un()));
    };
  }, [
    checkClipboardOnExpand,
    clearAckWatchdogs,
    finishAssistantStream,
    handleSendToGemini,
    loadWebThreadIntoSession,
    setAuthState,
    setLoginWindowVisible,
    setModelsState,
    setSidebarWorkspace,
    setSpeakingState,
    updateAssistantStream,
  ]);

  const handleShellDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      if (!isFileDragOver) setIsFileDragOver(true);
    }
  };

  const handleShellDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) {
      setIsFileDragOver(false);
    }
  };

  const handleShellDrop = async (e: React.DragEvent) => {
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      htmlDropHandledAtRef.current = Date.now();
      setIsFileDragOver(false);
      await ingestFilesIntoStore(e.dataTransfer.files);
    } else {
      setIsFileDragOver(false);
    }
  };

  const handleLightboxCopy = async () => {
    if (!lightbox?.src) return;
    try {
      await invoke("copy_image_data_url_to_clipboard", { imageDataUrl: lightbox.src });
      setLightboxCopied(true);
      setTimeout(() => setLightboxCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleLightboxSave = async () => {
    if (!lightbox?.src) return;
    const ok = await saveImageWithDialog(lightbox.src);
    if (ok) {
      setLightboxSaved(true);
      setTimeout(() => setLightboxSaved(false), 1800);
    }
  };

  if (!isExpanded) {
    return (
      <FloatingStar
        onExpand={handleExpand}
        onStartScreenshot={handleStartScreenshot}
        onQuickPasteAsk={handleQuickPasteAsk}
      />
    );
  }

  const hasDrawer = activeDrawer !== "none";
  const drawerDims = getResolvedDrawerDimensions();
  const baseWidth = hasDrawer
    ? drawerDims.width
    : settings.customPanelSize?.width || (settings.wideMode ? 480 : 356);
  const expandedShellWidth = lightbox
    ? Math.max(baseWidth, 460)
    : contextMenuOpen
    ? Math.max(baseWidth, 456)
    : baseWidth;
  const rawExpandedShellHeight = lightbox
    ? Math.max(hasDrawer ? drawerDims.height : 440, 440)
    : contextMenuOpen
    ? Math.max(hasDrawer ? drawerDims.height : 432, 432)
    : hasDrawer
    ? drawerDims.height
    : modelMenuOpen
    ? 300
    : slashMenuOpen
    ? 268
    : undefined;
  const expandedShellHeight =
    effectiveHeight && rawExpandedShellHeight
      ? Math.min(rawExpandedShellHeight, effectiveHeight)
      : rawExpandedShellHeight;

  const freeHorizEdge: "left" | "right" =
    expandHorizontal === "left" ? "left" : "right";
  const freeVertEdge: "top" | "bottom" = expandDirection === "up" ? "top" : "bottom";

  return (
    <div
      ref={shellRef}
      className={`companion-shell shell-dir-${expandDirection}`}
      style={{
        width: `${expandedShellWidth}px`,
        ...(expandedShellHeight ? { height: `${expandedShellHeight}px` } : {}),
      }}
      onClick={() => {
        if (contextMenuOpen) setContextMenuOpen(false);
        if (modelMenuOpen) useCompanionStore.getState().setModelMenuOpen(false);
        if (slashMenuOpen) useCompanionStore.getState().setSlashMenuOpen(false);
      }}
      onContextMenu={handleExpandedContextMenu}
      onDragOver={handleShellDragOver}
      onDragLeave={handleShellDragLeave}
      onDrop={handleShellDrop}
    >
      <div
        ref={cardRef}
        className={`companion-card dir-${expandDirection} ${
          hasDrawer ? "with-drawer" : ""
        }`}
        {...panelDragHandlers}
      >
        <TwoRowBar
          onSend={handleSendToGemini}
          onStartScreenshot={handleStartScreenshot}
          onCollapse={handleCollapse}
          collapseBtnRef={collapseBtnRef}
          barRef={barRef}
        />

        {activeDrawer === "chat" && (
          <ChatDrawer onSend={handleSendToGemini} onRegenerate={handleRegenerate} />
        )}
        {activeDrawer === "history" && <HistoryDrawer />}
        {activeDrawer === "settings" && <SettingsDrawer />}

        {hasDrawer && (
          <>
            <div
              data-no-drag="true"
              className={`resize-edge resize-${freeHorizEdge}`}
              title="拖拽调整悬浮窗宽度"
              onPointerDown={(e) => startResizeDrag(e, freeHorizEdge, null)}
            />
            <div
              data-no-drag="true"
              className={`resize-edge resize-${freeVertEdge}`}
              title="拖拽调整悬浮窗高度"
              onPointerDown={(e) => startResizeDrag(e, null, freeVertEdge)}
            />
            <div
              data-no-drag="true"
              className={`resize-corner resize-${freeVertEdge}-${freeHorizEdge}`}
              title="拖拽自由缩放面板尺寸"
              onPointerDown={(e) => startResizeDrag(e, freeHorizEdge, freeVertEdge)}
            />
          </>
        )}

        {isFileDragOver && (
          <div className="file-drop-overlay" data-no-drag="true">
            <UploadCloud size={26} />
            <span>松手添加文件 / PDF / 代码 / 图片至提问</span>
          </div>
        )}
      </div>

      {contextMenuOpen && (
        <div
          className="expanded-ctx-overlay"
          style={
            contextMenuPos
              ? {
                  justifyContent: "flex-start",
                  alignItems: "flex-start",
                  paddingLeft: `${contextMenuPos.x}px`,
                  paddingTop: `${contextMenuPos.y}px`,
                }
              : undefined
          }
          onClick={() => setContextMenuOpen(false)}
        >
          <ContextMenu
            subSideOverride={contextMenuPos?.subSide}
            onClose={() => setContextMenuOpen(false)}
            onStartScreenshot={handleStartScreenshot}
            onQuickPasteAsk={handleQuickPasteAsk}
          />
        </div>
      )}

      {lightbox && (
        <div
          className="lightbox-overlay"
          data-no-drag="true"
          onClick={() => setLightbox(null)}
          onWheel={(e) => {
            e.stopPropagation();
            const delta = e.deltaY < 0 ? 0.18 : -0.18;
            setLightboxZoom((z) => Math.max(0.5, Math.min(3.2, Number((z + delta).toFixed(2)))));
          }}
        >
          <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
            <span className="lightbox-title">{lightbox.title || "图片预览"}</span>
            <div className="lightbox-actions">
              <button
                type="button"
                className="lightbox-btn"
                title="缩小"
                onClick={() => setLightboxZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
              >
                <ZoomOut size={13} />
              </button>
              <span className="lightbox-zoom-label">{Math.round(lightboxZoom * 100)}%</span>
              <button
                type="button"
                className="lightbox-btn"
                title="放大"
                onClick={() => setLightboxZoom((z) => Math.min(3.2, Number((z + 0.25).toFixed(2))))}
              >
                <ZoomIn size={13} />
              </button>
              <button
                type="button"
                className="lightbox-btn"
                title="复制图片到剪贴板"
                onClick={handleLightboxCopy}
              >
                {lightboxCopied ? <Check size={13} /> : <Copy size={13} />}
                <span>{lightboxCopied ? "已复制" : "复制"}</span>
              </button>
              <button
                type="button"
                className="lightbox-btn"
                title="保存图片到本地"
                onClick={handleLightboxSave}
              >
                {lightboxSaved ? <Check size={13} /> : <Download size={13} />}
                <span>{lightboxSaved ? "已保存" : "保存"}</span>
              </button>
              <button
                type="button"
                className="lightbox-btn close"
                title="关闭 (Esc)"
                onClick={() => setLightbox(null)}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="lightbox-stage" onClick={() => setLightbox(null)}>
            <img
              src={lightbox.src}
              alt={lightbox.title || "预览"}
              style={{ transform: `scale(${lightboxZoom})` }}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}
    </div>
  );
};
