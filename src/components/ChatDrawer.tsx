import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeHighlight from "rehype-highlight";
import "katex/dist/katex.min.css";
import {
  ArrowDown,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CornerDownLeft,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pencil,
  Quote,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
} from "lucide-react";
import { useCompanionStore } from "../store/useCompanionStore";
import { ChatMessage, GeminiCanvasData, NotebookPastChatItem } from "../types";
import { cleanTextForInPlacePaste } from "../utils/contextFormatter";
import {
  exportSessionToMarkdown,
  sanitizeFilename,
  saveImageWithDialog,
  saveTextWithDialog,
} from "../utils/markdownExport";
import type { SendPromptOptions } from "../windows/CompanionApp";

const REMARK_PLUGINS = [remarkGfm, remarkMath];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const REHYPE_PLUGINS: any[] = [
  [rehypeKatex, { throwOnError: false, strict: false }],
  [rehypeHighlight, { detect: false, ignoreMissing: true }],
];

const CODE_SPAN_OR_FENCE_RE =
  /(^|\n)([ \t]*(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*\3[ \t]*(?=\n|$)|$))?)|(`+)(?:(?!\4)[\s\S])*?\4/g;
const CURRENCY_DOLLAR_GUARDED_RE =
  /(\$\$|\\\$)|\$(?=\d[\d,.]*(?:\s|[kKmMbBtT]\b|[/.,;:!?)}\]\-]|$))/g;

/**
 * Pre-escape currency `$` (`/\$(?=\d[\d,.]*(?:\s|[kKmMbBtT]\b|[/.,;:!?)}\]\-]|$))/g` -> `\$`)
 * outside fenced and inline code spans while preserving `$$` display math and already-escaped `\$`.
 */
function escapeCurrencyOutsideCode(markdown: string): string {
  if (!markdown || !markdown.includes("$")) return markdown;
  let result = "";
  let lastIndex = 0;
  CODE_SPAN_OR_FENCE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CODE_SPAN_OR_FENCE_RE.exec(markdown)) !== null) {
    const leadingNewlineLen = match[1] ? match[1].length : 0;
    const codeStart = match.index + leadingNewlineLen;
    if (codeStart > lastIndex) {
      result += markdown
        .slice(lastIndex, codeStart)
        .replace(CURRENCY_DOLLAR_GUARDED_RE, (_full, keep: string | undefined) =>
          keep ? keep : "\\$"
        );
    }
    result += markdown.slice(codeStart, CODE_SPAN_OR_FENCE_RE.lastIndex);
    lastIndex = CODE_SPAN_OR_FENCE_RE.lastIndex;
  }

  if (lastIndex < markdown.length) {
    result += markdown
      .slice(lastIndex)
      .replace(CURRENCY_DOLLAR_GUARDED_RE, (_full, keep: string | undefined) =>
        keep ? keep : "\\$"
      );
  }
  return result;
}

const openExternalUrl = (url?: string) => {
  if (!url) return;
  invoke("open_external_url", { url }).catch(() => {});
};

const CodeBlockRenderer: React.FC<{
  className?: string;
  children?: React.ReactNode;
}> = ({ className, children }) => {
  const [copied, setCopied] = useState(false);
  const match = /language-([a-zA-Z0-9+#_-]+)/.exec(className || "");
  const lang = match ? match[1] : "code";

  const extractRawText = (node: React.ReactNode): string => {
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(extractRawText).join("");
    if (React.isValidElement(node)) {
      return extractRawText((node.props as { children?: React.ReactNode }).children);
    }
    return "";
  };

  const handleCopy = () => {
    const raw = extractRawText(children).replace(/\n$/, "");
    navigator.clipboard.writeText(raw);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="code-block-wrap">
      <div className="code-block-bar">
        <span>{lang}</span>
        <button type="button" className="code-copy-btn" onClick={handleCopy}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? "已复制" : "复制代码"}</span>
        </button>
      </div>
      <pre>
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
};

const MARKDOWN_COMPONENTS: Components = {
  pre: ({ children }) => <>{children}</>,
  a: ({ href, children }) => (
    <a
      href={href}
      title={href ? `使用默认浏览器打开: ${href}` : undefined}
      onClick={(e) => {
        e.preventDefault();
        openExternalUrl(href);
      }}
    >
      {children}
    </a>
  ),
  code: ({ className, children, ...props }) => {
    const isBlock =
      Boolean(className && className.includes("language-")) ||
      String(children).includes("\n");
    if (isBlock) {
      return <CodeBlockRenderer className={className}>{children}</CodeBlockRenderer>;
    }
    return (
      <code className={className} {...props}>
        {children}
      </code>
    );
  },
};

const LANG_EXT_MAP: Record<string, string> = {
  markdown: "md",
  md: "md",
  python: "py",
  py: "py",
  typescript: "ts",
  ts: "ts",
  tsx: "tsx",
  javascript: "js",
  js: "js",
  jsx: "jsx",
  rust: "rs",
  rs: "rs",
  json: "json",
  html: "html",
  css: "css",
  cpp: "cpp",
  c: "c",
  java: "java",
  go: "go",
  sql: "sql",
  yaml: "yaml",
  yml: "yml",
  shell: "sh",
  bash: "sh",
  powershell: "ps1",
  plaintext: "txt",
  text: "txt",
};

const CanvasArtifactCard: React.FC<{ canvas: GeminiCanvasData }> = ({ canvas }) => {
  const [copied, setCopied] = useState(false);
  const [exported, setExported] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(canvas.content || "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleExportCanvas = async () => {
    const rawLang = (canvas.language || "md").toLowerCase().trim();
    const ext = LANG_EXT_MAP[rawLang] || rawLang.replace(/[^a-z0-9]/g, "") || "md";
    const safeTitle = sanitizeFilename(canvas.title || "gemini-canvas", "gemini-canvas");
    const defaultFilename = safeTitle.toLowerCase().endsWith(`.${ext}`)
      ? safeTitle
      : `${safeTitle}.${ext}`;
    const ok = await saveTextWithDialog(defaultFilename, canvas.content || "");
    if (ok) {
      setExported(true);
      setTimeout(() => setExported(false), 1800);
    }
  };

  return (
    <details className="canvas-artifact-card">
      <summary className="canvas-artifact-summary">
        <span className="canvas-summary-left">
          <FileCode2 size={13} color="var(--md-primary)" />
          <span>Canvas: {canvas.title || "文档与代码画布"}</span>
        </span>
        <div className="canvas-summary-actions" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="msg-action-link"
            title="复制画布内容"
            onClick={handleCopy}
          >
            {copied ? <Check size={11} /> : <Copy size={11} />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
          <button
            type="button"
            className="msg-action-link"
            title="导出画布文件"
            onClick={() => void handleExportCanvas()}
          >
            {exported ? <Check size={11} /> : <Download size={11} />}
            <span>{exported ? "已导出" : "导出"}</span>
          </button>
        </div>
      </summary>
      <pre className="canvas-artifact-pre">{canvas.content}</pre>
    </details>
  );
};

interface MessageRowProps {
  msg: ChatMessage;
  isGeneratingLast: boolean;
  isGeneratingGlobal: boolean;
  isSpeakingThis: boolean;
  copiedMsgId: string | null;
  replacedMsgId: string | null;
  canPasteBack: boolean;
  sourceWindowTitle: string | null;
  onCopyText: (msgId: string, text: string) => void;
  onReplaceInSource: (msgId: string, text: string) => void;
  onEditUser: (msgId: string) => void;
  onRegenerate: (assistantMsgId: string) => void;
  onToggleSpeak: (msgId: string, text: string) => void;
  onOpenLightbox: (src: string, title?: string) => void;
}

const ChatMessageRow: React.FC<MessageRowProps> = memo(
  ({
    msg,
    isGeneratingLast,
    isGeneratingGlobal,
    isSpeakingThis,
    copiedMsgId,
    replacedMsgId,
    canPasteBack,
    sourceWindowTitle,
    onCopyText,
    onReplaceInSource,
    onEditUser,
    onRegenerate,
    onToggleSpeak,
    onOpenLightbox,
  }) => {
    const preparedMarkdown = useMemo(
      () => (msg.content ? escapeCurrencyOutsideCode(msg.content) : ""),
      [msg.content]
    );

    const handleQuickCopyImg = (e: React.MouseEvent, src: string) => {
      e.stopPropagation();
      invoke("copy_image_data_url_to_clipboard", { imageDataUrl: src }).catch(() => {});
    };

    const handleQuickSaveImg = (e: React.MouseEvent, src: string) => {
      e.stopPropagation();
      void saveImageWithDialog(src);
    };

    return (
      <div id={`msg-${msg.id}`} className={`msg-row ${msg.role}`}>
        <div className={`msg-bubble ${msg.isError ? "error" : ""}`}>
          {msg.role === "user" && msg.quotedText && (
            <div className="msg-inline-quote">
              <Quote size={10} style={{ flexShrink: 0 }} />
              <span>{msg.quotedText}</span>
            </div>
          )}

          {msg.role === "user" && msg.images && msg.images.length > 0 && (
            <div className="user-msg-images">
              {msg.images.map((src, idx) => (
                <img
                  key={idx}
                  src={src}
                  alt="提问截图"
                  title="点击放大预览"
                  style={{ cursor: "zoom-in" }}
                  onClick={() => onOpenLightbox(src, `提问附图 ${idx + 1}`)}
                />
              ))}
            </div>
          )}

          {msg.role === "user" && msg.files && msg.files.length > 0 && (
            <div className="user-msg-files">
              {msg.files.map((f) => (
                <span key={f.id} className="msg-file-badge" title={f.name}>
                  <FileText size={11} />
                  <span>{f.name}</span>
                </span>
              ))}
            </div>
          )}

          {msg.role === "assistant" && msg.thinking && (
            <details className="thinking-details">
              <summary>💭 查看思考推导过程</summary>
              <div className="thinking-content">{msg.thinking}</div>
            </details>
          )}

          {msg.role === "assistant" &&
          !msg.content &&
          !(msg.generatedImages && msg.generatedImages.length > 0) &&
          isGeneratingLast ? (
            <div style={{ color: "var(--md-text-muted)", fontSize: 12 }}>
              ✦ Gemini 正在思考并生成回复...
            </div>
          ) : preparedMarkdown ? (
            <div className="markdown-body">
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={MARKDOWN_COMPONENTS}
              >
                {preparedMarkdown}
              </ReactMarkdown>
            </div>
          ) : null}

          {/* Gemini 生成图片画廊 */}
          {msg.role === "assistant" &&
            msg.generatedImages &&
            msg.generatedImages.length > 0 && (
              <div className="gen-images-grid">
                {msg.generatedImages.map((src, idx) => (
                  <div
                    key={idx}
                    className="gen-image-card"
                    onClick={() => onOpenLightbox(src, `Gemini 生成图片 ${idx + 1}`)}
                  >
                    <img src={src} alt={`生成图片 ${idx + 1}`} />
                    <div className="gen-image-hud">
                      <button
                        type="button"
                        title="复制图片"
                        onClick={(e) => handleQuickCopyImg(e, src)}
                      >
                        <Copy size={11} />
                      </button>
                      <button
                        type="button"
                        title="保存图片"
                        onClick={(e) => handleQuickSaveImg(e, src)}
                      >
                        <Download size={11} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

          {/* Gemini Canvas 同步折叠卡片 */}
          {msg.role === "assistant" && msg.canvas && (
            <CanvasArtifactCard canvas={msg.canvas} />
          )}

          {/* 搜索与 NotebookLM 来源引用胶囊 */}
          {msg.role === "assistant" && msg.citations && msg.citations.length > 0 && (
            <div className="citations-strip">
              {msg.citations.map((cit, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="citation-pill"
                  title={
                    cit.snippet
                      ? `${cit.title}\n\n${cit.snippet}`
                      : cit.url || cit.title
                  }
                  onClick={() => {
                    if (cit.url) openExternalUrl(cit.url);
                  }}
                >
                  <span className="citation-idx">[{cit.index ?? idx + 1}]</span>
                  <span className="citation-title">{cit.title}</span>
                  {cit.url && <ExternalLink size={9.5} style={{ flexShrink: 0 }} />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 用户气泡悬停操作栏 */}
        {msg.role === "user" && (
          <div className="msg-actions user-hover-actions">
            {!isGeneratingGlobal && (
              <button
                type="button"
                className="msg-action-link"
                title="将此条提问回填输入框修改并重发"
                onClick={() => onEditUser(msg.id)}
              >
                <Pencil size={10} />
                <span>编辑重发</span>
              </button>
            )}
            {(msg.content || msg.rawPrompt) && (
              <button
                type="button"
                className="msg-action-link"
                onClick={() => onCopyText(msg.id, msg.content || msg.rawPrompt || "")}
              >
                {copiedMsgId === msg.id ? <Check size={10} /> : <Copy size={10} />}
                <span>{copiedMsgId === msg.id ? "已复制" : "复制"}</span>
              </button>
            )}
          </div>
        )}

        {/* 助手气泡底部操作栏 */}
        {msg.role === "assistant" &&
          (msg.content ||
            msg.isError ||
            (msg.generatedImages && msg.generatedImages.length > 0)) && (
            <div className="msg-actions">
              {!isGeneratingGlobal && (
                <button
                  type="button"
                  className={`msg-action-link ${msg.isError ? "retry-highlight" : ""}`}
                  title="重新生成本轮回复"
                  onClick={() => onRegenerate(msg.id)}
                >
                  <RotateCcw size={10.5} />
                  <span>{msg.isError ? "重试" : "重新生成"}</span>
                </button>
              )}

              {msg.content && !msg.isError && (
                <>
                  <button
                    type="button"
                    className="msg-action-link"
                    onClick={() => onCopyText(msg.id, msg.content)}
                  >
                    {copiedMsgId === msg.id ? (
                      <Check size={10.5} />
                    ) : (
                      <Copy size={10.5} />
                    )}
                    <span>{copiedMsgId === msg.id ? "已复制" : "复制源码"}</span>
                  </button>

                  {canPasteBack && !isGeneratingGlobal && (
                    <button
                      type="button"
                      className="msg-action-link"
                      title={`将此条结果原位粘贴替换至划词来源窗口${
                        sourceWindowTitle ? `（${sourceWindowTitle}）` : ""
                      }，自动还原原剪贴板`}
                      onClick={() => onReplaceInSource(msg.id, msg.content)}
                    >
                      {replacedMsgId === msg.id ? (
                        <Check size={10.5} />
                      ) : (
                        <CornerDownLeft size={10.5} />
                      )}
                      <span>{replacedMsgId === msg.id ? "已写回" : "写回原窗"}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    className={`msg-action-link ${isSpeakingThis ? "active-speak" : ""}`}
                    title={isSpeakingThis ? "停止语音朗读" : "使用网页端高自然度语音朗读"}
                    onClick={() => onToggleSpeak(msg.id, msg.content)}
                  >
                    {isSpeakingThis ? (
                      <Square size={9.5} fill="currentColor" />
                    ) : (
                      <Volume2 size={11} />
                    )}
                    <span>{isSpeakingThis ? "停止" : "朗读"}</span>
                  </button>
                </>
              )}

              {msg.model && (
                <span style={{ fontSize: 10, color: "var(--md-text-muted)" }}>
                  · {msg.model}
                </span>
              )}
            </div>
          )}
      </div>
    );
  }
);

interface ChatDrawerProps {
  onSend?: (
    overrideTextOrOpts?: string | SendPromptOptions,
    overrideImages?: string[]
  ) => void;
  onRegenerate?: (assistantMsgId?: string) => void;
}

export const ChatDrawer: React.FC<ChatDrawerProps> = ({ onRegenerate }) => {
  const {
    session,
    currentSessionId,
    isGenerating,
    expandDirection,
    isLoadingWorkspace,
    setLoadingWorkspace,
    setActiveDrawer,
    editUserMessageInComposer,
    setQuotedText,
    bumpFocusTick,
    setLightbox,
    isSpeaking,
    speakingMsgId,
    setSpeakingState,
    wideMode,
    updateSettings,
    lastSourceHwnd,
    lastSourceTitle,
  } = useCompanionStore(
    useShallow((s) => ({
      session: s.sessions.find((x) => x.id === s.currentSessionId),
      currentSessionId: s.currentSessionId,
      isGenerating: s.isGenerating,
      expandDirection: s.expandDirection,
      isLoadingWorkspace: s.isLoadingWorkspace,
      setLoadingWorkspace: s.setLoadingWorkspace,
      setActiveDrawer: s.setActiveDrawer,
      editUserMessageInComposer: s.editUserMessageInComposer,
      setQuotedText: s.setQuotedText,
      bumpFocusTick: s.bumpFocusTick,
      setLightbox: s.setLightbox,
      isSpeaking: s.isSpeaking,
      speakingMsgId: s.speakingMsgId,
      setSpeakingState: s.setSpeakingState,
      wideMode: s.settings.wideMode,
      updateSettings: s.updateSettings,
      lastSourceHwnd: s.lastSourceHwnd,
      lastSourceTitle: s.lastSourceTitle,
    }))
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const isProgrammaticScrollRef = useRef<boolean>(false);
  const programmaticScrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const instantScrollRafRef = useRef<number | null>(null);
  const prevMsgCountRef = useRef<number>(0);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [replacedMsgId, setReplacedMsgId] = useState<string | null>(null);
  const [exportedSessionOk, setExportedSessionOk] = useState(false);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [selectionQuoteBar, setSelectionQuoteBar] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);

  const handleReplaceInSource = useCallback(
    async (msgId: string, rawText: string) => {
      const st = useCompanionStore.getState();
      const targetHwnd = st.lastSourceHwnd;
      if (!targetHwnd) return;
      const clean = cleanTextForInPlacePaste(rawText, st.lastSourceRawSelection);
      if (!clean.trim()) return;
      try {
        await invoke("replace_text_in_source_window", {
          hwnd: targetHwnd,
          text: clean,
        });
        setReplacedMsgId(msgId);
        setTimeout(() => {
          setReplacedMsgId((cur) => (cur === msgId ? null : cur));
        }, 1600);
      } catch (err) {
        console.warn("Paste-back failed:", err);
      }
    },
    []
  );

  const messages = session?.messages || [];
  const pastChats = session?.pastChats || [];
  const isNotebookSubChat =
    session?.kind === "notebook" &&
    Boolean(session.notebookTitle) &&
    messages.length > 0;
  const autoSyncedSessionRef = useRef<string | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const userTurns = useMemo(
    () => messages.filter((m) => m.role === "user"),
    [messages]
  );

  const clearProgrammaticScrollGuard = useCallback(() => {
    isProgrammaticScrollRef.current = false;
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
      programmaticScrollTimerRef.current = null;
    }
    if (instantScrollRafRef.current !== null) {
      cancelAnimationFrame(instantScrollRafRef.current);
      instantScrollRafRef.current = null;
    }
  }, []);

  const markSmoothProgrammaticScroll = useCallback((durationMs = 460) => {
    isProgrammaticScrollRef.current = true;
    if (instantScrollRafRef.current !== null) {
      cancelAnimationFrame(instantScrollRafRef.current);
      instantScrollRafRef.current = null;
    }
    if (programmaticScrollTimerRef.current) {
      clearTimeout(programmaticScrollTimerRef.current);
    }
    programmaticScrollTimerRef.current = setTimeout(() => {
      programmaticScrollTimerRef.current = null;
      isProgrammaticScrollRef.current = false;
    }, durationMs);
  }, []);

  const scrollInstantToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    if (!programmaticScrollTimerRef.current) {
      if (instantScrollRafRef.current !== null) {
        cancelAnimationFrame(instantScrollRafRef.current);
      }
      instantScrollRafRef.current = requestAnimationFrame(() => {
        instantScrollRafRef.current = null;
        if (!programmaticScrollTimerRef.current) {
          isProgrammaticScrollRef.current = false;
        }
      });
    }
  }, []);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      clearProgrammaticScrollGuard();
    };
  }, [clearProgrammaticScrollGuard]);

  const armWorkspaceTimeout = useCallback(
    (ms = 5000) => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        setLoadingWorkspace(false);
      }, ms);
    },
    [setLoadingWorkspace]
  );

  // Auto-fetch pastChats when opening a Notebook session
  useEffect(() => {
    if (
      session &&
      session.kind === "notebook" &&
      messages.length === 0 &&
      pastChats.length === 0 &&
      autoSyncedSessionRef.current !== session.id
    ) {
      autoSyncedSessionRef.current = session.id;
      setLoadingWorkspace(true);
      invoke("gemini_open_workspace_item", {
        itemJson: JSON.stringify({
          action: "sync_notebook_past_chats",
          notebookTitle: session.notebookTitle || session.title,
        }),
      }).catch(() => setLoadingWorkspace(false));
      armWorkspaceTimeout(5500);
    }
  }, [session, messages.length, pastChats.length, setLoadingWorkspace, armWorkspaceTimeout]);

  const handleManualSyncNotebookChats = () => {
    if (!session) return;
    setLoadingWorkspace(true);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify({
        action: "sync_notebook_past_chats",
        notebookTitle: session.notebookTitle || session.title,
      }),
    }).catch(() => setLoadingWorkspace(false));
    armWorkspaceTimeout(5500);
  };

  // Smart stick-to-bottom (< 42px threshold prevents scroll hijacking when reading upward)
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (selectionQuoteBar) setSelectionQuoteBar(null);

    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (isProgrammaticScrollRef.current) {
      if (dist < 16) {
        stickToBottomRef.current = true;
        setShowScrollBottomBtn(false);
      }
      return;
    }

    const atBottom = dist < 42;
    stickToBottomRef.current = atBottom;
    setShowScrollBottomBtn(!atBottom && messages.length > 0);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) {
      clearProgrammaticScrollGuard();
    }
  };

  const scrollToBottomNow = useCallback(
    (smooth = false) => {
      const el = scrollRef.current;
      if (!el) return;
      stickToBottomRef.current = true;
      setShowScrollBottomBtn(false);
      if (smooth) {
        markSmoothProgrammaticScroll(460);
        el.scrollTo({
          top: el.scrollHeight,
          behavior: "smooth",
        });
      } else {
        scrollInstantToBottom();
      }
    },
    [markSmoothProgrammaticScroll, scrollInstantToBottom]
  );

  // Synchronous layout-phase instant scroll while streaming so deltas never lag or un-stick
  useLayoutEffect(() => {
    const countIncreased = messages.length > prevMsgCountRef.current;
    prevMsgCountRef.current = messages.length;
    if (countIncreased) {
      stickToBottomRef.current = true;
    }
    if (stickToBottomRef.current) {
      setShowScrollBottomBtn(false);
      scrollInstantToBottom();
    }
  }, [messages, isGenerating, scrollInstantToBottom]);

  useLayoutEffect(() => {
    stickToBottomRef.current = true;
    setShowScrollBottomBtn(false);
    scrollInstantToBottom();
  }, [currentSessionId, scrollInstantToBottom]);

  const handleCopyText = useCallback((msgId: string, content: string) => {
    navigator.clipboard.writeText(content);
    setCopiedMsgId(msgId);
    setTimeout(() => setCopiedMsgId(null), 1600);
  }, []);

  const handleEditUser = useCallback(
    (msgId: string) => {
      editUserMessageInComposer(msgId);
    },
    [editUserMessageInComposer]
  );

  const handleRegenerateClick = useCallback(
    (assistantMsgId: string) => {
      if (onRegenerate) {
        onRegenerate(assistantMsgId);
      }
    },
    [onRegenerate]
  );

  const handleToggleSpeak = useCallback(
    (msgId: string, text: string) => {
      const stopping = isSpeaking && speakingMsgId === msgId;
      setSpeakingState(!stopping, stopping ? null : msgId);
      invoke("gemini_speak_text", { text, stop: stopping }).catch(() => {
        setSpeakingState(false, null);
      });
    },
    [isSpeaking, speakingMsgId, setSpeakingState]
  );

  const handleOpenLightbox = useCallback(
    (src: string, title?: string) => {
      setLightbox({ src, title });
    },
    [setLightbox]
  );

  const handleExportSession = async () => {
    if (!session || session.messages.length === 0) return;
    const ok = await exportSessionToMarkdown(session);
    if (ok) {
      setExportedSessionOk(true);
      setTimeout(() => setExportedSessionOk(false), 1800);
    }
  };

  const handleToggleWideMode = () => {
    updateSettings({ wideMode: !wideMode, customPanelSize: null });
  };

  const handleOpenPastChat = (pc: NotebookPastChatItem) => {
    setLoadingWorkspace(true);
    armWorkspaceTimeout(5000);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify({
        action: "open_past_chat",
        domKey: pc.domKey,
        title: pc.title,
        href: pc.href,
        notebookTitle: session?.notebookTitle || session?.title,
      }),
    }).catch(() => setLoadingWorkspace(false));
  };

  const handleBackToNotebookOverview = () => {
    if (!session) return;
    setLoadingWorkspace(true);
    armWorkspaceTimeout(5000);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify({
        action: "return_notebook_overview",
        notebookTitle: session.notebookTitle || session.title,
      }),
    }).catch(() => setLoadingWorkspace(false));
  };

  // Detect highlighted text inside assistant messages for quick `[✦ 引用追问]`
  const handleChatMouseUp = () => {
    const sel = window.getSelection();
    const raw = sel?.toString().trim() || "";
    if (!raw || raw.length < 2 || !sel || sel.rangeCount === 0) {
      setSelectionQuoteBar(null);
      return;
    }
    const anchorEl =
      sel.anchorNode instanceof HTMLElement
        ? sel.anchorNode
        : sel.anchorNode?.parentElement;
    if (!anchorEl || !anchorEl.closest(".msg-row.assistant")) {
      setSelectionQuoteBar(null);
      return;
    }
    const stageRect = stageRef.current?.getBoundingClientRect();
    const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
    if (!stageRect || rangeRect.width === 0) {
      setSelectionQuoteBar(null);
      return;
    }
    const x = Math.max(
      12,
      Math.min(
        rangeRect.left - stageRect.left + rangeRect.width / 2 - 64,
        stageRect.width - 144
      )
    );
    const rawTop = rangeRect.top - stageRect.top - 32;
    const y =
      rawTop < 6
        ? Math.min(stageRect.height - 34, rangeRect.bottom - stageRect.top + 6)
        : rawTop;
    setSelectionQuoteBar({ text: raw.slice(0, 600), x, y });
  };

  const jumpToTurn = (msgId: string) => {
    const el = document.getElementById(`msg-${msgId}`);
    if (el) {
      clearProgrammaticScrollGuard();
      stickToBottomRef.current = false;
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const barDirLabel = expandDirection === "down" ? "上方" : "下方";
  const lastMsgId = messages[messages.length - 1]?.id;

  return (
    <div className="drawer-body">
      <div className="drawer-header">
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            minWidth: 0,
            flex: 1,
          }}
        >
          {isNotebookSubChat ? (
            <button
              type="button"
              className="pill-btn"
              style={{ height: 22, padding: "0 7px", fontSize: 11, flexShrink: 0 }}
              title={`返回「${session?.notebookTitle}」的对话列表`}
              onClick={handleBackToNotebookOverview}
            >
              <ArrowLeft size={11} />
              <span>📒 {session?.notebookTitle}</span>
            </button>
          ) : (
            <Sparkles size={13} style={{ flexShrink: 0 }} />
          )}

          <span
            style={{
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {isNotebookSubChat
              ? session?.title
              : session?.kind === "notebook"
              ? `📒 ${session.title}`
              : session?.title || "当前对话"}
          </span>
        </div>

        <div
          style={{ display: "inline-flex", alignItems: "center", gap: 4, flexShrink: 0 }}
        >
          {session?.kind === "notebook" && messages.length === 0 && (
            <button
              type="button"
              className="icon-btn"
              style={{ width: 22, height: 22 }}
              onClick={handleManualSyncNotebookChats}
              title="重新从网页端读取此 Notebook 的对话历史"
            >
              <RefreshCw size={12} />
            </button>
          )}

          <button
            type="button"
            className={`pill-btn ${wideMode ? "active" : ""}`}
            style={{ height: 22, fontSize: 10.5, padding: "0 7px" }}
            onClick={handleToggleWideMode}
            title="一键切换宽屏 / 紧凑阅读尺寸 (Ctrl+Shift+M，亦可拖拽面板边缘自由缩放)"
          >
            {wideMode ? <Minimize2 size={10.5} /> : <Maximize2 size={10.5} />}
            <span>{wideMode ? "紧凑" : "宽屏"}</span>
          </button>

          {messages.length > 0 && (
            <button
              type="button"
              className={`pill-btn ${exportedSessionOk ? "active" : ""}`}
              style={{ height: 22, fontSize: 10.5, padding: "0 7px" }}
              onClick={() => void handleExportSession()}
              title="导出当前完整对话为 Markdown"
            >
              {exportedSessionOk ? <Check size={11} /> : <Download size={11} />}
              <span>{exportedSessionOk ? "已导出" : "导出"}</span>
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            title="收起对话面板（仅保留两行栏）"
            onClick={() => setActiveDrawer("none")}
          >
            {expandDirection === "down" ? (
              <ChevronUp size={13.5} />
            ) : (
              <ChevronDown size={13.5} />
            )}
          </button>
        </div>
      </div>

      <div className="chat-body-stage" ref={stageRef}>
        <div
          className="chat-scroll-area"
          ref={scrollRef}
          data-no-drag="true"
          onScroll={handleScroll}
          onWheel={handleWheel}
          onMouseUp={handleChatMouseUp}
        >
          {isLoadingWorkspace && (
            <div style={{ fontSize: 11.5, color: "var(--md-primary)", padding: "2px 4px" }}>
              ✦ 正在同步对话记录...
            </div>
          )}

          {messages.length === 0 ? (
            pastChats.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                <div
                  style={{
                    fontSize: 11.5,
                    color: "var(--md-text-muted)",
                    padding: "0 2px 2px",
                  }}
                >
                  直接在{barDirLabel}输入框提问可在此 Notebook 新建对话，或点击过往对话继续：
                </div>

                {pastChats.map((pc) => (
                  <div
                    key={pc.id}
                    className="history-item"
                    onClick={() => handleOpenPastChat(pc)}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 7,
                        minWidth: 0,
                        flex: 1,
                      }}
                    >
                      <MessageSquare
                        size={13}
                        color="var(--md-primary)"
                        style={{ flexShrink: 0 }}
                      />
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {pc.title}
                      </span>
                    </div>
                    {pc.date && (
                      <span
                        style={{
                          fontSize: 10.5,
                          color: "var(--md-text-muted)",
                          flexShrink: 0,
                        }}
                      >
                        {pc.date}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div
                style={{
                  textAlign: "center",
                  color: "var(--md-text-muted)",
                  padding: "32px 14px",
                  fontSize: 12.5,
                }}
              >
                {session?.kind === "notebook" ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <span>
                      {isLoadingWorkspace
                        ? "正在从网页端同步此 Notebook 的过往对话列表..."
                        : `直接在${barDirLabel}输入框提问可开启新对话，或点击下方按钮读取该 Notebook 过往对话`}
                    </span>
                    {!isLoadingWorkspace && (
                      <button
                        type="button"
                        className="pill-btn active"
                        onClick={handleManualSyncNotebookChats}
                      >
                        <RefreshCw size={11.5} />
                        <span>读取此 Notebook 历史对话</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    点击{barDirLabel}「截图」键、拖入任意文件，或敲 <strong>/</strong> 使用快捷模板提问
                  </>
                )}
              </div>
            )
          ) : (
            messages.map((msg) => (
              <ChatMessageRow
                key={msg.id}
                msg={msg}
                isGeneratingLast={isGenerating && msg.id === lastMsgId}
                isGeneratingGlobal={isGenerating}
                isSpeakingThis={isSpeaking && speakingMsgId === msg.id}
                copiedMsgId={copiedMsgId}
                replacedMsgId={replacedMsgId}
                canPasteBack={Boolean(lastSourceHwnd)}
                sourceWindowTitle={lastSourceTitle}
                onCopyText={handleCopyText}
                onReplaceInSource={handleReplaceInSource}
                onEditUser={handleEditUser}
                onRegenerate={handleRegenerateClick}
                onToggleSpeak={handleToggleSpeak}
                onOpenLightbox={handleOpenLightbox}
              />
            ))
          )}
        </div>

        {/* 多轮长对话微缩跳转导航刻度 */}
        {userTurns.length >= 4 && (
          <div className="turn-nav-rail" data-no-drag="true">
            {userTurns.map((u, idx) => (
              <button
                key={u.id}
                type="button"
                className="turn-nav-dot"
                title={`第 ${idx + 1} 轮: ${(u.content || "附图提问").slice(0, 40)}`}
                onClick={() => jumpToTurn(u.id)}
              />
            ))}
          </div>
        )}

        {/* 划选文本快速引用追问胶囊 */}
        {selectionQuoteBar && (
          <div
            className="selection-quote-popover"
            data-no-drag="true"
            style={{ left: `${selectionQuoteBar.x}px`, top: `${selectionQuoteBar.y}px` }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              type="button"
              className="sel-quote-btn primary"
              onClick={() => {
                setQuotedText(selectionQuoteBar.text);
                setSelectionQuoteBar(null);
                window.getSelection()?.removeAllRanges();
                bumpFocusTick();
              }}
            >
              <Sparkles size={10.5} />
              <span>引用追问</span>
            </button>
            <button
              type="button"
              className="sel-quote-btn"
              onClick={() => {
                navigator.clipboard.writeText(selectionQuoteBar.text);
                setSelectionQuoteBar(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              <Copy size={10.5} />
              <span>复制</span>
            </button>
          </div>
        )}

        {/* 上滚阅读时浮现的回到底部按钮 */}
        {showScrollBottomBtn && (
          <button
            type="button"
            data-no-drag="true"
            className="scroll-bottom-pill"
            onClick={() => scrollToBottomNow(true)}
          >
            <ArrowDown size={11.5} />
            <span>{isGenerating ? "跟随生成" : "回到底部"}</span>
          </button>
        )}
      </div>
    </div>
  );
};
