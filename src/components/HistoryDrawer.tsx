import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  ExternalLink,
  Gem,
  MessageSquare,
  Pencil,
  Pin,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  cancelActiveGenerationIfRunning,
  useCompanionStore,
} from "../store/useCompanionStore";
import { ChatSession, GeminiGemItem, WebWorkspaceItem } from "../types";
import { exportSessionToMarkdown } from "../utils/markdownExport";

type TabType = "web_chats" | "gems" | "notebooks" | "local";

export const HistoryDrawer: React.FC = () => {
  const {
    webChats,
    webNotebooks,
    webGems,
    activeGemTitle,
    setActiveGemTitle,
    onNotebookHost,
    isLoadingWorkspace,
    setLoadingWorkspace,
    sessions,
    currentSessionId,
    createNewSession,
    switchSession,
    deleteSession,
    renameSession,
    togglePinSession,
    setActiveDrawer,
  } = useCompanionStore(
    useShallow((s) => ({
      webChats: s.webChats,
      webNotebooks: s.webNotebooks,
      webGems: s.webGems,
      activeGemTitle: s.activeGemTitle,
      setActiveGemTitle: s.setActiveGemTitle,
      onNotebookHost: s.onNotebookHost,
      isLoadingWorkspace: s.isLoadingWorkspace,
      setLoadingWorkspace: s.setLoadingWorkspace,
      sessions: s.sessions,
      currentSessionId: s.currentSessionId,
      createNewSession: s.createNewSession,
      switchSession: s.switchSession,
      deleteSession: s.deleteSession,
      renameSession: s.renameSession,
      togglePinSession: s.togglePinSession,
      setActiveDrawer: s.setActiveDrawer,
    }))
  );

  const [tab, setTab] = useState<TabType>(
    onNotebookHost ? "notebooks" : "web_chats"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [editingSessId, setEditingSessId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [exportedSessId, setExportedSessId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Universal 5s timeout guard so `isLoadingWorkspace` never sticks indefinitely
  useEffect(() => {
    if (!isLoadingWorkspace) return;
    const guardTimer = setTimeout(() => {
      setLoadingWorkspace(false);
    }, 5000);
    return () => clearTimeout(guardTimer);
  }, [isLoadingWorkspace, setLoadingWorkspace]);

  const handleSyncFromWeb = () => {
    setLoadingWorkspace(true);
    invoke("gemini_sync_sidebar").catch(() => setLoadingWorkspace(false));
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => setLoadingWorkspace(false), 5000);
  };

  useEffect(() => {
    handleSyncFromWeb();
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredWebChats = useMemo(() => {
    if (!normalizedQuery) return webChats;
    return webChats.filter(
      (c) =>
        c.title.toLowerCase().includes(normalizedQuery) ||
        (c.subtitle && c.subtitle.toLowerCase().includes(normalizedQuery))
    );
  }, [webChats, normalizedQuery]);

  const filteredGems = useMemo(() => {
    if (!normalizedQuery) return webGems;
    return webGems.filter(
      (g) =>
        g.title.toLowerCase().includes(normalizedQuery) ||
        (g.subtitle && g.subtitle.toLowerCase().includes(normalizedQuery))
    );
  }, [webGems, normalizedQuery]);

  const filteredNotebooks = useMemo(() => {
    if (!normalizedQuery) return webNotebooks;
    return webNotebooks.filter(
      (n) =>
        n.title.toLowerCase().includes(normalizedQuery) ||
        (n.subtitle && n.subtitle.toLowerCase().includes(normalizedQuery))
    );
  }, [webNotebooks, normalizedQuery]);

  const archivableSessions = useMemo(() => {
    const nonEmpty = sessions.filter(
      (s) => s.messages.length > 0 || s.pinned || Boolean(s.webUrl)
    );
    return nonEmpty.length > 0 ? nonEmpty : sessions;
  }, [sessions]);

  const filteredLocalSessions = useMemo(() => {
    if (!normalizedQuery) return archivableSessions;
    return archivableSessions.filter((s) => {
      if ((s.title || "").toLowerCase().includes(normalizedQuery)) return true;
      return s.messages.some(
        (m) =>
          (m.content || "").toLowerCase().includes(normalizedQuery) ||
          (m.rawPrompt || "").toLowerCase().includes(normalizedQuery)
      );
    });
  }, [archivableSessions, normalizedQuery]);

  const handleOpenWebItem = (item: WebWorkspaceItem) => {
    cancelActiveGenerationIfRunning();
    setLoadingWorkspace(true);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify(item),
    }).catch(() => setLoadingWorkspace(false));
  };

  const handleSelectGem = (gem: GeminiGemItem) => {
    cancelActiveGenerationIfRunning();
    setLoadingWorkspace(true);
    createNewSession();
    setActiveGemTitle(gem.title);
    setActiveDrawer("chat");
    invoke("gemini_open_gem", {
      gemJson: JSON.stringify(gem),
    })
      .catch(() => {})
      .finally(() => {
        setTimeout(() => setLoadingWorkspace(false), 1200);
      });
  };

  const handleSwitchLocalSession = (sess: ChatSession) => {
    if (sess.id !== currentSessionId) {
      cancelActiveGenerationIfRunning();
    }
    switchSession(sess.id);
    if (sess.webUrl) {
      invoke("gemini_open_url", { url: sess.webUrl }).catch(() => {});
    }
  };

  const handleExpandAllNotebooksInSidebar = () => {
    setLoadingWorkspace(true);
    setTab("notebooks");
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify({ action: "expand_all_notebooks" }),
    }).catch(() => setLoadingWorkspace(false));
  };

  const handleReturnStandardGemini = () => {
    setLoadingWorkspace(true);
    invoke("gemini_open_workspace_item", {
      itemJson: JSON.stringify({ action: "goto_gemini_home" }),
    }).catch(() => setLoadingWorkspace(false));
    setTimeout(() => handleSyncFromWeb(), 1800);
  };

  const commitRename = (sessId: string) => {
    if (editingTitle.trim()) {
      renameSession(sessId, editingTitle);
    }
    setEditingSessId(null);
    setEditingTitle("");
  };

  return (
    <div className="drawer-body">
      <div className="drawer-header">
        <div className="tab-pills">
          <button
            type="button"
            className={`tab-pill ${tab === "web_chats" ? "active" : ""}`}
            onClick={() => setTab("web_chats")}
          >
            对话 {webChats.length > 0 ? `(${webChats.length})` : ""}
          </button>
          <button
            type="button"
            className={`tab-pill ${tab === "gems" ? "active" : ""}`}
            onClick={() => setTab("gems")}
          >
            Gems {webGems.length > 0 ? `(${webGems.length})` : ""}
          </button>
          <button
            type="button"
            className={`tab-pill ${tab === "notebooks" ? "active" : ""}`}
            onClick={() => setTab("notebooks")}
          >
            Notebook {webNotebooks.length > 0 ? `(${webNotebooks.length})` : ""}
          </button>
          <button
            type="button"
            className={`tab-pill ${tab === "local" ? "active" : ""}`}
            onClick={() => setTab("local")}
          >
            归档 ({archivableSessions.length})
          </button>
        </div>

        <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <button
            type="button"
            className="icon-btn"
            title="从网页端实时刷新列表"
            onClick={handleSyncFromWeb}
          >
            <RefreshCw size={12.5} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setActiveDrawer("none")}
          >
            <X size={13.5} />
          </button>
        </div>
      </div>

      {/* 顶部实时全文搜索栏 */}
      <div className="history-search-bar" data-no-drag="true">
        <Search size={12.5} color="var(--md-text-muted)" style={{ flexShrink: 0 }} />
        <input
          ref={searchInputRef}
          type="text"
          className="history-search-input"
          placeholder="全文搜索历史对话、Gems、Notebook 或本地消息 (Ctrl+F)..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {searchQuery && (
          <button
            type="button"
            className="quote-banner-close"
            onClick={() => setSearchQuery("")}
          >
            <X size={11} />
          </button>
        )}
      </div>

      <div className="panel-scroll" data-no-drag="true">
        {isLoadingWorkspace && (
          <div style={{ fontSize: 11.5, color: "var(--md-primary)", padding: "2px 4px" }}>
            ✦ 正在同步网页端数据与对话上下文...
          </div>
        )}

        {/* TAB 1: Gemini Web 历史对话 (+ 顶部 Gems 快捷横条) */}
        {tab === "web_chats" && (
          <>
            {onNotebookHost && (
              <div
                className="setting-card"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                }}
              >
                <span style={{ fontSize: 11.5 }}>当前位于 Notebook 空间</span>
                <button
                  type="button"
                  className="pill-btn active"
                  onClick={handleReturnStandardGemini}
                >
                  <ArrowLeft size={11.5} />
                  <span>返回 Gemini 对话列表</span>
                </button>
              </div>
            )}

            {filteredGems.length > 0 && (
              <div className="gems-quick-section">
                <div className="gems-quick-title">
                  <Gem size={11} />
                  <span>Gems 专属角色快切</span>
                </div>
                <div className="gems-chips-wrap">
                  {filteredGems.slice(0, 8).map((gem) => (
                    <button
                      key={gem.id}
                      type="button"
                      className={`gem-chip ${
                        activeGemTitle === gem.title || gem.active ? "active" : ""
                      }`}
                      title={gem.subtitle || `切换至 ${gem.title}`}
                      onClick={() => handleSelectGem(gem)}
                    >
                      <span>💎 {gem.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {filteredWebChats.length === 0 ? (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--md-text-muted)",
                  padding: "18px 8px",
                  textAlign: "center",
                }}
              >
                {normalizedQuery
                  ? "未找到匹配的网页对话"
                  : "点击右上角刷新同步网页端近期对话（需已登录 Google 账号）"}
              </div>
            ) : (
              filteredWebChats.map((item) => (
                <div
                  key={item.id}
                  className={`history-item ${item.active ? "current" : ""}`}
                  onClick={() => handleOpenWebItem(item)}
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
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {item.title}
                      </div>
                      {item.subtitle && (
                        <div style={{ fontSize: 10.5, color: "var(--md-text-muted)" }}>
                          {item.subtitle}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {/* TAB 2: Gems 专属角色面板 */}
        {tab === "gems" && (
          <>
            {filteredGems.length === 0 ? (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--md-text-muted)",
                  padding: "18px 8px",
                  textAlign: "center",
                }}
              >
                {normalizedQuery
                  ? "未找到匹配的 Gem 角色"
                  : "点击右上角刷新同步账号侧边栏中的 Gems 专属角色"}
              </div>
            ) : (
              filteredGems.map((gem) => (
                <div
                  key={gem.id}
                  className={`history-item ${
                    activeGemTitle === gem.title || gem.active ? "current" : ""
                  }`}
                  onClick={() => handleSelectGem(gem)}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <Gem size={13.5} color="var(--md-primary)" style={{ flexShrink: 0 }} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {gem.title}
                      </div>
                      <div style={{ fontSize: 10.5, color: "var(--md-text-muted)" }}>
                        {gem.subtitle || "点击进入该 Gem 角色开启对话"}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {/* TAB 3: Gemini Notebooks */}
        {tab === "notebooks" && (
          <>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
              <button
                type="button"
                className="pill-btn active"
                onClick={handleExpandAllNotebooksInSidebar}
                title="展开 Gemini 侧边栏中的全部 Notebook 列表"
              >
                <BookOpen size={12} />
                <span>展开全部 Notebook</span>
              </button>

              <button
                type="button"
                className="pill-btn"
                onClick={() => invoke("gemini_set_login_window_visible", { visible: true })}
                title="打开底层窗口上传资料或管理知识源"
              >
                <ExternalLink size={11.5} />
                <span>管理知识源</span>
              </button>
            </div>

            {filteredNotebooks.length === 0 ? (
              <div
                style={{
                  fontSize: 12,
                  color: "var(--md-text-muted)",
                  padding: "16px 8px",
                  textAlign: "center",
                }}
              >
                {normalizedQuery
                  ? "未找到匹配的 Notebook"
                  : "点击右上角刷新或「展开全部 Notebook」，即可列出账号下笔记本并继续提问"}
              </div>
            ) : (
              filteredNotebooks.map((nb) => (
                <div
                  key={nb.id}
                  className={`history-item ${nb.active ? "current" : ""}`}
                  onClick={() => handleOpenWebItem(nb)}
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
                    <BookOpen
                      size={13.5}
                      color="var(--md-primary)"
                      style={{ flexShrink: 0 }}
                    />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {nb.title}
                      </div>
                      <div style={{ fontSize: 10.5, color: "var(--md-text-muted)" }}>
                        {nb.subtitle || "点击加载并在该 Notebook 内提问"}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {/* TAB 4: IndexedDB 大容量本地归档（支持全文匹配、置顶、重命名、导出、URL 对齐） */}
        {tab === "local" &&
          (filteredLocalSessions.length === 0 ? (
            <div
              style={{
                fontSize: 12,
                color: "var(--md-text-muted)",
                padding: "18px 8px",
                textAlign: "center",
              }}
            >
              未找到匹配的本地归档会话
            </div>
          ) : (
            filteredLocalSessions.map((sess) => {
              const isCurrent = sess.id === currentSessionId;
              const isEditing = editingSessId === sess.id;
              return (
                <div
                  key={sess.id}
                  className={`history-item ${isCurrent ? "current" : ""}`}
                  onClick={() => {
                    if (!isEditing) handleSwitchLocalSession(sess);
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {isEditing ? (
                      <div
                        style={{ display: "flex", alignItems: "center", gap: 4 }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          className="md-input"
                          style={{ flex: 1, height: 22, fontSize: 11.5 }}
                          autoFocus
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(sess.id);
                            if (e.key === "Escape") setEditingSessId(null);
                          }}
                          onBlur={() => commitRename(sess.id)}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 20, height: 20 }}
                          onClick={() => commitRename(sess.id)}
                        >
                          <Check size={11.5} />
                        </button>
                      </div>
                    ) : (
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {sess.pinned ? "📌 " : ""}
                        {sess.kind === "notebook" ? "📒 " : ""}
                        {sess.title || "未命名对话"}
                      </div>
                    )}
                    <div
                      style={{
                        fontSize: 10.5,
                        color: "var(--md-text-muted)",
                        marginTop: 1,
                      }}
                    >
                      {sess.messages.length} 条 · {sess.model || "Gemini"}
                    </div>
                  </div>

                  <div
                    style={{ display: "inline-flex", alignItems: "center", gap: 1 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className={`icon-btn ${sess.pinned ? "active" : ""}`}
                      style={{ width: 22, height: 22 }}
                      title={sess.pinned ? "取消置顶" : "置顶会话"}
                      onClick={() => togglePinSession(sess.id)}
                    >
                      <Pin size={11.5} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22 }}
                      title="重命名会话"
                      onClick={() => {
                        setEditingSessId(sess.id);
                        setEditingTitle(sess.title || "");
                      }}
                    >
                      <Pencil size={11.5} />
                    </button>
                    {sess.messages.length > 0 && (
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 22, height: 22 }}
                        title={
                          exportedSessId === sess.id ? "已导出 Markdown" : "导出 Markdown"
                        }
                        onClick={async () => {
                          const ok = await exportSessionToMarkdown(sess);
                          if (ok) {
                            setExportedSessId(sess.id);
                            setTimeout(() => {
                              setExportedSessId((cur) =>
                                cur === sess.id ? null : cur
                              );
                            }, 1800);
                          }
                        }}
                      >
                        {exportedSessId === sess.id ? (
                          <Check size={12} color="var(--md-success)" />
                        ) : (
                          <Download size={12} />
                        )}
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 22, height: 22 }}
                      title="删除本地记录"
                      onClick={() => deleteSession(sess.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })
          ))}
      </div>
    </div>
  );
};
