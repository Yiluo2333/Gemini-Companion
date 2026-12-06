import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useShallow } from "zustand/react/shallow";
import { Check, Copy, Sparkles, X } from "lucide-react";
import { ingestFilesIntoStore, useCompanionStore } from "../store/useCompanionStore";
import { useWindowDrag } from "../utils/useWindowDrag";
import { ContextMenu } from "./ContextMenu";
import geminiIconUrl from "../assets/gemini-icon.png";

const STAGE_WIDTH = 488;
const STAGE_HEIGHT = 432;
export const TOAST_STAGE_WIDTH = 324;
export const TOAST_STAGE_HEIGHT = 114;
const TOAST_CARD_WIDTH = 248;
const PRIMARY_MENU_WIDTH = 194;
const SUBMENU_SPAN = 206; // 200px submenu + 6px gap

export const GeminiStarSvg: React.FC<{ size?: number; className?: string }> = ({
  size = 28,
  className = "",
}) => {
  return (
    <img
      src={geminiIconUrl}
      width={size}
      height={size}
      alt=""
      draggable={false}
      className={className}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        display: "block",
        objectFit: "contain",
        pointerEvents: "none",
        userSelect: "none",
      }}
    />
  );
};

interface FloatingStarProps {
  onExpand: () => void;
  onStartScreenshot: () => void;
  onQuickPasteAsk: () => void;
}

export const FloatingStar: React.FC<FloatingStarProps> = ({
  onExpand,
  onStartScreenshot,
  onQuickPasteAsk,
}) => {
  const {
    starSize,
    starOpacity,
    isGenerating,
    hasUnreadCompletion,
    dockedSide,
    starOffset,
    contextMenuOpen,
    setContextMenuOpen,
    expandDirection,
    expandHorizontal,
    completionToast,
    dismissCompletionToast,
    setActiveDrawer,
    snippetCount,
  } = useCompanionStore(
    useShallow((s) => ({
      starSize: s.settings.starSize,
      starOpacity: s.settings.starOpacity,
      isGenerating: s.isGenerating,
      hasUnreadCompletion: s.hasUnreadCompletion,
      dockedSide: s.dockedSide,
      starOffset: s.starOffset,
      contextMenuOpen: s.contextMenuOpen,
      setContextMenuOpen: s.setContextMenuOpen,
      expandDirection: s.expandDirection,
      expandHorizontal: s.expandHorizontal,
      completionToast: s.completionToast,
      dismissCompletionToast: s.dismissCompletionToast,
      setActiveDrawer: s.setActiveDrawer,
      snippetCount: s.contextSnippets.length,
    }))
  );

  const [dragHover, setDragHover] = useState(false);
  const [toastHovered, setToastHovered] = useState(false);
  const [toastCopied, setToastCopied] = useState(false);
  const hoverExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setToastCopied(false);
  }, [completionToast?.id]);

  useEffect(() => {
    if (!completionToast || toastHovered) return;
    const timer = setTimeout(() => {
      dismissCompletionToast();
    }, 5200);
    return () => clearTimeout(timer);
  }, [completionToast, toastHovered, dismissCompletionToast]);

  const dragHandlers = useWindowDrag({
    isExpanded: false,
    onClickWithoutDrag: onExpand,
  });

  const clearHoverTimer = () => {
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current);
      hoverExpandTimerRef.current = null;
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!dragHover) {
      setDragHover(true);
    }
    if (!hoverExpandTimerRef.current) {
      hoverExpandTimerRef.current = setTimeout(() => {
        hoverExpandTimerRef.current = null;
        setDragHover(false);
        onExpand();
      }, 260);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    clearHoverTimer();
    setDragHover(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    clearHoverTimer();
    setDragHover(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      await ingestFilesIntoStore(e.dataTransfer.files);
    }
    onExpand();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuOpen(!contextMenuOpen);
  };

  if (contextMenuOpen) {
    const starBox = starSize + 18;
    const fallbackOffsetX =
      expandHorizontal === "left" ? STAGE_WIDTH - starBox : 0;
    const fallbackOffsetY =
      expandDirection === "up" ? STAGE_HEIGHT - starBox : 0;

    const resolvedOffsetX = starOffset ? starOffset.x : fallbackOffsetX;
    const resolvedOffsetY = starOffset ? starOffset.y : fallbackOffsetY;

    const starLeft = Math.max(
      0,
      Math.min(STAGE_WIDTH - starSize, Math.round(resolvedOffsetX + 9))
    );
    const starTop = Math.max(
      0,
      Math.min(STAGE_HEIGHT - starSize, Math.round(resolvedOffsetY + 9))
    );

    const subSide: "left" | "right" =
      expandHorizontal === "left" ? "left" : "right";

    const menuLeft =
      subSide === "left"
        ? Math.max(
            SUBMENU_SPAN + 8,
            Math.min(starLeft - 6 - PRIMARY_MENU_WIDTH, STAGE_WIDTH - PRIMARY_MENU_WIDTH - 8)
          )
        : Math.max(
            8,
            Math.min(
              starLeft + starSize + 6,
              STAGE_WIDTH - PRIMARY_MENU_WIDTH - SUBMENU_SPAN - 8
            )
          );

    const alignBottom = expandDirection === "up";
    const menuPosStyle: React.CSSProperties = alignBottom
      ? {
          left: `${Math.round(menuLeft)}px`,
          bottom: `${Math.max(
            8,
            Math.min(STAGE_HEIGHT - (starTop + starSize), 64)
          )}px`,
        }
      : {
          left: `${Math.round(menuLeft)}px`,
          top: `${Math.max(8, Math.min(starTop, 64))}px`,
        };

    return (
      <div
        className="collapsed-ctx-stage"
        onClick={() => setContextMenuOpen(false)}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenuOpen(false);
        }}
      >
        <button
          type="button"
          className={`floating-star-btn anchored-star ${
            isGenerating ? "generating" : ""
          }`}
          style={{
            width: `${starSize}px`,
            height: `${starSize}px`,
            left: `${starLeft}px`,
            top: `${starTop}px`,
          }}
          onClick={(e) => {
            e.stopPropagation();
            setContextMenuOpen(false);
            onExpand();
          }}
        >
          <GeminiStarSvg size={starSize} className="star-svg" />
        </button>

        <div className="collapsed-ctx-menu-slot" style={menuPosStyle}>
          <ContextMenu
            subSideOverride={subSide}
            onClose={() => setContextMenuOpen(false)}
            onStartScreenshot={onStartScreenshot}
            onQuickPasteAsk={onQuickPasteAsk}
          />
        </div>
      </div>
    );
  }

  if (completionToast) {
    const starBox = starSize + 18;
    const fallbackOffsetX =
      expandHorizontal === "left" ? TOAST_STAGE_WIDTH - starBox : 0;
    const fallbackOffsetY =
      expandDirection === "up" ? TOAST_STAGE_HEIGHT - starBox : 0;

    const resolvedOffsetX = starOffset ? starOffset.x : fallbackOffsetX;
    const resolvedOffsetY = starOffset ? starOffset.y : fallbackOffsetY;

    const starLeft = Math.max(
      0,
      Math.min(TOAST_STAGE_WIDTH - starSize, Math.round(resolvedOffsetX + 9))
    );
    const starTop = Math.max(
      0,
      Math.min(TOAST_STAGE_HEIGHT - starSize, Math.round(resolvedOffsetY + 9))
    );

    const openLeft = expandHorizontal === "left";
    const cardLeft = openLeft
      ? Math.max(6, starLeft - 8 - TOAST_CARD_WIDTH)
      : Math.min(
          TOAST_STAGE_WIDTH - TOAST_CARD_WIDTH - 6,
          starLeft + starSize + 8
        );

    const alignBottom = expandDirection === "up";
    const toastStyle: React.CSSProperties = alignBottom
      ? {
          left: `${Math.round(cardLeft)}px`,
          bottom: `${Math.max(
            6,
            Math.min(TOAST_STAGE_HEIGHT - (starTop + starSize), 24)
          )}px`,
          width: `${TOAST_CARD_WIDTH}px`,
        }
      : {
          left: `${Math.round(cardLeft)}px`,
          top: `${Math.max(6, Math.min(starTop, 24))}px`,
          width: `${TOAST_CARD_WIDTH}px`,
        };

    return (
      <div
        className="collapsed-ctx-stage"
        onContextMenu={handleContextMenu}
      >
        <button
          type="button"
          className={`floating-star-btn anchored-star ${
            isGenerating ? "generating" : ""
          }`}
          style={{
            width: `${starSize}px`,
            height: `${starSize}px`,
            left: `${starLeft}px`,
            top: `${starTop}px`,
          }}
          onClick={(e) => {
            e.stopPropagation();
            dismissCompletionToast();
            setActiveDrawer("chat");
            onExpand();
          }}
        >
          <GeminiStarSvg size={starSize} className="star-svg" />
          <span className="unread-dot" />
        </button>

        <div
          className="completion-toast-card"
          style={toastStyle}
          data-no-drag="true"
          onMouseEnter={() => setToastHovered(true)}
          onMouseLeave={() => setToastHovered(false)}
          onClick={() => {
            dismissCompletionToast();
            setActiveDrawer("chat");
            onExpand();
          }}
        >
          <div className="completion-toast-header">
            <span className="completion-toast-title">
              <Sparkles size={11} />
              <span>回复已完成</span>
              {completionToast.model ? (
                <span className="completion-toast-model">
                  · {completionToast.model}
                </span>
              ) : null}
            </span>
            <span className="completion-toast-actions">
              <button
                type="button"
                className="completion-toast-icon-btn"
                title="复制完整回复"
                onClick={(e) => {
                  e.stopPropagation();
                  invoke("copy_plain_text_to_clipboard", {
                    text: completionToast.fullContent,
                  }).catch(() => {});
                  setToastCopied(true);
                }}
              >
                {toastCopied ? <Check size={11} /> : <Copy size={11} />}
              </button>
              <button
                type="button"
                className="completion-toast-icon-btn"
                title="关闭气泡"
                onClick={(e) => {
                  e.stopPropagation();
                  dismissCompletionToast();
                }}
              >
                <X size={11} />
              </button>
            </span>
          </div>
          <div className="completion-toast-body">{completionToast.preview}</div>
        </div>
      </div>
    );
  }

  const dockClass =
    dockedSide === "right"
      ? "docked-right"
      : dockedSide === "left"
      ? "docked-left"
      : "";

  return (
    <div
      className={`star-viewport ${dockClass} ${dragHover ? "drag-file-hover" : ""}`}
      onContextMenu={handleContextMenu}
      onDragEnter={handleDragOver}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <button
        type="button"
        title="左键展开 · 拖入文件直传 · 右键快捷菜单"
        className={`floating-star-btn ${isGenerating ? "generating" : ""} ${
          dragHover ? "drag-hover" : ""
        }`}
        style={{
          width: `${starSize}px`,
          height: `${starSize}px`,
          opacity: dragHover ? 1 : starOpacity,
        }}
        {...dragHandlers}
      >
        <GeminiStarSvg size={starSize} className="star-svg" />
        {hasUnreadCompletion && <span className="unread-dot" />}
        {snippetCount > 0 && !hasUnreadCompletion && (
          <span className="star-snippet-badge" title={`暂存篮已收集 ${snippetCount} 段上下文`}>
            {snippetCount}
          </span>
        )}
      </button>
    </div>
  );
};
