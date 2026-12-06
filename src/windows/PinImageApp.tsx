import React, { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Copy, Eye, Sparkles, X } from "lucide-react";

const OPACITY_LEVELS = [1, 0.75, 0.5] as const;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 2.5;
const COMPACT_HUD_WIDTH_THRESHOLD = 190;

function parsePinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] || "";
  return new URLSearchParams(query).get("id") || "";
}

function syncOverlayThemeFromSettings(): void {
  try {
    const raw = localStorage.getItem("gemini_companion_settings_v2");
    const parsed = raw
      ? (JSON.parse(raw) as {
          theme?: string;
          state?: { settings?: { theme?: string } };
        })
      : null;
    const pref = parsed?.theme || parsed?.state?.settings?.theme || "system";
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const resolved =
      pref === "dark" || pref === "light" ? pref : mq.matches ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", resolved);
  } catch {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    document.documentElement.setAttribute(
      "data-theme",
      mq.matches ? "dark" : "light"
    );
  }
}

export const PinImageApp: React.FC = () => {
  const [pinId, setPinId] = useState<string>(() => parsePinIdFromHash());
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null);
  const [opacityIndex, setOpacityIndex] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [badgeLabel, setBadgeLabel] = useState<string | null>(null);
  const [copied, setCopied] = useState<boolean>(false);
  const [isCompactHud, setIsCompactHud] = useState<boolean>(
    () => (window.innerWidth || 240) < COMPACT_HUD_WIDTH_THRESHOLD
  );

  const initialSizeRef = useRef<{ w: number; h: number }>({
    w: Math.max(80, window.innerWidth || 240),
    h: Math.max(60, window.innerHeight || 180),
  });
  const baseSizeRef = useRef<{ w: number; h: number }>({
    w: Math.max(80, window.innerWidth || 240),
    h: Math.max(60, window.innerHeight || 180),
  });
  const zoomRef = useRef<number>(1);
  const badgeTimerRef = useRef<number | null>(null);
  const programmaticResizeUntilRef = useRef<number>(0);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);

  const flashBadge = useCallback((label: string) => {
    setBadgeLabel(label);
    if (badgeTimerRef.current !== null) {
      window.clearTimeout(badgeTimerRef.current);
    }
    badgeTimerRef.current = window.setTimeout(() => {
      setBadgeLabel(null);
    }, 950);
  }, []);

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
    const onHashChange = () => setPinId(parsePinIdFromHash());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (w > 0) {
        setIsCompactHud(w < COMPACT_HUD_WIDTH_THRESHOLD);
      }
      if (
        w > 20 &&
        h > 20 &&
        performance.now() > programmaticResizeUntilRef.current
      ) {
        const curZoom = zoomRef.current || 1;
        baseSizeRef.current = {
          w: Math.max(64, Math.round(w / curZoom)),
          h: Math.max(48, Math.round(h / curZoom)),
        };
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!pinId) return;
    let active = true;

    if (window.innerWidth > 20 && window.innerHeight > 20) {
      const dims = { w: window.innerWidth, h: window.innerHeight };
      initialSizeRef.current = dims;
      baseSizeRef.current = { ...dims };
      setIsCompactHud(dims.w < COMPACT_HUD_WIDTH_THRESHOLD);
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

  const applyZoomFactor = useCallback(
    (nextZoom: number, resetToInitialIfUnit = false) => {
      const clamped = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, Math.round(nextZoom * 100) / 100)
      );

      if (resetToInitialIfUnit && clamped === 1 && zoomRef.current === 1) {
        baseSizeRef.current = { ...initialSizeRef.current };
      } else if (clamped === zoomRef.current && !resetToInitialIfUnit) {
        return;
      }

      zoomRef.current = clamped;
      setZoom(clamped);
      flashBadge(`${Math.round(clamped * 100)}%`);

      const w = Math.max(64, Math.round(baseSizeRef.current.w * clamped));
      const h = Math.max(48, Math.round(baseSizeRef.current.h * clamped));
      programmaticResizeUntilRef.current = performance.now() + 260;
      getCurrentWindow()
        .setSize(new LogicalSize(w, h))
        .catch(() => {});
    },
    [flashBadge]
  );

  const resetZoomTo100 = useCallback(() => {
    applyZoomFactor(1, true);
  }, [applyZoomFactor]);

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

  const handleSave = useCallback(async () => {
    if (!imageDataUrl) return;
    try {
      const savedPath = await invoke<string | null>("save_image_data_url", {
        imageDataUrl,
      });
      if (savedPath) {
        flashBadge("已保存");
      }
    } catch (err) {
      console.error("Failed to save pinned image:", err);
    }
  }, [imageDataUrl, flashBadge]);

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
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      } else if (e.key === "0" && !e.altKey) {
        e.preventDefault();
        resetZoomTo100();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose, handleCopy, handleSave, resetZoomTo100]);

  useEffect(() => {
    return () => {
      if (badgeTimerRef.current !== null) {
        window.clearTimeout(badgeTimerRef.current);
      }
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".pin-hud")) return;
    if (e.detail >= 2) {
      dragOriginRef.current = null;
      resetZoomTo100();
      return;
    }
    dragOriginRef.current = { x: e.screenX, y: e.screenY };
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    if ((e.buttons & 1) === 0) {
      dragOriginRef.current = null;
      return;
    }
    if (Math.hypot(e.screenX - origin.x, e.screenY - origin.y) >= 4) {
      dragOriginRef.current = null;
      getCurrentWindow().startDragging().catch(() => {});
    }
  };

  const handleMouseUp = () => {
    dragOriginRef.current = null;
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();

    if (e.altKey) {
      setOpacityIndex((prev) =>
        e.deltaY > 0
          ? Math.min(OPACITY_LEVELS.length - 1, prev + 1)
          : Math.max(0, prev - 1)
      );
      return;
    }

    const step = e.deltaY < 0 ? 0.1 : -0.1;
    applyZoomFactor(zoomRef.current + step);
  };

  const currentOpacity = OPACITY_LEVELS[opacityIndex];
  const opacityPercent = Math.round(currentOpacity * 100);

  return (
    <div
      className="pin-root"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onWheel={handleWheel}
      onContextMenu={(e) => e.preventDefault()}
      title={`滚轮缩放 (${Math.round(zoom * 100)}%) · 双击或按 0 重置 100% · Ctrl+S 保存`}
    >
      {imageDataUrl ? (
        <img
          src={imageDataUrl}
          alt="Pinned capture"
          className="pin-image"
          style={{ opacity: currentOpacity }}
          draggable={false}
          onLoad={(e) => {
            if (window.innerWidth > 20 && window.innerHeight > 20) {
              const dims = { w: window.innerWidth, h: window.innerHeight };
              initialSizeRef.current = dims;
              if (zoomRef.current === 1) {
                baseSizeRef.current = { ...dims };
              }
              setIsCompactHud(dims.w < COMPACT_HUD_WIDTH_THRESHOLD);
            } else {
              const img = e.currentTarget;
              const dpr = window.devicePixelRatio || 1;
              const dims = {
                w: Math.max(80, Math.round(img.naturalWidth / dpr)),
                h: Math.max(60, Math.round(img.naturalHeight / dpr)),
              };
              initialSizeRef.current = dims;
              baseSizeRef.current = { ...dims };
              setIsCompactHud(dims.w < COMPACT_HUD_WIDTH_THRESHOLD);
            }
          }}
        />
      ) : (
        <div className="pin-empty" style={{ opacity: currentOpacity }}>
          正在加载贴图...
        </div>
      )}

      {/* Hover Top-Right Mini HUD (100% legible at any image opacity) */}
      <div
        className={`pin-hud ${isCompactHud ? "compact" : ""}`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="pin-hud-btn"
          title={`切换贴图不透明度 (当前 ${opacityPercent}% · 100% / 75% / 50%)`}
          onClick={cycleOpacity}
        >
          {isCompactHud ? <Eye size={11} /> : <span>{opacityPercent}%</span>}
        </button>

        <button
          type="button"
          className="pin-hud-btn"
          title="复制贴图到剪贴板 (Ctrl+C)"
          onClick={handleCopy}
        >
          {copied ? (
            <Check size={11} />
          ) : isCompactHud ? (
            <Copy size={11} />
          ) : (
            <span aria-hidden="true">📋</span>
          )}
          {!isCompactHud && <span>{copied ? "已复制" : "复制"}</span>}
        </button>

        <button
          type="button"
          className="pin-hud-btn ai"
          title="将此贴图送入 Gemini 提问"
          onClick={handleAskAi}
        >
          {isCompactHud ? <Sparkles size={11} /> : <span>✦ 问AI</span>}
        </button>

        <button
          type="button"
          className="pin-hud-btn close"
          title="关闭贴图 (Esc)"
          onClick={handleClose}
        >
          <X size={isCompactHud ? 12 : 13} />
        </button>
      </div>

      {badgeLabel && <div className="pin-zoom-badge">{badgeLabel}</div>}
    </div>
  );
};
