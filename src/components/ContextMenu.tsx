import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import {
  BookOpen,
  Camera,
  Check,
  ChevronRight,
  ExternalLink,
  EyeOff,
  Gem,
  Ghost,
  Lock,
  Magnet,
  Maximize2,
  Minimize2,
  Moon,
  Pin,
  Plus,
  Power,
  Settings,
  Sparkles,
  Sun,
  Zap,
} from "lucide-react";
import {
  cancelActiveGenerationIfRunning,
  useCompanionStore,
} from "../store/useCompanionStore";
import { GeminiGemItem, GeminiModelOption, WebWorkspaceItem } from "../types";
import { isSameModel } from "../utils/modelName";

interface ContextMenuProps {
  onClose: () => void;
  onStartScreenshot: () => void;
  onQuickPasteAsk: () => void;
  subSideOverride?: "left" | "right";
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  onClose,
  onStartScreenshot,
  onQuickPasteAsk,
  subSideOverride,
}) => {
  const {
    isExpanded,
    isPinned,
    setPinned,
    setExpanded,
    setActiveDrawer,
    createNewSession,
    webNotebooks,
    webGems,
    activeGemTitle,
    setActiveGemTitle,
    availableModels,
    selectedModelBadge,
    setSelectedModelBadge,
    thinkingLevels,
    selectedThinkingLevel,
    setSelectedThinkingLevel,
    theme,
    wideMode,
    edgeAutoHide,
    captureHotkey,
    toggleHotkey,
    updateSettings,
    loginWindowVisible,
    expandHorizontal,
    setLoadingWorkspace,
    isTemporaryChat,
    setTemporaryChatLocal,
    isNotebookMode,
  } = useCompanionStore(
    useShallow((s) => ({
      isExpanded: s.isExpanded,
      isPinned: s.isPinned,
      setPinned: s.setPinned,
      setExpanded: s.setExpanded,
      setActiveDrawer: s.setActiveDrawer,
      createNewSession: s.createNewSession,
      webNotebooks: s.webNotebooks,
      webGems: s.webGems,
      activeGemTitle: s.activeGemTitle,
      setActiveGemTitle: s.setActiveGemTitle,
      availableModels: s.availableModels,
      selectedModelBadge: s.selectedModelBadge,
      setSelectedModelBadge: s.setSelectedModelBadge,
      thinkingLevels: s.thinkingLevels,
      selectedThinkingLevel: s.selectedThinkingLevel,
      setSelectedThinkingLevel: s.setSelectedThinkingLevel,
      theme: s.settings.theme,
      wideMode: s.settings.wideMode,
      edgeAutoHide: s.settings.edgeAutoHide,
      captureHotkey: s.settings.captureHotkey,
      toggleHotkey: s.settings.toggleHotkey,
      updateSettings: s.updateSettings,
      loginWindowVisible: s.loginWindowVisible,
      expandHorizontal: s.expandHorizontal,
      setLoadingWorkspace: s.setLoadingWorkspace,
      isTemporaryChat: s.isTemporaryChat,
      setTemporaryChatLocal: s.setTemporaryChatLocal,
      isNotebookMode: Boolean(s.authState.isNotebookMode),
    }))
  );

  const [subMenu, setSubMenu] = useState<"none" | "notebooks" | "gems" | "models">(
    "none"
  );
  const [subAnchorTop, setSubAnchorTop] = useState<number>(0);
  const [clampedSubTop, setClampedSubTop] = useState<number>(0);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const subCardRef = useRef<HTMLDivElement | null>(null);
  const closeSubTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastDiscoverAtRef = useRef<number>(0);
  const lastSidebarSyncAtRef = useRef<number>(0);

  const discoverModelsOnDemand = () => {
    const now = Date.now();
    if (availableModels.length === 0 || now - lastDiscoverAtRef.current > 1200) {
      lastDiscoverAtRef.current = now;
      invoke("gemini_discover_models").catch(() => {});
    }
  };

  const syncSidebarOnDemand = () => {
    const now = Date.now();
    if (now - lastSidebarSyncAtRef.current > 2500) {
      lastSidebarSyncAtRef.current = now;
      invoke("gemini_sync_sidebar").catch(() => {});
    }
  };

  const clearSubCloseTimer = () => {
    if (closeSubTimerRef.current) {
      clearTimeout(closeSubTimerRef.current);
      closeSubTimerRef.current = null;
    }
  };

  const scheduleCloseSubMenu = () => {
    clearSubCloseTimer();
    closeSubTimerRef.current = setTimeout(() => {
      setSubMenu("none");
    }, 95);
  };

  const openSubAtButton = (
    kind: "notebooks" | "gems" | "models",
    btnEl: HTMLElement
  ) => {
    clearSubCloseTimer();
    if (kind === "notebooks" || kind === "gems") {
      syncSidebarOnDemand();
    } else if (kind === "models") {
      discoverModelsOnDemand();
    }
    const topOffset = Math.max(0, btnEl.offsetTop - 5);
    setSubAnchorTop(topOffset);
    setClampedSubTop(topOffset);
    setSubMenu(kind);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearSubCloseTimer();
    };
  }, [onClose]);

  useLayoutEffect(() => {
    if (subMenu === "none" || !cardRef.current || !subCardRef.current) return;
    const cardRect = cardRef.current.getBoundingClientRect();
    const subHeight = subCardRef.current.offsetHeight;
    const viewportH = window.innerHeight || 432;
    const minTop = -cardRect.top + 8;
    const maxTop = viewportH - 10 - cardRect.top - subHeight;
    const nextTop = Math.max(minTop, Math.min(subAnchorTop, maxTop));
    setClampedSubTop(Math.round(nextTop));
  }, [
    subMenu,
    subAnchorTop,
    webNotebooks.length,
    webGems.length,
    availableModels.length,
    thinkingLevels.length,
  ]);

  const isDark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  const handleNewChat = () => {
    onClose();
    cancelActiveGenerationIfRunning();
    createNewSession();
    setExpanded(true);
    invoke("gemini_new_chat").catch(() => {});
  };

  const handleToggleTemporaryChat = () => {
    const next = !isTemporaryChat;
    onClose();
    cancelActiveGenerationIfRunning();
    setTemporaryChatLocal(next);
    createNewSession();
    setExpanded(true);
    invoke("gemini_set_temporary_chat", { enabled: next }).catch(() => {});
  };

  const handleOpenNotebook = (nb: WebWorkspaceItem) => {
    onClose();
    cancelActiveGenerationIfRunning();
    setExpanded(true);
    setLoadingWorkspace(true);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify(nb),
    }).catch(() => setLoadingWorkspace(false));
  };

  const handleOpenGem = (gem: GeminiGemItem) => {
    onClose();
    cancelActiveGenerationIfRunning();
    createNewSession();
    setActiveGemTitle(gem.title);
    setExpanded(true);
    setActiveDrawer("chat");
    setLoadingWorkspace(true);
    invoke("gemini_open_gem", {
      gemJson: JSON.stringify(gem),
    })
      .catch(() => {})
      .finally(() => {
        setTimeout(() => setLoadingWorkspace(false), 1200);
      });
  };

  const handleSelectModel = (opt: GeminiModelOption) => {
    if (opt.locked) return;
    setSelectedModelBadge(opt.badge);
    invoke("gemini_switch_model", { modelTarget: opt.id }).catch(() => {});
    onClose();
  };

  const handleSelectThinking = (lvl: string) => {
    setSelectedThinkingLevel(lvl);
    invoke("gemini_set_thinking_level", { level: lvl }).catch(() => {});
  };

  const handleToggleEdgeHide = async () => {
    const next = !edgeAutoHide;
    updateSettings({ edgeAutoHide: next });
    onClose();
    if (!isExpanded) {
      setTimeout(() => {
        invoke("snap_star_to_edge", { edgeAutoHide: next }).catch(() => {});
      }, 60);
    }
  };

  const handleToggleWideMode = () => {
    const next = !wideMode;
    updateSettings({ wideMode: next, customPanelSize: null });
    onClose();
    if (!isExpanded) {
      setExpanded(true);
      setActiveDrawer("chat");
    }
  };

  const handleToggleTheme = () => {
    updateSettings({ theme: isDark ? "light" : "dark" });
    onClose();
  };

  const handleHideToTray = () => {
    onClose();
    setTimeout(() => {
      invoke("hide_companion_to_tray").catch(() => {});
    }, 40);
  };

  const handleOpenSettings = () => {
    onClose();
    setExpanded(true);
    setActiveDrawer("settings");
  };

  const handleToggleWebWindow = () => {
    onClose();
    invoke("gemini_set_login_window_visible", {
      visible: !loginWindowVisible,
    }).catch(() => {});
  };

  const handleQuit = () => {
    invoke("quit_application").catch(() => {});
  };

  const openSubOnLeft = subSideOverride
    ? subSideOverride === "left"
    : expandHorizontal === "left";

  return (
    <div
      className={`ctx-menu-wrapper ${openSubOnLeft ? "sub-left" : "sub-right"}`}
      data-no-drag="true"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="ctx-menu-card" ref={cardRef}>
        {/* 分组 1：极速动作 */}
        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={() => {
            onClose();
            onStartScreenshot();
          }}
        >
          <span className="ctx-item-left">
            <Camera size={13} />
            <span>区域截图提问</span>
          </span>
          <span className="ctx-kbd">{captureHotkey}</span>
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={() => {
            onClose();
            onQuickPasteAsk();
          }}
        >
          <span className="ctx-item-left">
            <Zap size={13} />
            <span>粘贴剪贴板直接问</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleNewChat}
        >
          <span className="ctx-item-left">
            <Plus size={13} />
            <span>发起新对话</span>
          </span>
          <span className="ctx-kbd">Ctrl+N</span>
        </button>

        {!isNotebookMode && (
          <button
            type="button"
            className={`ctx-item ${isTemporaryChat ? "active" : ""}`}
            onMouseEnter={scheduleCloseSubMenu}
            onClick={handleToggleTemporaryChat}
          >
            <span className="ctx-item-left">
              <Ghost size={13} />
              <span>{isTemporaryChat ? "退出临时无痕对话" : "开启临时无痕对话"}</span>
            </span>
            {isTemporaryChat && <Check size={12.5} color="var(--md-primary)" />}
          </button>
        )}

        <div className="ctx-divider" />

        {/* 分组 2：Notebook、Gems 与模型二级快切 */}
        <button
          type="button"
          className={`ctx-item ${subMenu === "notebooks" ? "active" : ""}`}
          onMouseEnter={(e) => openSubAtButton("notebooks", e.currentTarget)}
          onClick={(e) =>
            subMenu === "notebooks"
              ? setSubMenu("none")
              : openSubAtButton("notebooks", e.currentTarget)
          }
        >
          <span className="ctx-item-left">
            <BookOpen size={13} />
            <span>最近 Notebook</span>
          </span>
          <ChevronRight size={12} style={{ flexShrink: 0 }} />
        </button>

        <button
          type="button"
          className={`ctx-item ${subMenu === "gems" ? "active" : ""}`}
          onMouseEnter={(e) => openSubAtButton("gems", e.currentTarget)}
          onClick={(e) =>
            subMenu === "gems"
              ? setSubMenu("none")
              : openSubAtButton("gems", e.currentTarget)
          }
        >
          <span className="ctx-item-left">
            <Gem size={13} />
            <span>Gems 角色</span>
          </span>
          <ChevronRight size={12} style={{ flexShrink: 0 }} />
        </button>

        <button
          type="button"
          className={`ctx-item ${subMenu === "models" ? "active" : ""}`}
          onMouseEnter={(e) => openSubAtButton("models", e.currentTarget)}
          onClick={(e) => {
            if (subMenu === "models") {
              setSubMenu("none");
            } else {
              openSubAtButton("models", e.currentTarget);
            }
          }}
        >
          <span className="ctx-item-left">
            <Sparkles size={13} />
            <span>
              模型 ({selectedModelBadge || "Gemini"})
            </span>
          </span>
          <ChevronRight size={12} style={{ flexShrink: 0 }} />
        </button>

        <div className="ctx-divider" />

        {/* 分组 3：窗口与外观控制 */}
        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={() => {
            setPinned(!isPinned);
            onClose();
          }}
        >
          <span className="ctx-item-left">
            <Pin size={13} />
            <span>钉住窗口常驻</span>
          </span>
          {isPinned && <Check size={12} color="var(--md-primary)" />}
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleToggleWideMode}
        >
          <span className="ctx-item-left">
            {wideMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            <span>{wideMode ? "切回紧凑视图" : "切换宽屏阅读"}</span>
          </span>
          {wideMode && <Check size={12} color="var(--md-primary)" />}
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleToggleEdgeHide}
        >
          <span className="ctx-item-left">
            <Magnet size={13} />
            <span>贴边自动半隐藏</span>
          </span>
          {edgeAutoHide && <Check size={12} color="var(--md-primary)" />}
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleToggleTheme}
        >
          <span className="ctx-item-left">
            {isDark ? <Sun size={13} /> : <Moon size={13} />}
            <span>{isDark ? "切换浅色外观" : "切换深色外观"}</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleHideToTray}
        >
          <span className="ctx-item-left">
            <EyeOff size={13} />
            <span>临时隐藏至托盘</span>
          </span>
          <span className="ctx-kbd">{toggleHotkey}</span>
        </button>

        <div className="ctx-divider" />

        {/* 分组 4：系统控制 */}
        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleToggleWebWindow}
        >
          <span className="ctx-item-left">
            <ExternalLink size={13} />
            <span>{loginWindowVisible ? "隐藏底层网页窗" : "打开底层网页窗"}</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleOpenSettings}
        >
          <span className="ctx-item-left">
            <Settings size={13} />
            <span>打开设置</span>
          </span>
        </button>

        <button
          type="button"
          className="ctx-item danger"
          onMouseEnter={scheduleCloseSubMenu}
          onClick={handleQuit}
        >
          <span className="ctx-item-left">
            <Power size={13} />
            <span>退出软件</span>
          </span>
        </button>
      </div>

      {/* 二级菜单：最近 Notebook */}
      {subMenu === "notebooks" && (
        <div
          ref={subCardRef}
          className="ctx-submenu-anchor"
          style={{ top: `${clampedSubTop}px` }}
          onMouseEnter={clearSubCloseTimer}
        >
          <div className="ctx-submenu-card">
            {webNotebooks.length === 0 ? (
              <div className="ctx-empty">正在读取侧边栏 Notebook...</div>
            ) : (
              webNotebooks.map((nb) => (
                <button
                  key={nb.id}
                  type="button"
                  className="ctx-item"
                  title={nb.title}
                  onClick={() => handleOpenNotebook(nb)}
                >
                  <span className="ctx-sub-ellipsis">📒 {nb.title}</span>
                </button>
              ))
            )}
            <div className="ctx-divider" />
            <button
              type="button"
              className="ctx-item"
              onClick={() => {
                onClose();
                setExpanded(true);
                setActiveDrawer("history");
              }}
            >
              <span className="ctx-sub-ellipsis" style={{ color: "var(--md-primary)" }}>
                打开全部历史与 Notebook →
              </span>
            </button>
          </div>
        </div>
      )}

      {/* 二级菜单：Gems 专属角色 */}
      {subMenu === "gems" && (
        <div
          ref={subCardRef}
          className="ctx-submenu-anchor"
          style={{ top: `${clampedSubTop}px` }}
          onMouseEnter={clearSubCloseTimer}
        >
          <div className="ctx-submenu-card">
            {webGems.length === 0 ? (
              <div className="ctx-empty">未读取到 Gems 或正在同步...</div>
            ) : (
              webGems.map((gem) => (
                <button
                  key={gem.id}
                  type="button"
                  className="ctx-item"
                  title={gem.title}
                  onClick={() => handleOpenGem(gem)}
                >
                  <span className="ctx-sub-ellipsis">💎 {gem.title}</span>
                  {(activeGemTitle === gem.title || gem.active) && (
                    <Check size={11.5} color="var(--md-primary)" style={{ flexShrink: 0 }} />
                  )}
                </button>
              ))
            )}
            <div className="ctx-divider" />
            <button
              type="button"
              className="ctx-item"
              onClick={() => {
                onClose();
                setExpanded(true);
                setActiveDrawer("history");
              }}
            >
              <span className="ctx-sub-ellipsis" style={{ color: "var(--md-primary)" }}>
                查看全部角色与记录 →
              </span>
            </button>
          </div>
        </div>
      )}

      {/* 二级菜单：模型与思考档位 */}
      {subMenu === "models" && (
        <div
          ref={subCardRef}
          className="ctx-submenu-anchor"
          style={{ top: `${clampedSubTop}px` }}
          onMouseEnter={clearSubCloseTimer}
        >
          <div className="ctx-submenu-card">
            {availableModels.length === 0 ? (
              <div className="ctx-empty">正在从网页端读取模型...</div>
            ) : (
              availableModels.map((opt) => {
                const sel =
                  opt.selected ||
                  isSameModel(opt.badge, selectedModelBadge) ||
                  isSameModel(opt.id, selectedModelBadge);
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`ctx-item ${opt.locked ? "locked" : ""}`}
                    onClick={() => handleSelectModel(opt)}
                  >
                    <span className="ctx-sub-ellipsis">
                      {opt.badge || opt.title}
                    </span>
                    {opt.locked ? (
                      <Lock
                        size={11.5}
                        color="var(--md-text-muted)"
                        style={{ flexShrink: 0 }}
                      />
                    ) : sel ? (
                      <Check
                        size={12}
                        color="var(--md-primary)"
                        style={{ flexShrink: 0 }}
                      />
                    ) : null}
                  </button>
                );
              })
            )}

            {thinkingLevels.length > 0 && (
              <>
                <div className="ctx-divider" />
                <div style={{ padding: "2px 6px 4px" }}>
                  <div
                    style={{
                      fontSize: 10,
                      color: "var(--md-text-muted)",
                      marginBottom: 4,
                    }}
                  >
                    Thinking level
                  </div>
                  <div
                    className="thinking-seg-group"
                    style={{ width: "100%", justifyContent: "space-between" }}
                  >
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
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
