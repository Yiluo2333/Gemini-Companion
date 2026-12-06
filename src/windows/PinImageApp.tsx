import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, X } from "lucide-react";

const OPACITY_LEVELS = [1, 0.75, 0.5] as const;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2.5;

function parsePinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] || "";
  return new URLSearchParams(query).get("id") || "";
}

export const PinImageApp: React.FC = () => {
  const [pinId, setPinId] = useState<string>(() => parsePinIdFromHash());
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [opacityIndex, setOpacityIndex] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [showZoomBadge, setShowZoomBadge] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  const baseSizeRef = useRef<{ w: number; h: number }>({
    w: Math.max(80, window.innerWidth || 240),
    h: Math.max(60, window.innerHeight || 180),
  });
  const zoomRef = useRef<number>(1);
  const zoomTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onHashChange = () => setPinId(parsePinIdFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!pinId) return;
    let active = true;

    // Capture initial window logical dimensions for 1.0x reference
    if (window.innerWidth > 20 && window.innerHeight > 20) {
      baseSizeRef.current = {
        w: window.innerWidth,
        h: window.innerHeight,
      };
    }

    invoke<string | null>("get_pin_image", { pinId })
      .then((url) => {
        if (active && url) {
          setImageDataUrl(url);
        }
      })
      .catch((err) => {
        console.error("Failed to load pinned image:", err);
      });

    return () => {
      active = false;
    };
  }, [pinId]);

  const handleClose = useCallback(async () => {
    if (pinId) {
      try {
        await invoke("close_pin_window", { pinId });
        return;
      } catch {
        // Fallback if backend pin entry already cleaned
      }
    }
    await getCurrentWindow().close().catch(() => {});
  }, [pinId]);

  const handleCopy = useCallback(async () => {
    if (!imageDataUrl) return;
    try {
      await invoke("copy_image_data_url_to_clipboard", { imageDataUrl });
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch (err) {
      console.error("Failed to copy pinned image:", err);
    }
  }, [imageDataUrl]);

  const handleAskAi = useCallback(async () => {
    if (!pinId) return;
    try {
      await invoke("ask_pin_image", { pinId });
    } catch (err) {
      console.error("Failed to send pinned image to AI:", err);
    }
  }, [pinId]);

  const cycleOpacity = useCallback(() => {
    setOpacityIndex((prev) => (prev + 1) % OPACITY_LEVELS.length);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        handleCopy();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose, handleCopy]);

  useEffect(() => {
    return () => {
      if (zoomTimerRef.current !== null) {
        window.clearTimeout(zoomTimerRef.current);
      }
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".pin-hud")) return;
    getCurrentWindow().startDragging().catch(() => {});
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();

    if (e.altKey) {
      // Bonus smooth ergonomic shortcut: Alt + Wheel cycles opacity
      setOpacityIndex((prev) =>
        e.deltaY > 0
          ? Math.min(OPACITY_LEVELS.length - 1, prev + 1)
          : Math.max(0, prev - 1)
      );
      return;
    }

    const step = e.deltaY < 0 ? 0.1 : -0.1;
    const nextZoom = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Math.round((zoomRef.current + step) * 100) / 100)
    );
    if (nextZoom === zoomRef.current) return;

    zoomRef.current = nextZoom;
    setZoom(nextZoom);
    setShowZoomBadge(true);
    if (zoomTimerRef.current !== null) {
      window.clearTimeout(zoomTimerRef.current);
    }
    zoomTimerRef.current = window.setTimeout(() => {
      setShowZoomBadge(false);
    }, 950);

    const w = Math.max(64, Math.round(baseSizeRef.current.w * nextZoom));
    const h = Math.max(48, Math.round(baseSizeRef.current.h * nextZoom));
    getCurrentWindow()
      .setSize(new LogicalSize(w, h))
      .catch(() => {});
  };

  const currentOpacity = OPACITY_LEVELS[opacityIndex];
  const opacityPercent = Math.round(currentOpacity * 100);

  return (
    <div
      className="pin-root"
      style={{ opacity: currentOpacity }}
      onMouseDown={handleMouseDown}
      onWheel={handleWheel}
      onContextMenu={(e) => e.preventDefault()}
    >
      {imageDataUrl ? (
        <img
          src={imageDataUrl}
          alt="Pinned capture"
          className="pin-image"
          draggable={false}
          onLoad={(e) => {
            if (window.innerWidth > 20 && window.innerHeight > 20) {
              if (zoomRef.current === 1) {
                baseSizeRef.current = {
                  w: window.innerWidth,
                  h: window.innerHeight,
                };
              }
            } else {
              const img = e.currentTarget;
              const dpr = window.devicePixelRatio || 1;
              baseSizeRef.current = {
                w: Math.max(80, Math.round(img.naturalWidth / dpr)),
                h: Math.max(60, Math.round(img.naturalHeight / dpr)),
              };
            }
          }}
        />
      ) : (
        <div className="pin-empty">正在加载贴图...</div>
      )}

      {/* Hover Top-Right Mini HUD */}
      <div
        className="pin-hud"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="pin-hud-btn"
          title="切换贴图不透明度 (100% / 75% / 50%)"
          onClick={cycleOpacity}
        >
          <span>{opacityPercent}%</span>
        </button>

        <button
          type="button"
          className="pin-hud-btn"
          title="复制贴图到剪贴板 (Ctrl+C)"
          onClick={handleCopy}
        >
          {copied ? <Check size={11} /> : <span aria-hidden="true">📋</span>}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>

        <button
          type="button"
          className="pin-hud-btn ai"
          title="将此贴图送入 Gemini 提问"
          onClick={handleAskAi}
        >
          <span>✦ 问AI</span>
        </button>

        <button
          type="button"
          className="pin-hud-btn close"
          title="关闭贴图 (Esc)"
          onClick={handleClose}
        >
          <X size={13} />
        </button>
      </div>

      {showZoomBadge && (
        <div className="pin-zoom-badge">{Math.round(zoom * 100)}%</div>
      )}
    </div>
  );
};
