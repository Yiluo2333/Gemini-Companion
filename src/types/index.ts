export type ThemeMode = "light" | "dark" | "system";
export type ExpandDirection = "down" | "up";
export type ExpandHorizontal = "left" | "right";
export type ActiveDrawer = "none" | "chat" | "history" | "settings";
export type InputSourceKind = "manual" | "selection";

export interface GeminiModelOption {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  locked?: boolean;
  selected?: boolean;
}

export interface ThinkingLevelOption {
  id: string;
  title: string;
  subtitle: string;
  selected?: boolean;
}

export interface GeminiModelsStatePayload {
  models: GeminiModelOption[];
  activeBadge?: string;
  thinkingLevels?: ThinkingLevelOption[];
  activeThinkingLevel?: string;
}

export interface WebWorkspaceItem {
  id: string;
  domKey?: string;
  title: string;
  subtitle?: string;
  href?: string;
  kind: "chat" | "notebook";
  active?: boolean;
  action?: string;
}

export interface GeminiGemItem {
  id: string;
  domKey?: string;
  title: string;
  subtitle?: string;
  href?: string;
  active?: boolean;
}

export interface GeminiSidebarPayload {
  onNotebookHost: boolean;
  notebooks: WebWorkspaceItem[];
  chats: WebWorkspaceItem[];
  gems?: GeminiGemItem[];
}

export interface NotebookPastChatItem {
  id: string;
  domKey: string;
  title: string;
  date?: string;
  href?: string;
}

export interface GeminiThreadLoadedPayload {
  kind: "chat" | "notebook";
  title: string;
  notebookTitle?: string;
  url: string;
  messages: ChatMessage[];
  pastChats?: NotebookPastChatItem[];
}

export interface AttachedFileItem {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  size?: number;
}

export interface GeminiCitation {
  index?: number;
  title: string;
  url?: string;
  snippet?: string;
}

export interface GeminiCanvasData {
  title: string;
  content: string;
  language?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  rawPrompt?: string;
  thinking?: string;
  images?: string[];
  files?: AttachedFileItem[];
  quotedText?: string;
  generatedImages?: string[];
  citations?: GeminiCitation[];
  canvas?: GeminiCanvasData;
  model?: string;
  createdAt: number;
  isError?: boolean;
}

export interface ChatSession {
  id: string;
  title: string;
  customTitle?: boolean;
  kind?: "chat" | "notebook";
  notebookTitle?: string;
  notebookDomKey?: string;
  gemTitle?: string;
  webUrl?: string;
  pinned?: boolean;
  messages: ChatMessage[];
  pastChats?: NotebookPastChatItem[];
  model: string;
  updatedAt: number;
}

export interface PromptTemplate {
  id: string;
  trigger: string; // e.g. "translate" -> "/translate"
  label: string;
  prompt: string;
}

export interface CustomPanelSize {
  width: number;
  height: number;
}

export interface CompanionSettings {
  theme: ThemeMode;
  globalSystemPrompt: string;
  starSize: number; // 28 - 56 px
  starOpacity: number; // 0.45 - 1.0
  edgeAutoHide: boolean;
  collapseOnBlur: boolean;
  autoStart: boolean;
  selectionPopoverEnabled: boolean;
  contextAwareSelection: boolean;
  completionToastEnabled: boolean;
  wideMode: boolean;
  customPanelSize?: CustomPanelSize | null;
  promptTemplates: PromptTemplate[];
  toggleHotkey: string;
  captureHotkey: string;
  selectionHotkey: string;
}

export type HotkeyStatusKind = "ok" | "conflict" | "disabled";

export interface HotkeySlotStatus {
  shortcut: string;
  status: HotkeyStatusKind;
  message?: string | null;
}

export interface HotkeyBindReport {
  toggle: HotkeySlotStatus;
  capture: HotkeySlotStatus;
  selection: HotkeySlotStatus;
}

export interface GeminiAuthState {
  ready: boolean;
  loggedIn: boolean;
  hasGuestComposer: boolean;
  currentModel: string;
  isNotebookMode?: boolean;
  isTemporaryChat?: boolean;
  url: string;
}

export interface GeminiStreamEvent {
  requestId: string;
  type: "started" | "delta" | "done" | "error" | "auth-required";
  markdown?: string;
  thinking?: string;
  message?: string;
  currentModel?: string;
  sessionWebUrl?: string;
  generatedImages?: string[];
  citations?: GeminiCitation[];
  canvas?: GeminiCanvasData;
}

export interface GeminiTtsStatePayload {
  speaking: boolean;
}

export interface RichSelectionPayload {
  text: string;
  prefixContext?: string;
  suffixContext?: string;
  surroundingContext?: string;
  sourceTitle?: string;
  sourceProcess?: string;
  sourceHwnd?: number;
}

export interface ContextSnippet extends RichSelectionPayload {
  id: string;
  kind?: "selection" | "window";
}

export interface ActiveWindowCaptureResult {
  hwnd: number;
  title: string;
  processName?: string;
  visibleText?: string;
  screenshotDataUrl?: string;
}

export interface CompletionToastData {
  id: string;
  preview: string;
  fullContent: string;
  model?: string;
  createdAt: number;
}

export interface SelectionActionPayload extends RichSelectionPayload {
  action: string;
}

export interface LightboxState {
  src: string;
  title?: string;
}

export interface ContextMenuPosition {
  x: number;
  y: number;
  subSide: "left" | "right";
}
