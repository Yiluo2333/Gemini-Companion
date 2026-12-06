import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import {
  ActiveDrawer,
  AttachedFileItem,
  ChatMessage,
  ChatSession,
  CompanionSettings,
  CompletionToastData,
  ContextMenuPosition,
  ContextSnippet,
  ExpandDirection,
  ExpandHorizontal,
  GeminiAuthState,
  GeminiCanvasData,
  GeminiCitation,
  GeminiGemItem,
  GeminiModelOption,
  HotkeyBindReport,
  InputSourceKind,
  LightboxState,
  NotebookPastChatItem,
  PromptTemplate,
  ThinkingLevelOption,
  WebWorkspaceItem,
} from "../types";
import {
  buildDisplayQuoteFromSnippets,
  summarizeMarkdownPreview,
} from "../utils/contextFormatter";
import {
  loadSessionsFromIdb,
  markSessionDirty,
  MAX_STORED_SESSIONS,
  scheduleSaveSessionsToIdb,
  sortAndCapSessions,
  stripOldTurnFileDataUrls,
} from "../utils/idbStorage";

const STORAGE_SETTINGS_KEY = "gemini_companion_settings_v2";

export const DEFAULT_MODELS: GeminiModelOption[] = [];
export const DEFAULT_THINKING_LEVELS: ThinkingLevelOption[] = [];

export const DEFAULT_PROMPT_TEMPLATES: PromptTemplate[] = [
  {
    id: "tpl_translate",
    trigger: "translate",
    label: "🌐 中英互译",
    prompt:
      "请将以下内容精准自然地翻译（若为中文则译为地道英文，若为外文则译为流畅中文，保留专业术语与原有格式）：\n\n",
  },
  {
    id: "tpl_explain",
    trigger: "explain",
    label: "💡 深度解释",
    prompt: "请通俗清晰地解释以下内容的核心含义、技术背景与关键细节：\n\n",
  },
  {
    id: "tpl_polish",
    trigger: "polish",
    label: "✨ 润色表达",
    prompt: "请润色并优化以下文本的表达，使其更清晰、地道、专业，并简要说明修改点：\n\n",
  },
  {
    id: "tpl_summary",
    trigger: "summary",
    label: "📝 提炼总结",
    prompt: "请提炼以下内容的核心结论，给出结构化要点总结：\n\n",
  },
  {
    id: "tpl_code",
    trigger: "code",
    label: "🐛 代码审查排错",
    prompt: "请审查以下代码或报错日志，指出根因并提供可直接运行的修复代码：\n\n",
  },
  {
    id: "tpl_latex",
    trigger: "latex",
    label: "∑ 公式转 LaTeX",
    prompt: "请提取并整理其中的数学公式，输出标准 Markdown + LaTeX 源码并附推导说明：\n\n",
  },
];

export const DEFAULT_SETTINGS: CompanionSettings = {
  theme: "light",
  globalSystemPrompt: "",
  starSize: 38,
  starOpacity: 0.96,
  edgeAutoHide: true,
  collapseOnBlur: false,
  autoStart: false,
  selectionPopoverEnabled: true,
  contextAwareSelection: true,
  completionToastEnabled: true,
  wideMode: false,
  customPanelSize: null,
  promptTemplates: DEFAULT_PROMPT_TEMPLATES,
  toggleHotkey: "Alt+Space",
  captureHotkey: "Alt+S",
  selectionHotkey: "Alt+Q",
};

function loadSettings(): CompanionSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      selectionPopoverEnabled:
        typeof parsed.selectionPopoverEnabled === "boolean"
          ? parsed.selectionPopoverEnabled
          : true,
      contextAwareSelection:
        typeof parsed.contextAwareSelection === "boolean"
          ? parsed.contextAwareSelection
          : true,
      completionToastEnabled:
        typeof parsed.completionToastEnabled === "boolean"
          ? parsed.completionToastEnabled
          : true,
      wideMode: typeof parsed.wideMode === "boolean" ? parsed.wideMode : false,
      promptTemplates:
        Array.isArray(parsed.promptTemplates) && parsed.promptTemplates.length > 0
          ? parsed.promptTemplates
          : DEFAULT_PROMPT_TEMPLATES,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function hasMatchingPromptTemplates(
  inputText: string,
  templates?: PromptTemplate[]
): boolean {
  if (!inputText.startsWith("/") || inputText.includes("\n")) return false;
  const list = templates || [];
  if (list.length === 0) return false;
  const query = inputText.slice(1).trim().toLowerCase();
  if (!query) return true;
  return list.some(
    (t) =>
      t.trigger.toLowerCase().includes(query) ||
      t.label.toLowerCase().includes(query)
  );
}

export function hasConflictedHotkeySlot(
  report: HotkeyBindReport | null | undefined
): boolean {
  if (!report) return false;
  return [report.toggle, report.capture, report.selection].some(
    (slot) => slot?.status === "conflict"
  );
}

export interface StreamUpdatePatch {
  markdown?: string;
  thinking?: string;
  model?: string;
  sessionWebUrl?: string;
  generatedImages?: string[];
  citations?: GeminiCitation[];
  canvas?: GeminiCanvasData;
  errorMsg?: string;
}

export interface StartTurnOptions {
  clearComposer?: boolean;
}

export interface RegeneratePayload {
  text: string;
  displayText?: string;
  images: string[];
  files: AttachedFileItem[];
  quotedText: string | null;
}

export interface CompanionState {
  isExpanded: boolean;
  isPinned: boolean;
  expandDirection: ExpandDirection;
  expandHorizontal: ExpandHorizontal;
  dockedSide: string | null;
  starOffset: { x: number; y: number } | null;
  activeDrawer: ActiveDrawer;
  modelMenuOpen: boolean;
  slashMenuOpen: boolean;
  contextMenuOpen: boolean;
  contextMenuPos: ContextMenuPosition | null;
  expandedComposer: boolean;
  focusComposerTick: number;
  lightbox: LightboxState | null;

  // Input & Multimodal Attachments
  inputText: string;
  inputSource: InputSourceKind;
  quotedText: string | null;
  contextSnippets: ContextSnippet[];
  lastSourceHwnd: number | null;
  lastSourceTitle: string | null;
  lastSourceRawSelection: string | null;
  attachedImages: string[];
  attachedFiles: AttachedFileItem[];
  selectedModelBadge: string;
  availableModels: GeminiModelOption[];
  thinkingLevels: ThinkingLevelOption[];
  selectedThinkingLevel: string;
  isTemporaryChat: boolean;

  // Web Sidebar History, Notebooks & Gems
  webChats: WebWorkspaceItem[];
  webNotebooks: WebWorkspaceItem[];
  webGems: GeminiGemItem[];
  activeGemTitle: string | null;
  onNotebookHost: boolean;
  isLoadingWorkspace: boolean;

  // Streaming, ACK & TTS state
  isGenerating: boolean;
  activeRequestId: string | null;
  hasUnreadCompletion: boolean;
  completionToast: CompletionToastData | null;
  isSpeaking: boolean;
  speakingMsgId: string | null;

  // Gemini Web Auth state
  authState: GeminiAuthState;
  loginWindowVisible: boolean;

  // IndexedDB Hydrated Sessions & Settings
  idbHydrated: boolean;
  sessions: ChatSession[];
  currentSessionId: string;
  settings: CompanionSettings;
  hotkeyReport: HotkeyBindReport | null;

  // Actions
  hydrateSessionsFromIdb: () => Promise<void>;
  setExpanded: (expanded: boolean) => void;
  setPinned: (pinned: boolean) => void;
  setLayoutInfo: (
    dir: ExpandDirection,
    horiz: ExpandHorizontal,
    dockedSide: string | null,
    starOffsetX?: number | null,
    starOffsetY?: number | null
  ) => void;
  setActiveDrawer: (drawer: ActiveDrawer) => void;
  setModelMenuOpen: (open: boolean) => void;
  setSlashMenuOpen: (open: boolean) => void;
  setContextMenuOpen: (open: boolean, pos?: ContextMenuPosition | null) => void;
  setExpandedComposer: (expanded: boolean) => void;
  bumpFocusTick: () => void;
  setLightbox: (lb: LightboxState | null) => void;

  setInputText: (text: string, source?: InputSourceKind) => void;
  setQuotedText: (quote: string | null) => void;
  addContextSnippet: (
    snippet: Omit<ContextSnippet, "id"> & { id?: string },
    mode?: "append" | "replace"
  ) => void;
  removeContextSnippet: (id: string) => void;
  clearContextSnippets: () => void;
  setLastSourceTarget: (
    hwnd: number | null,
    title?: string | null,
    rawSelection?: string | null
  ) => void;
  setTemporaryChatLocal: (enabled: boolean) => void;
  dismissCompletionToast: () => void;
  addAttachedImage: (dataUrl: string) => void;
  removeAttachedImage: (index: number) => void;
  addAttachedFile: (file: AttachedFileItem) => void;
  removeAttachedFile: (id: string) => void;
  clearAttachments: () => void;

  setSelectedModelBadge: (badge: string) => void;
  setModelsState: (
    models: GeminiModelOption[],
    activeBadge?: string,
    thinkingLevels?: ThinkingLevelOption[],
    activeThinkingLevel?: string
  ) => void;
  setSelectedThinkingLevel: (level: string) => void;

  setSidebarWorkspace: (
    chats: WebWorkspaceItem[],
    notebooks: WebWorkspaceItem[],
    onNotebookHost: boolean,
    gems?: GeminiGemItem[]
  ) => void;
  setActiveGemTitle: (title: string | null) => void;
  setLoadingWorkspace: (loading: boolean) => void;
  loadWebThreadIntoSession: (
    kind: "chat" | "notebook",
    title: string,
    url: string,
    messages: ChatMessage[],
    pastChats?: NotebookPastChatItem[],
    notebookTitle?: string
  ) => void;
  updateCurrentSessionWebUrl: (url: string) => void;

  setAuthState: (state: GeminiAuthState) => void;
  setLoginWindowVisible: (visible: boolean) => void;
  setSpeakingState: (speaking: boolean, msgId?: string | null) => void;

  startUserTurn: (
    userMsg: ChatMessage,
    requestId: string,
    options?: StartTurnOptions
  ) => void;
  updateAssistantStream: (requestId: string, patch: StreamUpdatePatch) => void;
  finishAssistantStream: (requestId: string, patch?: StreamUpdatePatch) => void;
  stopGeneratingLocal: () => void;

  editUserMessageInComposer: (msgId: string) => void;
  prepareRegenerateTurn: (assistantMsgId?: string) => RegeneratePayload | null;

  createNewSession: () => void;
  switchSession: (sessionId: string) => ChatSession | undefined;
  deleteSession: (sessionId: string) => void;
  renameSession: (sessionId: string, title: string) => void;
  togglePinSession: (sessionId: string) => void;
  updateSettings: (patch: Partial<CompanionSettings>) => void;
  setHotkeyReport: (report: HotkeyBindReport | null) => void;
}

function createEmptySession(model = "Gemini"): ChatSession {
  return {
    id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    title: "新对话",
    kind: "chat",
    messages: [],
    model: model || "Gemini",
    updatedAt: Date.now(),
  };
}

const bootSession = createEmptySession("Gemini");

export const useCompanionStore = create<CompanionState>((set, get) => ({
  isExpanded: false,
  isPinned: false,
  expandDirection: "down",
  expandHorizontal: "left",
  dockedSide: null,
  starOffset: null,
  activeDrawer: "none",
  modelMenuOpen: false,
  slashMenuOpen: false,
  contextMenuOpen: false,
  contextMenuPos: null,
  expandedComposer: false,
  focusComposerTick: 0,
  lightbox: null,

  inputText: "",
  inputSource: "manual",
  quotedText: null,
  contextSnippets: [],
  lastSourceHwnd: null,
  lastSourceTitle: null,
  lastSourceRawSelection: null,
  attachedImages: [],
  attachedFiles: [],
  selectedModelBadge: "Gemini",
  availableModels: DEFAULT_MODELS,
  thinkingLevels: DEFAULT_THINKING_LEVELS,
  selectedThinkingLevel: "",
  isTemporaryChat: false,

  webChats: [],
  webNotebooks: [],
  webGems: [],
  activeGemTitle: null,
  onNotebookHost: false,
  isLoadingWorkspace: false,

  isGenerating: false,
  activeRequestId: null,
  hasUnreadCompletion: false,
  completionToast: null,
  isSpeaking: false,
  speakingMsgId: null,

  authState: {
    ready: false,
    loggedIn: false,
    hasGuestComposer: false,
    currentModel: "",
    isNotebookMode: false,
    isTemporaryChat: false,
    url: "",
  },
  loginWindowVisible: false,

  idbHydrated: false,
  sessions: [bootSession],
  currentSessionId: bootSession.id,
  settings: loadSettings(),
  hotkeyReport: null,

  hydrateSessionsFromIdb: async () => {
    const loaded = await loadSessionsFromIdb();
    set((s) => {
      if (loaded.length === 0) {
        return { idbHydrated: true };
      }
      const inMemActive = s.sessions.filter((x) => x.messages.length > 0);
      const map = new Map<string, ChatSession>();
      for (const item of loaded) {
        const cleanedModel =
          item.model === "4 Hydrogen" && item.messages.length === 0
            ? "Gemini"
            : item.model;
        map.set(item.id, stripOldTurnFileDataUrls({ ...item, model: cleanedModel }));
      }
      for (const item of inMemActive) {
        map.set(item.id, stripOldTurnFileDataUrls(item));
      }
      const merged = sortAndCapSessions(Array.from(map.values()));
      const currentSess = s.sessions.find((x) => x.id === s.currentSessionId);

      // Keep the fresh bootSession active at startup when activeDrawer === "none"
      // instead of silently switching currentSessionId to yesterday's merged[0].
      if (currentSess) {
        if (currentSess.messages.length > 0 && map.has(currentSess.id)) {
          return {
            idbHydrated: true,
            sessions: merged.length > 0 ? merged : [currentSess],
            currentSessionId: currentSess.id,
          };
        }
        if (currentSess.messages.length === 0 && s.activeDrawer === "none") {
          const withFreshBoot = [
            currentSess,
            ...merged.filter((x) => x.id !== currentSess.id),
          ];
          return {
            idbHydrated: true,
            sessions: withFreshBoot,
            currentSessionId: currentSess.id,
          };
        }
      }

      return {
        idbHydrated: true,
        sessions: merged.length > 0 ? merged : [bootSession],
        currentSessionId: merged[0]?.id || s.currentSessionId,
      };
    });
  },

  setExpanded: (expanded) =>
    set((s) => ({
      isExpanded: expanded,
      modelMenuOpen: expanded ? s.modelMenuOpen : false,
      slashMenuOpen: expanded ? s.slashMenuOpen : false,
      contextMenuOpen: false,
      contextMenuPos: null,
      lightbox: expanded ? s.lightbox : null,
      hasUnreadCompletion: expanded ? false : s.hasUnreadCompletion,
      completionToast:
        expanded && s.activeDrawer === "chat" ? null : s.completionToast,
      focusComposerTick: expanded ? s.focusComposerTick + 1 : s.focusComposerTick,
    })),

  setPinned: (pinned) => set({ isPinned: pinned }),

  setLayoutInfo: (
    expandDirection,
    expandHorizontal,
    dockedSide,
    starOffsetX,
    starOffsetY
  ) =>
    set((s) => ({
      expandDirection,
      expandHorizontal,
      dockedSide,
      starOffset:
        typeof starOffsetX === "number" && typeof starOffsetY === "number"
          ? { x: starOffsetX, y: starOffsetY }
          : starOffsetX === null
          ? null
          : s.starOffset,
    })),

  setActiveDrawer: (drawer) =>
    set((s) => ({
      activeDrawer: drawer,
      modelMenuOpen: false,
      slashMenuOpen: false,
      contextMenuOpen: false,
      contextMenuPos: null,
      completionToast: drawer === "chat" ? null : s.completionToast,
    })),

  setModelMenuOpen: (modelMenuOpen) =>
    set({
      modelMenuOpen,
      slashMenuOpen: false,
      contextMenuOpen: false,
      contextMenuPos: null,
    }),

  setSlashMenuOpen: (slashMenuOpen) =>
    set((s) => ({
      slashMenuOpen:
        slashMenuOpen &&
        hasMatchingPromptTemplates(s.inputText, s.settings.promptTemplates),
      modelMenuOpen: false,
      contextMenuOpen: false,
    })),

  setContextMenuOpen: (contextMenuOpen, pos = null) =>
    set((s) => ({
      contextMenuOpen,
      contextMenuPos: contextMenuOpen ? pos : null,
      starOffset: contextMenuOpen ? s.starOffset : null,
      modelMenuOpen: false,
      slashMenuOpen: false,
    })),

  setExpandedComposer: (expandedComposer) => set({ expandedComposer }),

  bumpFocusTick: () => set((s) => ({ focusComposerTick: s.focusComposerTick + 1 })),

  setLightbox: (lightbox) => set({ lightbox }),

  setInputText: (inputText, source) =>
    set((s) => ({
      inputText,
      inputSource: source ?? (inputText ? s.inputSource : "manual"),
      slashMenuOpen: hasMatchingPromptTemplates(
        inputText,
        s.settings.promptTemplates
      ),
    })),

  setQuotedText: (quotedText) =>
    set((s) => {
      if (!quotedText || !quotedText.trim()) {
        return { quotedText: null, contextSnippets: [] };
      }
      const trimmed = quotedText.trim();
      const nextSnippets: ContextSnippet[] =
        s.contextSnippets.length === 1 && s.contextSnippets[0].text.trim() === trimmed
          ? s.contextSnippets
          : [
              {
                id: `snip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                text: trimmed,
                kind: "selection",
              },
            ];
      return {
        quotedText: trimmed,
        contextSnippets: nextSnippets,
      };
    }),

  addContextSnippet: (rawSnippet, mode = "append") =>
    set((s) => {
      const rawUntrimmed = rawSnippet.text || "";
      if (!rawUntrimmed.trim()) return {};
      const entry: ContextSnippet = {
        ...rawSnippet,
        id:
          rawSnippet.id ||
          `snip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text: rawUntrimmed,
        kind: rawSnippet.kind || "selection",
      };

      let nextList: ContextSnippet[];
      if (mode === "replace") {
        nextList = [entry];
      } else {
        const filtered = s.contextSnippets.filter(
          (x) =>
            !(
              x.kind === entry.kind &&
              x.text.trim() === entry.text.trim() &&
              (x.sourceTitle || "") === (entry.sourceTitle || "")
            )
        );
        nextList = [...filtered, entry].slice(-8);
      }

      const hasValidHwnd = Boolean(entry.sourceHwnd && entry.sourceHwnd !== 0);
      const nextHwnd = hasValidHwnd ? entry.sourceHwnd! : s.lastSourceHwnd;
      const nextTitle = hasValidHwnd
        ? entry.sourceTitle || s.lastSourceTitle
        : s.lastSourceTitle;
      const nextRawSel =
        hasValidHwnd && entry.kind !== "window"
          ? rawUntrimmed
          : s.lastSourceRawSelection;

      return {
        contextSnippets: nextList,
        quotedText: buildDisplayQuoteFromSnippets(nextList) || null,
        lastSourceHwnd: nextHwnd,
        lastSourceTitle: nextTitle,
        lastSourceRawSelection: nextRawSel,
      };
    }),

  removeContextSnippet: (id) =>
    set((s) => {
      const nextList = s.contextSnippets.filter((x) => x.id !== id);
      return {
        contextSnippets: nextList,
        quotedText: buildDisplayQuoteFromSnippets(nextList) || null,
      };
    }),

  clearContextSnippets: () =>
    set({
      contextSnippets: [],
      quotedText: null,
    }),

  setLastSourceTarget: (hwnd, title, rawSelection) =>
    set((s) => ({
      lastSourceHwnd: hwnd && hwnd !== 0 ? hwnd : null,
      lastSourceTitle:
        hwnd && hwnd !== 0 ? title ?? s.lastSourceTitle : null,
      lastSourceRawSelection:
        hwnd && hwnd !== 0
          ? rawSelection !== undefined
            ? rawSelection
            : s.lastSourceRawSelection
          : null,
    })),

  setTemporaryChatLocal: (isTemporaryChat) => set({ isTemporaryChat }),

  dismissCompletionToast: () => set({ completionToast: null }),

  addAttachedImage: (dataUrl) =>
    set((s) => ({
      attachedImages: [...s.attachedImages, dataUrl],
    })),

  removeAttachedImage: (index) =>
    set((s) => ({
      attachedImages: s.attachedImages.filter((_, i) => i !== index),
    })),

  addAttachedFile: (file) =>
    set((s) => ({
      attachedFiles: [...s.attachedFiles.filter((f) => f.name !== file.name), file],
    })),

  removeAttachedFile: (id) =>
    set((s) => ({
      attachedFiles: s.attachedFiles.filter((f) => f.id !== id),
    })),

  clearAttachments: () => set({ attachedImages: [], attachedFiles: [] }),

  setSelectedModelBadge: (selectedModelBadge) => set({ selectedModelBadge }),

  setModelsState: (models, activeBadge, thinkingLevels, activeThinkingLevel) =>
    set((s) => ({
      availableModels:
        models.length > 0
          ? models.map((m) => ({ ...m, subtitle: "" }))
          : s.availableModels,
      selectedModelBadge: activeBadge || s.selectedModelBadge,
      thinkingLevels: Array.isArray(thinkingLevels)
        ? thinkingLevels.map((t) => ({ ...t, subtitle: "" }))
        : s.thinkingLevels,
      selectedThinkingLevel:
        activeThinkingLevel !== undefined
          ? activeThinkingLevel
          : Array.isArray(thinkingLevels) && thinkingLevels.length === 0
          ? ""
          : s.selectedThinkingLevel,
    })),

  setSelectedThinkingLevel: (selectedThinkingLevel) => set({ selectedThinkingLevel }),

  setSidebarWorkspace: (webChats, webNotebooks, onNotebookHost, gems) =>
    set((s) => ({
      webChats,
      webNotebooks,
      webGems: gems ?? s.webGems,
      onNotebookHost,
      isLoadingWorkspace: false,
    })),

  setActiveGemTitle: (activeGemTitle) => set({ activeGemTitle }),

  setLoadingWorkspace: (isLoadingWorkspace) => set({ isLoadingWorkspace }),

  loadWebThreadIntoSession: (kind, title, url, messages, pastChats, notebookTitle) =>
    set((s) => {
      const cleanUrl = (url || "").trim();
      const isGenericEntryUrl =
        !cleanUrl ||
        /\/app\/?([?#].*)?$/i.test(cleanUrl) ||
        (messages.length === 0 && /\/gems?(\/[^/?#]+)?\/?([?#].*)?$/i.test(cleanUrl));

      const existing = !isGenericEntryUrl
        ? s.sessions.find((x) => Boolean(x.webUrl) && x.webUrl === cleanUrl)
        : s.sessions.find(
            (x) =>
              x.id === s.currentSessionId &&
              x.messages.length === 0 &&
              (Boolean(s.activeGemTitle) || kind === "notebook")
          );

      let nextSessions: ChatSession[];
      let targetId: string;

      if (existing) {
        targetId = existing.id;
        const preserveLocalTitle =
          kind === "chat" && Boolean(existing.customTitle) && Boolean(existing.title);
        nextSessions = s.sessions.map((x) =>
          x.id === existing.id
            ? stripOldTurnFileDataUrls({
                ...x,
                title: preserveLocalTitle ? x.title : title || x.title,
                kind,
                notebookTitle: notebookTitle ?? x.notebookTitle,
                webUrl: cleanUrl || x.webUrl,
                messages,
                pastChats: pastChats ?? x.pastChats,
                model: s.selectedModelBadge || x.model || "Gemini",
                updatedAt: Date.now(),
              })
            : x
        );
      } else {
        const newSess: ChatSession = stripOldTurnFileDataUrls({
          id: `web_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          kind,
          notebookTitle,
          webUrl: cleanUrl,
          messages,
          pastChats,
          model: s.selectedModelBadge || "Gemini",
          updatedAt: Date.now(),
        });
        targetId = newSess.id;
        nextSessions = sortAndCapSessions([newSess, ...s.sessions]).slice(
          0,
          MAX_STORED_SESSIONS
        );
      }

      scheduleSaveSessionsToIdb(nextSessions, { dirtyIds: [targetId] });
      return {
        sessions: nextSessions,
        currentSessionId: targetId,
        activeDrawer: "chat",
        isLoadingWorkspace: false,
      };
    }),

  updateCurrentSessionWebUrl: (url) =>
    set((s) => {
      if (!url) return {};
      const updated = s.sessions.map((sess) =>
        sess.id === s.currentSessionId ? { ...sess, webUrl: url } : sess
      );
      scheduleSaveSessionsToIdb(updated, { dirtyIds: [s.currentSessionId] });
      return { sessions: updated };
    }),

  setAuthState: (authState) =>
    set((s) => {
      let nextBadge = authState.currentModel || s.selectedModelBadge;
      if (
        nextBadge &&
        /^[A-Za-z]+$/.test(nextBadge.trim()) &&
        !/^auto$/i.test(nextBadge.trim())
      ) {
        const lower = nextBadge.trim().toLowerCase();
        const matched = s.availableModels.find((m) =>
          m.badge.toLowerCase().endsWith(` ${lower}`)
        );
        if (matched) {
          nextBadge = matched.badge;
        } else if (s.selectedModelBadge.toLowerCase().endsWith(` ${lower}`)) {
          nextBadge = s.selectedModelBadge;
        }
      }
      return {
        authState,
        selectedModelBadge: nextBadge,
        isTemporaryChat: Boolean(authState.isTemporaryChat),
      };
    }),

  setLoginWindowVisible: (loginWindowVisible) => set({ loginWindowVisible }),

  setSpeakingState: (isSpeaking, msgId) =>
    set((s) => ({
      isSpeaking,
      speakingMsgId: isSpeaking ? (msgId !== undefined ? msgId : s.speakingMsgId) : null,
    })),

  startUserTurn: (userMsg, requestId, options) =>
    set((s) => {
      const clearComposer = options?.clearComposer ?? true;
      const resolvedModel = s.authState.isNotebookMode
        ? "Notebook"
        : s.activeGemTitle || s.selectedModelBadge || "Gemini";

      const assistantPlaceholder: ChatMessage = {
        id: `ast_${requestId}`,
        role: "assistant",
        content: "",
        thinking: "",
        model: resolvedModel,
        createdAt: Date.now(),
      };

      const fallbackTitle =
        userMsg.content ||
        userMsg.rawPrompt ||
        (userMsg.files && userMsg.files.length > 0
          ? `文件: ${userMsg.files[0].name}`
          : "截图提问");

      const updatedSessions = s.sessions.map((sess) => {
        if (sess.id !== s.currentSessionId) return sess;
        const autoTitle =
          sess.messages.length === 0 && sess.title === "新对话" && !sess.customTitle
            ? fallbackTitle.replace(/\s+/g, " ").slice(0, 28)
            : sess.title;
        return stripOldTurnFileDataUrls({
          ...sess,
          title: autoTitle,
          gemTitle: s.activeGemTitle || sess.gemTitle,
          model: resolvedModel || sess.model,
          updatedAt: Date.now(),
          messages: [...sess.messages, userMsg, assistantPlaceholder],
        });
      });

      scheduleSaveSessionsToIdb(updatedSessions, {
        dirtyIds: [s.currentSessionId],
      });

      return {
        sessions: updatedSessions,
        isGenerating: true,
        activeRequestId: requestId,
        activeDrawer: "chat",
        modelMenuOpen: false,
        slashMenuOpen: clearComposer ? false : s.slashMenuOpen,
        expandedComposer: clearComposer ? false : s.expandedComposer,
        inputText: clearComposer ? "" : s.inputText,
        inputSource: clearComposer ? "manual" : s.inputSource,
        quotedText: clearComposer ? null : s.quotedText,
        contextSnippets: clearComposer ? [] : s.contextSnippets,
        completionToast: null,
        attachedImages: clearComposer ? [] : s.attachedImages,
        attachedFiles: clearComposer ? [] : s.attachedFiles,
      };
    }),

  updateAssistantStream: (requestId, patch) =>
    set((s) => {
      const targetId = `ast_${requestId}`;
      const updated = s.sessions.map((sess) => {
        if (!sess.messages.some((m) => m.id === targetId)) return sess;
        markSessionDirty(sess.id);
        return {
          ...sess,
          webUrl: patch.sessionWebUrl || sess.webUrl,
          model: patch.model || sess.model,
          updatedAt: Date.now(),
          messages: sess.messages.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  content: patch.markdown || m.content,
                  thinking: patch.thinking ?? m.thinking,
                  model: patch.model || m.model,
                  generatedImages: patch.generatedImages ?? m.generatedImages,
                  citations: patch.citations ?? m.citations,
                  canvas: patch.canvas ?? m.canvas,
                }
              : m
          ),
        };
      });
      return { sessions: updated };
    }),

  finishAssistantStream: (requestId, patch = {}) =>
    set((s) => {
      const targetId = `ast_${requestId}`;
      const dirtyIds: string[] = [];
      const updated = s.sessions.map((sess) => {
        if (!sess.messages.some((m) => m.id === targetId)) return sess;
        dirtyIds.push(sess.id);
        return {
          ...sess,
          webUrl: patch.sessionWebUrl || sess.webUrl,
          model: patch.model || sess.model,
          updatedAt: Date.now(),
          messages: sess.messages.map((m) => {
            if (m.id !== targetId) return m;
            const nextGenImgs = patch.generatedImages ?? m.generatedImages;
            const nextCanvas = patch.canvas ?? m.canvas;
            const hasRichMedia =
              (nextGenImgs && nextGenImgs.length > 0) || Boolean(nextCanvas);
            const finalContent =
              patch.errorMsg ||
              patch.markdown ||
              m.content ||
              (hasRichMedia ? "" : "*(空回复)*");
            return {
              ...m,
              content: finalContent,
              thinking: patch.thinking ?? m.thinking,
              model: patch.model || m.model,
              generatedImages: nextGenImgs,
              citations: patch.citations ?? m.citations,
              canvas: nextCanvas,
              isError: Boolean(patch.errorMsg),
            };
          }),
        };
      });

      scheduleSaveSessionsToIdb(updated, { immediate: true, dirtyIds });

      const isActiveReq = !s.activeRequestId || s.activeRequestId === requestId;
      let nextToast = s.completionToast;
      if (
        isActiveReq &&
        !patch.errorMsg &&
        s.settings.completionToastEnabled !== false &&
        (!s.isExpanded || s.activeDrawer !== "chat")
      ) {
        const finishedContent =
          patch.markdown ||
          updated
            .flatMap((sess) => sess.messages)
            .find((m) => m.id === targetId)?.content ||
          "";
        if (finishedContent.trim()) {
          nextToast = {
            id: requestId,
            preview: summarizeMarkdownPreview(finishedContent, 88),
            fullContent: finishedContent,
            model: patch.model || s.selectedModelBadge || "Gemini",
            createdAt: Date.now(),
          };
        }
      }
      return {
        sessions: updated,
        isGenerating: isActiveReq ? false : s.isGenerating,
        activeRequestId: isActiveReq ? null : s.activeRequestId,
        hasUnreadCompletion: isActiveReq ? !s.isExpanded : s.hasUnreadCompletion,
        completionToast: nextToast,
      };
    }),

  stopGeneratingLocal: () =>
    set((s) => {
      if (!s.isGenerating && !s.activeRequestId) {
        return {};
      }
      const targetId = s.activeRequestId ? `ast_${s.activeRequestId}` : null;
      const dirtyIds: string[] = [];
      const updated = targetId
        ? s.sessions.map((sess) => {
            if (!sess.messages.some((m) => m.id === targetId)) return sess;
            dirtyIds.push(sess.id);
            return {
              ...sess,
              updatedAt: Date.now(),
              messages: sess.messages.map((m) => {
                if (m.id !== targetId) return m;
                const hasRichMedia =
                  (m.generatedImages && m.generatedImages.length > 0) ||
                  Boolean(m.canvas);
                return {
                  ...m,
                  content: m.content || (hasRichMedia ? "" : "*(已停止生成)*"),
                };
              }),
            };
          })
        : s.sessions;

      scheduleSaveSessionsToIdb(updated, { immediate: true, dirtyIds });
      return {
        sessions: updated,
        isGenerating: false,
        activeRequestId: null,
      };
    }),

  editUserMessageInComposer: (msgId) =>
    set((s) => {
      const sess = s.sessions.find((x) => x.id === s.currentSessionId);
      if (!sess) return {};
      const idx = sess.messages.findIndex((m) => m.id === msgId && m.role === "user");
      if (idx === -1) return {};
      const targetMsg = sess.messages[idx];
      const truncated = sess.messages.slice(0, idx);
      const resetToEmptyRoot = idx === 0;

      if (resetToEmptyRoot) {
        invoke("gemini_new_chat").catch(() => {});
      }

      const updated = s.sessions.map((x) =>
        x.id === sess.id
          ? {
              ...x,
              webUrl: resetToEmptyRoot ? undefined : x.webUrl,
              messages: truncated,
              updatedAt: Date.now(),
            }
          : x
      );
      scheduleSaveSessionsToIdb(updated, {
        immediate: true,
        dirtyIds: [sess.id],
      });

      const restoredText = targetMsg.rawPrompt || targetMsg.content || "";
      const restoredFiles = targetMsg.files
        ? targetMsg.files.filter((f) => Boolean(f.dataUrl))
        : [];

      return {
        sessions: updated,
        inputText: restoredText,
        inputSource: "manual",
        slashMenuOpen: hasMatchingPromptTemplates(
          restoredText,
          s.settings.promptTemplates
        ),
        quotedText: targetMsg.quotedText || null,
        contextSnippets: targetMsg.quotedText
          ? [
              {
                id: `snip_${Date.now()}`,
                text: targetMsg.quotedText,
                kind: "selection",
              },
            ]
          : [],
        attachedImages: targetMsg.images ? [...targetMsg.images] : [],
        attachedFiles: restoredFiles,
        focusComposerTick: s.focusComposerTick + 1,
      };
    }),

  prepareRegenerateTurn: (assistantMsgId) => {
    const s = get();
    const sess = s.sessions.find((x) => x.id === s.currentSessionId);
    if (!sess || sess.messages.length === 0) return null;

    let astIdx = -1;
    if (assistantMsgId) {
      astIdx = sess.messages.findIndex((m) => m.id === assistantMsgId);
    } else {
      for (let i = sess.messages.length - 1; i >= 0; i--) {
        if (sess.messages[i].role === "assistant") {
          astIdx = i;
          break;
        }
      }
    }
    if (astIdx === -1) return null;

    let userIdx = -1;
    for (let i = astIdx - 1; i >= 0; i--) {
      if (sess.messages[i].role === "user") {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return null;

    const userMsg = sess.messages[userIdx];
    const effectiveRaw = userMsg.rawPrompt || userMsg.content || "";
    const payload: RegeneratePayload = {
      text: effectiveRaw,
      displayText:
        userMsg.rawPrompt && userMsg.content && userMsg.content !== userMsg.rawPrompt
          ? userMsg.content
          : undefined,
      images: userMsg.images ? [...userMsg.images] : [],
      files: userMsg.files ? userMsg.files.filter((f) => Boolean(f.dataUrl)) : [],
      quotedText: userMsg.quotedText || null,
    };

    const truncated = sess.messages.slice(0, userIdx);
    const clearWebUrl = userIdx === 0 && sess.kind !== "notebook";
    const updated = s.sessions.map((x) =>
      x.id === sess.id
        ? {
            ...x,
            webUrl: clearWebUrl ? undefined : x.webUrl,
            messages: truncated,
            updatedAt: Date.now(),
          }
        : x
    );
    scheduleSaveSessionsToIdb(updated, {
      immediate: true,
      dirtyIds: [sess.id],
    });
    set({ sessions: updated });
    return payload;
  },

  createNewSession: () =>
    set((s) => {
      const fresh = createEmptySession(s.selectedModelBadge || "Gemini");
      const kept = s.sessions.filter(
        (x) => x.messages.length > 0 || x.pinned || Boolean(x.webUrl)
      );
      const next = [fresh, ...kept];
      scheduleSaveSessionsToIdb(next);
      return {
        sessions: next,
        currentSessionId: fresh.id,
        activeGemTitle: null,
        activeDrawer: "none",
        quotedText: null,
        contextSnippets: [],
        focusComposerTick: s.focusComposerTick + 1,
      };
    }),

  switchSession: (sessionId) => {
    const target = get().sessions.find((x) => x.id === sessionId);
    set((s) => ({
      currentSessionId: sessionId,
      activeGemTitle: target?.gemTitle || null,
      activeDrawer: "chat",
      focusComposerTick: s.focusComposerTick + 1,
    }));
    return target;
  },

  deleteSession: (sessionId) =>
    set((s) => {
      const filtered = s.sessions.filter((x) => x.id !== sessionId);
      if (filtered.length === 0) {
        const fresh = createEmptySession(s.selectedModelBadge || "Gemini");
        scheduleSaveSessionsToIdb([fresh], {
          immediate: true,
          deletedIds: [sessionId],
        });
        return {
          sessions: [fresh],
          currentSessionId: fresh.id,
          activeDrawer: "none",
        };
      }
      const nextCurrent =
        s.currentSessionId === sessionId ? filtered[0].id : s.currentSessionId;
      scheduleSaveSessionsToIdb(filtered, {
        immediate: true,
        deletedIds: [sessionId],
      });
      return {
        sessions: filtered,
        currentSessionId: nextCurrent,
      };
    }),

  renameSession: (sessionId, title) =>
    set((s) => {
      const trimmed = title.trim();
      if (!trimmed) return {};
      const updated = s.sessions.map((x) =>
        x.id === sessionId
          ? { ...x, title: trimmed, customTitle: true, updatedAt: Date.now() }
          : x
      );
      scheduleSaveSessionsToIdb(updated, {
        immediate: true,
        dirtyIds: [sessionId],
      });
      return { sessions: updated };
    }),

  togglePinSession: (sessionId) =>
    set((s) => {
      const updated = sortAndCapSessions(
        s.sessions.map((x) =>
          x.id === sessionId ? { ...x, pinned: !x.pinned } : x
        )
      );
      scheduleSaveSessionsToIdb(updated, {
        immediate: true,
        dirtyIds: [sessionId],
      });
      return { sessions: updated };
    }),

  updateSettings: (patch) =>
    set((s) => {
      const merged = { ...s.settings, ...patch };
      try {
        localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(merged));
      } catch {
        // ignore
      }
      return {
        settings: merged,
        slashMenuOpen: s.slashMenuOpen
          ? hasMatchingPromptTemplates(s.inputText, merged.promptTemplates)
          : false,
      };
    }),

  setHotkeyReport: (hotkeyReport) => set({ hotkeyReport }),
}));

export function cancelActiveGenerationIfRunning(): void {
  const st = useCompanionStore.getState();
  if (!st.isGenerating && !st.activeRequestId) return;
  invoke("gemini_stop_generation").catch(() => {});
  invoke("set_gemini_generating_state", { generating: false }).catch(() => {});
  st.stopGeneratingLocal();
}

const EXT_MIME_MAP: Record<string, string> = {
  pdf: "application/pdf",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  log: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/plain",
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  jsx: "text/javascript",
  ts: "text/plain",
  tsx: "text/plain",
  py: "text/x-python",
  rs: "text/plain",
  go: "text/plain",
  java: "text/plain",
  c: "text/plain",
  cpp: "text/plain",
  h: "text/plain",
  cs: "text/plain",
  sql: "text/plain",
  sh: "text/plain",
  ps1: "text/plain",
  bat: "text/plain",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function inferMimeType(filename: string, browserMime?: string): string {
  if (browserMime && browserMime.trim()) return browserMime;
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return EXT_MIME_MAP[ext] || "application/octet-stream";
}

export async function ingestFilesIntoStore(fileList: FileList | File[]): Promise<number> {
  const files = Array.from(fileList);
  let count = 0;

  for (const file of files) {
    if (file.size > 25 * 1024 * 1024) {
      continue; // Guard >25MB single file
    }
    const mimeType = inferMimeType(file.name, file.type);
    const dataUrl = await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (!dataUrl) continue;

    const st = useCompanionStore.getState();
    if (mimeType.startsWith("image/")) {
      st.addAttachedImage(dataUrl);
    } else {
      st.addAttachedFile({
        id: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        mimeType,
        dataUrl,
        size: file.size,
      });
    }
    count++;
  }

  if (count > 0) {
    useCompanionStore.getState().bumpFocusTick();
  }
  return count;
}
