import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Grid,
  Loader2,
  Pencil,
  Pin,
  ScanText,
  Sparkles,
  Square,
  Type,
  Undo2,
  X,
  Zap,
} from "lucide-react";

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
}

interface ScreenPayload {
  imageDataUrl: string;
  monitorX: number;
  monitorY: number;
  width: number;
  height: number;
  scaleFactor: number;
  quickSend: boolean;
  windowRects?: WindowRect[];
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface HoveredWindow {
  rect: Rect;
  title: string;
}

type ToolType = "none" | "rect" | "arrow" | "pen" | "step" | "text" | "mosaic";
type StrokeWidthOption = 2 | 4 | 7;
type HandleDir = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type DragState =
  | {
      kind: "select";
      originX: number;
      originY: number;
      snapCandidate: HoveredWindow | null;
      moved: boolean;
    }
  | {
      kind: "resize";
      handle: HandleDir;
      startRect: Rect;
    }
  | {
      kind: "move";
      startX: number;
      startY: number;
      startRect: Rect;
    };

interface AnnotationAction {
  type: Exclude<ToolType, "none">;
  color: string;
  strokeWidth: number;
  points?: { x: number; y: number }[];
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  text?: string;
  stepNumber?: number;
}

interface OcrCardState {
  loading: boolean;
  text: string;
  error?: string;
  copied?: boolean;
}

const COLORS = ["#ff3b30", "#ffcc00", "#34c759", "#4b90ff", "#ffffff"];
const STROKE_WIDTHS: StrokeWidthOption[] = [2, 4, 7];
const HANDLE_HIT_RADIUS = 8;

const HANDLE_CURSORS: Record<HandleDir, React.CSSProperties["cursor"]> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

function syncOverlayThemeFromSettings() {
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

function normalizeRect(x1: number, y1: number, x2: number, y2: number): Rect {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x,
    y,
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1),
  };
}

function getHandlePoints(r: Rect): Array<{ dir: HandleDir; x: number; y: number }> {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const right = r.x + r.w;
  const bottom = r.y + r.h;
  // Corners first so corner hits win on small selections
  return [
    { dir: "nw", x: r.x, y: r.y },
    { dir: "ne", x: right, y: r.y },
    { dir: "se", x: right, y: bottom },
    { dir: "sw", x: r.x, y: bottom },
    { dir: "n", x: cx, y: r.y },
    { dir: "e", x: right, y: cy },
    { dir: "s", x: cx, y: bottom },
    { dir: "w", x: r.x, y: cy },
  ];
}

function hitTestHandle(px: number, py: number, r: Rect): HandleDir | null {
  if (r.w < 8 || r.h < 8) return null;
  for (const h of getHandlePoints(r)) {
    if (Math.hypot(px - h.x, py - h.y) <= HANDLE_HIT_RADIUS) {
      return h.dir;
    }
  }
  return null;
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number },
  color: string,
  width: number
) {
  const headLen = Math.max(12, width * 3.8);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";

  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(
    to.x - headLen * 0.65 * Math.cos(angle),
    to.y - headLen * 0.65 * Math.sin(angle)
  );
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - headLen * Math.cos(angle - Math.PI / 6),
    to.y - headLen * Math.sin(angle - Math.PI / 6)
  );
  ctx.lineTo(
    to.x - headLen * Math.cos(angle + Math.PI / 6),
    to.y - headLen * Math.sin(angle + Math.PI / 6)
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export const CaptureApp: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const mosaicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const ocrCardRef = useRef<HTMLDivElement | null>(null);
  const pendingRevealRef = useRef<boolean>(false);
  const screenMetaRef = useRef<{
    monitorX: number;
    monitorY: number;
    scaleFactor: number;
    quickSend: boolean;
  }>({
    monitorX: 0,
    monitorY: 0,
    scaleFactor: 1,
    quickSend: false,
  });

  const [ready, setReady] = useState(false);
  const [windowRects, setWindowRects] = useState<WindowRect[]>([]);
  const [hoveredWindow, setHoveredWindow] = useState<HoveredWindow | null>(null);

  const [selection, setSelection] = useState<Rect | null>(null);
  const [isDraggingSelection, setIsDraggingSelection] = useState(false);
  const dragRef = useRef<DragState | null>(null);
  const [canvasCursor, setCanvasCursor] =
    useState<React.CSSProperties["cursor"]>("crosshair");

  const [activeTool, setActiveTool] = useState<ToolType>("none");
  const [activeColor, setActiveColor] = useState<string>("#ff3b30");
  const [strokeWidth, setStrokeWidth] = useState<StrokeWidthOption>(4);
  const [actions, setActions] = useState<AnnotationAction[]>([]);
  const draftActionRef = useRef<AnnotationAction | null>(null);
  const [draftTick, setDraftTick] = useState(0);
  const [viewportTick, setViewportTick] = useState(0);

  const [textDraft, setTextDraft] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);
  const textDraftRef = useRef<{ x: number; y: number; value: string } | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);

  const [ocrState, setOcrState] = useState<OcrCardState | null>(null);
  const [toolbarDims, setToolbarDims] = useState<{ w: number; h: number }>({
    w: 696,
    h: 42,
  });
  const [ocrCardHeight, setOcrCardHeight] = useState<number>(230);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, 1500);
  }, []);

  const releaseCaptureResources = useCallback(() => {
    if (canvasRef.current) {
      const ctx = canvasRef.current.getContext("2d");
      ctx?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
    }
    if (mosaicCanvasRef.current) {
      const mctx = mosaicCanvasRef.current.getContext("2d");
      mctx?.clearRect(
        0,
        0,
        mosaicCanvasRef.current.width,
        mosaicCanvasRef.current.height
      );
      mosaicCanvasRef.current.width = 0;
      mosaicCanvasRef.current.height = 0;
      mosaicCanvasRef.current = null;
    }
    if (bgImgRef.current) {
      bgImgRef.current.onload = null;
      bgImgRef.current.src = "";
      bgImgRef.current = null;
    }
    pendingRevealRef.current = false;
    draftActionRef.current = null;
    dragRef.current = null;
    textDraftRef.current = null;
    screenMetaRef.current = {
      monitorX: 0,
      monitorY: 0,
      scaleFactor: 1,
      quickSend: false,
    };

    setReady(false);
    setWindowRects([]);
    setHoveredWindow(null);
    setSelection(null);
    setIsDraggingSelection(false);
    setActiveTool("none");
    setActions([]);
    setTextDraft(null);
    setOcrState(null);
    setToastMsg(null);
  }, []);

  const loadLatestCapture = useCallback(async () => {
    setReady(false);
    setSelection(null);
    setHoveredWindow(null);
    setWindowRects([]);
    setIsDraggingSelection(false);
    dragRef.current = null;
    setActiveTool("none");
    setActions([]);
    draftActionRef.current = null;
    textDraftRef.current = null;
    setTextDraft(null);
    setOcrState(null);

    try {
      const data = await invoke<ScreenPayload | null>("get_latest_screenshot");
      if (!data || !data.imageDataUrl) return;

      screenMetaRef.current = {
        monitorX: Number.isFinite(data.monitorX) ? data.monitorX : 0,
        monitorY: Number.isFinite(data.monitorY) ? data.monitorY : 0,
        scaleFactor:
          Number.isFinite(data.scaleFactor) && data.scaleFactor > 0
            ? data.scaleFactor
            : window.devicePixelRatio || 1,
        quickSend: Boolean(data.quickSend),
      };

      const capturedWindows = Array.isArray(data.windowRects) ? data.windowRects : [];
      setWindowRects(capturedWindows);

      const img = new Image();
      img.onload = () => {
        bgImgRef.current = img;

        // Build compact downsampled mosaic source scaled for HiDPI (drawn directly with imageSmoothingEnabled = false)
        const vw = window.innerWidth;
        const ratioX =
          vw > 0
            ? img.naturalWidth / vw
            : screenMetaRef.current.scaleFactor || window.devicePixelRatio || 1;
        const blockFactor = Math.max(12, Math.round(14 * ratioX));
        const smallW = Math.max(1, Math.floor(img.naturalWidth / blockFactor));
        const smallH = Math.max(1, Math.floor(img.naturalHeight / blockFactor));

        const tiny = document.createElement("canvas");
        tiny.width = smallW;
        tiny.height = smallH;
        const tctx = tiny.getContext("2d");
        if (tctx) {
          tctx.drawImage(img, 0, 0, smallW, smallH);
        }

        mosaicCanvasRef.current = tiny;
        pendingRevealRef.current = true;
        setReady(true);
      };
      img.src = data.imageDataUrl;
    } catch (err) {
      console.error("Failed to load screenshot:", err);
    }
  }, []);

  useEffect(() => {
    syncOverlayThemeFromSettings();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onThemeChange = () => syncOverlayThemeFromSettings();
    mq.addEventListener("change", onThemeChange);
    window.addEventListener("storage", onThemeChange);

    loadLatestCapture();
    const unlistenPromise = listen("capture-session-started", () => {
      syncOverlayThemeFromSettings();
      loadLatestCapture();
    });
    const onResize = () => setViewportTick((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => {
      mq.removeEventListener("change", onThemeChange);
      window.removeEventListener("storage", onThemeChange);
      unlistenPromise.then((un) => un());
      window.removeEventListener("resize", onResize);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [loadLatestCapture]);

  const findSmallestWindowAt = useCallback(
    (cx: number, cy: number): HoveredWindow | null => {
      const img = bgImgRef.current;
      if (!img || windowRects.length === 0) return null;

      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const ratioX = img.naturalWidth / vw;
      const ratioY = img.naturalHeight / vh;

      let best: HoveredWindow | null = null;
      let bestArea = Number.POSITIVE_INFINITY;

      for (const wr of windowRects) {
        const x1 = Math.max(0, Math.min(vw, wr.x / ratioX));
        const y1 = Math.max(0, Math.min(vh, wr.y / ratioY));
        const x2 = Math.max(0, Math.min(vw, (wr.x + wr.width) / ratioX));
        const y2 = Math.max(0, Math.min(vh, (wr.y + wr.height) / ratioY));
        const w = x2 - x1;
        const h = y2 - y1;
        if (w < 16 || h < 16) continue;

        if (cx >= x1 && cx <= x2 && cy >= y1 && cy <= y2) {
          const area = w * h;
          if (area < bestArea) {
            bestArea = area;
            best = {
              rect: { x: x1, y: y1, w, h },
              title: wr.title || "",
            };
          }
        }
      }

      return best;
    },
    [windowRects]
  );

  const renderSingleAction = useCallback(
    (
      ctx: CanvasRenderingContext2D,
      act: AnnotationAction,
      ratioX: number,
      ratioY: number
    ) => {
      if (act.type === "mosaic") {
        const mos = mosaicCanvasRef.current;
        const img = bgImgRef.current;
        const pts = act.points || [];
        if (!mos || !img || pts.length === 0) return;

        const r = act.strokeWidth <= 2 ? 10 : act.strokeWidth <= 4 ? 15 : 22;
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          ctx.moveTo(pts[i].x + r, pts[i].y);
          ctx.arc(pts[i].x, pts[i].y, r, 0, Math.PI * 2);
        }
        ctx.clip();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(
          mos,
          0,
          0,
          mos.width,
          mos.height,
          0,
          0,
          img.naturalWidth / ratioX,
          img.naturalHeight / ratioY
        );
        ctx.restore();
        return;
      }

      if (act.type === "rect" && act.start && act.end) {
        const r = normalizeRect(act.start.x, act.start.y, act.end.x, act.end.y);
        ctx.save();
        ctx.strokeStyle = act.color;
        ctx.lineWidth = act.strokeWidth;
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
        return;
      }

      if (act.type === "arrow" && act.start && act.end) {
        drawArrow(ctx, act.start, act.end, act.color, act.strokeWidth);
        return;
      }

      if (act.type === "pen" && act.points && act.points.length > 0) {
        ctx.save();
        ctx.strokeStyle = act.color;
        ctx.lineWidth = act.strokeWidth;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(act.points[0].x, act.points[0].y);
        for (let i = 1; i < act.points.length; i++) {
          ctx.lineTo(act.points[i].x, act.points[i].y);
        }
        ctx.stroke();
        ctx.restore();
        return;
      }

      if (act.type === "step" && act.start) {
        const num = act.stepNumber ?? 1;
        const radius = act.strokeWidth <= 2 ? 11.5 : act.strokeWidth <= 4 ? 13.5 : 16.5;
        const fontSize = act.strokeWidth <= 2 ? 12.5 : act.strokeWidth <= 4 ? 14.5 : 17.5;
        const isWhite = act.color.toLowerCase() === "#ffffff";

        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.42)";
        ctx.shadowBlur = 5;
        ctx.shadowOffsetY = 1.5;

        ctx.beginPath();
        ctx.arc(act.start.x, act.start.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = act.color;
        ctx.fill();

        ctx.shadowColor = "transparent";
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isWhite
          ? "rgba(0, 0, 0, 0.28)"
          : "rgba(255, 255, 255, 0.92)";
        ctx.stroke();

        ctx.fillStyle = isWhite ? "#1f1f1f" : "#ffffff";
        ctx.font = `700 ${fontSize}px 'Segoe UI', 'Microsoft YaHei UI', sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(num), act.start.x, act.start.y + 0.5);
        ctx.restore();
        return;
      }

      if (act.type === "text" && act.start && act.text) {
        const fontSize = act.strokeWidth <= 2 ? 15 : act.strokeWidth <= 4 ? 18 : 23;
        ctx.save();
        ctx.fillStyle = act.color;
        ctx.font = `600 ${fontSize}px 'Segoe UI', 'Microsoft YaHei UI', sans-serif`;
        ctx.textBaseline = "top";
        ctx.shadowColor = "rgba(0,0,0,0.48)";
        ctx.shadowBlur = 3;
        ctx.fillText(act.text, act.start.x, act.start.y);
        ctx.restore();
      }
    },
    []
  );

  // Main canvas redraw with explicit dependency array & zero-reallocation guard (P0-5)
  useEffect(() => {
    const canvas = canvasRef.current;
    const img = bgImgRef.current;
    if (!canvas || !img || !ready) return;

    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;

    // Only allocate backing buffer when resolution actually changes
    if (canvas.width !== img.naturalWidth) {
      canvas.width = img.naturalWidth;
    }
    if (canvas.height !== img.naturalHeight) {
      canvas.height = img.naturalHeight;
    }

    const ratioX = img.naturalWidth / vw;
    const ratioY = img.naturalHeight / vh;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 1. Draw full crisp desktop background
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // 2. Dim outside region
    ctx.scale(ratioX, ratioY);
    ctx.fillStyle = "rgba(0, 0, 0, 0.48)";
    ctx.fillRect(0, 0, vw, vh);

    if (selection && selection.w > 1 && selection.h > 1) {
      // Reveal crisp original image inside active selection
      ctx.save();
      ctx.beginPath();
      ctx.rect(selection.x, selection.y, selection.w, selection.h);
      ctx.clip();
      ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, vw, vh);

      // Render committed annotations clipped inside selection
      for (const act of actions) {
        renderSingleAction(ctx, act, ratioX, ratioY);
      }
      if (draftActionRef.current) {
        renderSingleAction(ctx, draftActionRef.current, ratioX, ratioY);
      }
      ctx.restore();

      // Selection border
      ctx.strokeStyle = "#4b90ff";
      ctx.lineWidth = 1.8;
      ctx.strokeRect(selection.x, selection.y, selection.w, selection.h);

      // 8-way resize handles
      if (!isDraggingSelection || dragRef.current?.kind !== "select") {
        const handles = getHandlePoints(selection);
        ctx.save();
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#4b90ff";
        ctx.lineWidth = 1.6;
        ctx.shadowColor = "rgba(0, 0, 0, 0.3)";
        ctx.shadowBlur = 3;
        for (const h of handles) {
          ctx.beginPath();
          ctx.arc(h.x, h.y, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      }

      // Dimension badge
      const physW = Math.round(selection.w * ratioX);
      const physH = Math.round(selection.h * ratioY);
      const dimLabel = `${physW} × ${physH}`;
      ctx.font = "500 11.5px 'Segoe UI', sans-serif";
      const textW = ctx.measureText(dimLabel).width + 12;
      const badgeY = selection.y > 26 ? selection.y - 24 : selection.y + 6;
      const badgeX = Math.max(4, Math.min(selection.x, vw - textW - 4));
      ctx.fillStyle = "rgba(20, 22, 26, 0.84)";
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, textW, 20, 6);
      ctx.fill();
      ctx.fillStyle = "#e3e3e3";
      ctx.fillText(dimLabel, badgeX + 6, badgeY + 14);
    } else if (hoveredWindow && hoveredWindow.rect.w > 4 && hoveredWindow.rect.h > 4) {
      // Window Auto-Snap hover preview before manual selection exists
      const wr = hoveredWindow.rect;
      ctx.save();
      ctx.beginPath();
      ctx.rect(wr.x, wr.y, wr.w, wr.h);
      ctx.clip();
      ctx.drawImage(img, 0, 0, img.naturalWidth, img.naturalHeight, 0, 0, vw, vh);
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = "rgba(75, 144, 255, 0.95)";
      ctx.lineWidth = 2;
      ctx.shadowColor = "rgba(75, 144, 255, 0.35)";
      ctx.shadowBlur = 8;
      ctx.strokeRect(wr.x, wr.y, wr.w, wr.h);
      ctx.restore();

      const physW = Math.round(wr.w * ratioX);
      const physH = Math.round(wr.h * ratioY);
      const rawTitle = hoveredWindow.title.trim();
      const shortTitle =
        rawTitle.length > 36 ? `${rawTitle.slice(0, 36)}…` : rawTitle;
      const snapLabel = shortTitle
        ? `${shortTitle} · ${physW} × ${physH}`
        : `${physW} × ${physH}`;

      ctx.font = "500 11.5px 'Segoe UI', 'Microsoft YaHei UI', sans-serif";
      const badgeW = Math.min(vw - 16, ctx.measureText(snapLabel).width + 14);
      const badgeY = wr.y > 28 ? wr.y - 25 : wr.y + 8;
      const badgeX = Math.max(8, Math.min(wr.x, vw - badgeW - 8));

      ctx.fillStyle = "rgba(16, 36, 72, 0.88)";
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, 21, 6);
      ctx.fill();
      ctx.strokeStyle = "rgba(138, 180, 248, 0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#d3e3fd";
      ctx.fillText(snapLabel, badgeX + 7, badgeY + 14.5);
    }

    ctx.restore();

    // Reveal capture window strictly after first frame has been painted (zero-flicker P0-5)
    if (pendingRevealRef.current) {
      pendingRevealRef.current = false;
      requestAnimationFrame(() => {
        invoke("reveal_capture_window").catch(() => {});
      });
    }
  }, [
    ready,
    selection,
    isDraggingSelection,
    hoveredWindow,
    actions,
    draftTick,
    viewportTick,
    renderSingleAction,
  ]);

  const flushPendingTextToActions = useCallback((): AnnotationAction[] => {
    const draft = textDraftRef.current;
    textDraftRef.current = null;
    setTextDraft(null);

    if (draft && draft.value.trim()) {
      const committed: AnnotationAction = {
        type: "text",
        color: activeColor,
        strokeWidth,
        start: { x: draft.x, y: draft.y },
        text: draft.value.trim(),
      };
      const next = [...actions, committed];
      setActions(next);
      return next;
    }
    return actions;
  }, [actions, activeColor, strokeWidth]);

  const commitPendingText = useCallback(() => {
    flushPendingTextToActions();
  }, [flushPendingTextToActions]);

  const exportCroppedPng = useCallback(
    (overrideActions?: AnnotationAction[]): string | null => {
      const img = bgImgRef.current;
      if (!img || !selection || selection.w < 4 || selection.h < 4) return null;

      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const ratioX = img.naturalWidth / vw;
      const ratioY = img.naturalHeight / vh;

      const outW = Math.max(1, Math.round(selection.w * ratioX));
      const outH = Math.max(1, Math.round(selection.h * ratioY));

      const outCanvas = document.createElement("canvas");
      outCanvas.width = outW;
      outCanvas.height = outH;
      const ctx = outCanvas.getContext("2d");
      if (!ctx) return null;

      ctx.drawImage(
        img,
        selection.x * ratioX,
        selection.y * ratioY,
        selection.w * ratioX,
        selection.h * ratioY,
        0,
        0,
        outW,
        outH
      );

      const effectiveActions = overrideActions ?? actions;
      ctx.save();
      ctx.scale(ratioX, ratioY);
      ctx.translate(-selection.x, -selection.y);
      for (const act of effectiveActions) {
        renderSingleAction(ctx, act, ratioX, ratioY);
      }
      ctx.restore();

      const dataUrl = outCanvas.toDataURL("image/png");
      outCanvas.width = 0;
      outCanvas.height = 0;
      return dataUrl;
    },
    [selection, actions, renderSingleAction]
  );

  const handleComplete = useCallback(
    async (mode: "fill" | "send") => {
      const effectiveActions = flushPendingTextToActions();
      const imageDataUrl = exportCroppedPng(effectiveActions);
      if (!imageDataUrl) return;

      releaseCaptureResources();
      await invoke("finish_screenshot", {
        imageDataUrl,
        action: mode,
      }).catch((err) => console.error("finish_screenshot failed:", err));
    },
    [flushPendingTextToActions, exportCroppedPng, releaseCaptureResources]
  );

  const handleCancel = useCallback(async () => {
    releaseCaptureResources();
    await invoke("cancel_screenshot").catch(() => {});
  }, [releaseCaptureResources]);

  const handleCopyImage = useCallback(async () => {
    const effectiveActions = flushPendingTextToActions();
    const imageDataUrl = exportCroppedPng(effectiveActions);
    if (!imageDataUrl) return;

    try {
      await invoke("copy_image_data_url_to_clipboard", { imageDataUrl });
      releaseCaptureResources();
      await invoke("cancel_screenshot").catch(() => {});
    } catch (err) {
      console.error("Failed to copy capture:", err);
      showToast("复制截图失败");
    }
  }, [flushPendingTextToActions, exportCroppedPng, releaseCaptureResources, showToast]);

  const handleSaveImage = useCallback(async () => {
    const effectiveActions = flushPendingTextToActions();
    const imageDataUrl = exportCroppedPng(effectiveActions);
    if (!imageDataUrl) return;

    try {
      const savedPath = await invoke<string | null>("save_image_data_url", {
        imageDataUrl,
      });
      if (savedPath) {
        releaseCaptureResources();
        await invoke("cancel_screenshot").catch(() => {});
      }
    } catch (err) {
      console.error("Failed to save capture:", err);
      showToast("保存截图失败");
    }
  }, [flushPendingTextToActions, exportCroppedPng, releaseCaptureResources, showToast]);

  const handlePinImage = useCallback(async () => {
    const img = bgImgRef.current;
    if (!img || !selection || selection.w < 4 || selection.h < 4) return;
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const ratioX = img.naturalWidth / vw;
    const ratioY = img.naturalHeight / vh;
    const { monitorX, monitorY } = screenMetaRef.current;
    const physX = monitorX + Math.round(selection.x * ratioX);
    const physY = monitorY + Math.round(selection.y * ratioY);
    const width = Math.round(selection.w);
    const height = Math.round(selection.h);

    const effectiveActions = flushPendingTextToActions();
    const imageDataUrl = exportCroppedPng(effectiveActions);
    if (!imageDataUrl) return;

    try {
      await invoke("create_pin_window", {
        imageDataUrl,
        width,
        height,
        x: physX,
        y: physY,
      });
      releaseCaptureResources();
      await getCurrentWindow().hide().catch(() => {});
    } catch (err) {
      console.error("Failed to create pin window:", err);
      showToast("创建贴图失败");
    }
  }, [
    selection,
    flushPendingTextToActions,
    exportCroppedPng,
    releaseCaptureResources,
    showToast,
  ]);

  const handleExtractText = useCallback(async () => {
    const effectiveActions = flushPendingTextToActions();
    const imageDataUrl = exportCroppedPng(effectiveActions);
    if (!imageDataUrl) return;

    setOcrState({ loading: true, text: "" });
    try {
      const recognized = await invoke<string>("ocr_image_data_url", {
        imageDataUrl,
      });
      setOcrState({
        loading: false,
        text: (recognized || "").trim(),
        error:
          recognized && recognized.trim().length > 0
            ? undefined
            : "未在选区内识别到清晰文字",
      });
    } catch (err) {
      setOcrState({
        loading: false,
        text: "",
        error: `OCR 识别失败：${String(err)}`,
      });
    }
  }, [flushPendingTextToActions, exportCroppedPng]);

  const handleSendOcrToGemini = useCallback(async () => {
    if (!ocrState) return;
    const ocrText = ocrState.text.trim();
    if (!ocrText) return;

    releaseCaptureResources();
    await invoke("finish_screenshot", {
      imageDataUrl: "",
      action: "ocr",
      promptText: ocrText,
    }).catch((err) => console.error("finish_screenshot ocr failed:", err));
  }, [ocrState, releaseCaptureResources]);

  const handleCopyOcrText = useCallback(async () => {
    if (!ocrState || !ocrState.text) return;
    try {
      try {
        await invoke("copy_plain_text_to_clipboard", { text: ocrState.text });
      } catch {
        await navigator.clipboard.writeText(ocrState.text);
      }
      setOcrState((prev) => (prev ? { ...prev, copied: true } : null));
      window.setTimeout(() => {
        setOcrState((prev) => (prev ? { ...prev, copied: false } : null));
      }, 1200);
    } catch {
      showToast("复制文字失败");
    }
  }, [ocrState, showToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(target && target.closest("input, textarea"));

      if (e.key === "Escape") {
        e.preventDefault();
        if (textDraftRef.current) {
          textDraftRef.current = null;
          setTextDraft(null);
          return;
        }
        if (ocrState) {
          setOcrState(null);
          return;
        }
        handleCancel();
        return;
      }

      if (inEditable) {
        return;
      }

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === "z") {
        e.preventDefault();
        setActions((prev) => prev.slice(0, -1));
      } else if ((e.ctrlKey || e.metaKey) && key === "c") {
        if (selection && selection.w >= 4 && selection.h >= 4) {
          e.preventDefault();
          handleCopyImage();
        }
      } else if ((e.ctrlKey || e.metaKey) && key === "s") {
        if (selection && selection.w >= 4 && selection.h >= 4) {
          e.preventDefault();
          handleSaveImage();
        }
      } else if (
        e.key === "Enter" &&
        selection &&
        selection.w >= 6 &&
        selection.h >= 6
      ) {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey || screenMetaRef.current.quickSend) {
          handleComplete("send");
        } else {
          handleComplete("fill");
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    ocrState,
    selection,
    handleCancel,
    handleCopyImage,
    handleSaveImage,
    handleComplete,
  ]);

  const isInsideSelection = (x: number, y: number, r: Rect | null): boolean => {
    if (!r) return false;
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  };

  const updateCursorAt = (x: number, y: number) => {
    const drag = dragRef.current;
    if (drag) {
      if (drag.kind === "resize") {
        setCanvasCursor(HANDLE_CURSORS[drag.handle]);
      } else if (drag.kind === "move") {
        setCanvasCursor("move");
      } else {
        setCanvasCursor("crosshair");
      }
      return;
    }

    if (selection && selection.w >= 8 && selection.h >= 8) {
      const handle = hitTestHandle(x, y, selection);
      if (handle) {
        setCanvasCursor(HANDLE_CURSORS[handle]);
        return;
      }
      if (isInsideSelection(x, y, selection)) {
        if (activeTool === "none") {
          setCanvasCursor("move");
        } else if (activeTool === "text") {
          setCanvasCursor("text");
        } else {
          setCanvasCursor("crosshair");
        }
        return;
      }
    }

    setCanvasCursor("crosshair");
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) {
      handleCancel();
      return;
    }
    if (e.button !== 0) return;

    const x = e.clientX;
    const y = e.clientY;

    if (textDraftRef.current) {
      commitPendingText();
      return;
    }

    if (ocrState && !ocrState.loading) {
      setOcrState(null);
    }

    // 1. Check 8-way resize handles first (works regardless of activeTool)
    if (selection && selection.w >= 8 && selection.h >= 8) {
      const hitHandle = hitTestHandle(x, y, selection);
      if (hitHandle) {
        e.currentTarget.setPointerCapture(e.pointerId);
        dragRef.current = {
          kind: "resize",
          handle: hitHandle,
          startRect: { ...selection },
        };
        setIsDraggingSelection(true);
        setCanvasCursor(HANDLE_CURSORS[hitHandle]);
        return;
      }

      // 2. Inside active selection
      if (isInsideSelection(x, y, selection)) {
        if (activeTool === "none") {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            kind: "move",
            startX: x,
            startY: y,
            startRect: { ...selection },
          };
          setIsDraggingSelection(true);
          setCanvasCursor("move");
          return;
        }

        if (activeTool === "step") {
          const nextNum =
            actions.reduce(
              (cnt, act) => (act.type === "step" ? cnt + 1 : cnt),
              0
            ) + 1;
          setActions((prev) => [
            ...prev,
            {
              type: "step",
              color: activeColor,
              strokeWidth,
              start: { x, y },
              stepNumber: nextNum,
            },
          ]);
          return;
        }

        if (activeTool === "text") {
          const vw = window.innerWidth || 800;
          const vh = window.innerHeight || 600;
          const draftFontPx = strokeWidth <= 2 ? 15 : strokeWidth <= 4 ? 18 : 23;
          const clampedX = Math.max(
            Math.max(10, selection.x + 2),
            Math.min(x, Math.max(10, vw - 140))
          );
          const clampedY = Math.max(
            Math.max(10, selection.y + 2),
            Math.min(y, Math.max(10, vh - (draftFontPx + 16)))
          );
          const nextDraft = { x: clampedX, y: clampedY, value: "" };
          textDraftRef.current = nextDraft;
          setTextDraft(nextDraft);
          window.setTimeout(() => textInputRef.current?.focus(), 20);
          return;
        }

        e.currentTarget.setPointerCapture(e.pointerId);
        if (activeTool === "rect" || activeTool === "arrow") {
          draftActionRef.current = {
            type: activeTool,
            color: activeColor,
            strokeWidth,
            start: { x, y },
            end: { x, y },
          };
        } else if (activeTool === "pen" || activeTool === "mosaic") {
          draftActionRef.current = {
            type: activeTool,
            color: activeColor,
            strokeWidth,
            points: [{ x, y }],
          };
        }
        setDraftTick((n) => n + 1);
        return;
      }
    }

    // 3. Outside selection (when no annotations yet and activeTool === "none") OR no selection yet
    if (!selection || (activeTool === "none" && actions.length === 0)) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const candidate = !selection
        ? hoveredWindow ?? findSmallestWindowAt(x, y)
        : findSmallestWindowAt(x, y);
      dragRef.current = {
        kind: "select",
        originX: x,
        originY: y,
        snapCandidate: candidate,
        moved: false,
      };
      setIsDraggingSelection(true);
      if (selection) {
        setSelection(null);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const x = e.clientX;
    const y = e.clientY;
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;

    const drag = dragRef.current;
    if (drag) {
      if (drag.kind === "select") {
        const dist = Math.hypot(x - drag.originX, y - drag.originY);
        if (dist >= 4 || drag.moved) {
          drag.moved = true;
          const clampedX = Math.max(0, Math.min(vw, x));
          const clampedY = Math.max(0, Math.min(vh, y));
          setSelection(
            normalizeRect(drag.originX, drag.originY, clampedX, clampedY)
          );
        }
        return;
      }

      if (drag.kind === "resize") {
        const sr = drag.startRect;
        let x1 = sr.x;
        let y1 = sr.y;
        let x2 = sr.x + sr.w;
        let y2 = sr.y + sr.h;

        const cx = Math.max(0, Math.min(vw, x));
        const cy = Math.max(0, Math.min(vh, y));

        if (drag.handle.includes("w")) x1 = cx;
        if (drag.handle.includes("e")) x2 = cx;
        if (drag.handle.includes("n")) y1 = cy;
        if (drag.handle.includes("s")) y2 = cy;

        const next = normalizeRect(x1, y1, x2, y2);
        setSelection({
          x: next.x,
          y: next.y,
          w: Math.max(8, next.w),
          h: Math.max(8, next.h),
        });
        return;
      }

      if (drag.kind === "move") {
        const dx = x - drag.startX;
        const dy = y - drag.startY;
        const nx = Math.max(
          0,
          Math.min(vw - drag.startRect.w, drag.startRect.x + dx)
        );
        const ny = Math.max(
          0,
          Math.min(vh - drag.startRect.h, drag.startRect.y + dy)
        );
        setSelection({
          x: nx,
          y: ny,
          w: drag.startRect.w,
          h: drag.startRect.h,
        });
        return;
      }
    }

    const draft = draftActionRef.current;
    if (draft) {
      if (draft.type === "rect" || draft.type === "arrow") {
        draft.end = { x, y };
      } else if (draft.type === "pen") {
        draft.points?.push({ x, y });
      } else if (draft.type === "mosaic" && draft.points) {
        const prev = draft.points[draft.points.length - 1];
        const dist = prev ? Math.hypot(x - prev.x, y - prev.y) : 0;
        const stepSize = draft.strokeWidth <= 2 ? 5 : draft.strokeWidth <= 4 ? 8 : 11;
        if (prev && dist > stepSize) {
          const steps = Math.ceil(dist / stepSize);
          for (let i = 1; i <= steps; i++) {
            draft.points.push({
              x: prev.x + ((x - prev.x) * i) / steps,
              y: prev.y + ((y - prev.y) * i) / steps,
            });
          }
        } else {
          draft.points.push({ x, y });
        }
      }
      setDraftTick((n) => n + 1);
      return;
    }

    // Window Auto-Snap hover detection before manual selection exists
    if (!selection) {
      const hitWin = findSmallestWindowAt(x, y);
      setHoveredWindow((prev) => {
        if (!prev && !hitWin) return null;
        if (
          prev &&
          hitWin &&
          prev.title === hitWin.title &&
          Math.abs(prev.rect.x - hitWin.rect.x) < 0.5 &&
          Math.abs(prev.rect.y - hitWin.rect.y) < 0.5 &&
          Math.abs(prev.rect.w - hitWin.rect.w) < 0.5 &&
          Math.abs(prev.rect.h - hitWin.rect.h) < 0.5
        ) {
          return prev;
        }
        return hitWin;
      });
    }

    updateCursorAt(x, y);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const drag = dragRef.current;
    if (drag) {
      dragRef.current = null;
      setIsDraggingSelection(false);

      if (drag.kind === "select") {
        const dist = Math.hypot(e.clientX - drag.originX, e.clientY - drag.originY);
        if (!drag.moved && dist < 4) {
          // Click without dragging (< 4px): snap to window under cursor!
          if (drag.snapCandidate) {
            setSelection({ ...drag.snapCandidate.rect });
            setHoveredWindow(null);
          } else {
            setSelection(null);
          }
        } else if (selection && (selection.w < 8 || selection.h < 8)) {
          setSelection(null);
        }
      }
      updateCursorAt(e.clientX, e.clientY);
      return;
    }

    if (draftActionRef.current) {
      const finished = draftActionRef.current;
      draftActionRef.current = null;
      setActions((prev) => [...prev, finished]);
    }
  };

  const toggleTool = (tool: Exclude<ToolType, "none">) => {
    setActiveTool((prev) => (prev === tool ? "none" : tool));
  };

  useLayoutEffect(() => {
    if (!selection || isDraggingSelection || !toolbarRef.current) return;
    const el = toolbarRef.current;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w > 0 && h > 0) {
        setToolbarDims((prev) =>
          prev.w === w && prev.h === h ? prev : { w, h }
        );
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [selection, isDraggingSelection, activeTool, viewportTick]);

  useLayoutEffect(() => {
    if (!ocrState || !ocrCardRef.current) return;
    const el = ocrCardRef.current;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) {
        setOcrCardHeight((prev) => (prev === h ? prev : h));
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ocrState, viewportTick]);

  // Compute toolbar floating position & subbar direction near selection
  const getToolbarLayout = (): {
    style: React.CSSProperties;
    subAbove: boolean;
    left: number;
    top: number;
    width: number;
    height: number;
  } => {
    if (!selection) {
      return {
        style: { display: "none" },
        subAbove: false,
        left: 0,
        top: 0,
        width: 0,
        height: 0,
      };
    }
    const hasSubbar = activeTool !== "none";
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const liveRect = toolbarRef.current?.getBoundingClientRect();
    const measuredW = Math.min(
      Math.max(120, vw - 24),
      Math.ceil(liveRect?.width || 0) || toolbarDims.w || 696
    );
    const stackH =
      Math.ceil(liveRect?.height || 0) ||
      (hasSubbar ? Math.max(toolbarDims.h, 84) : toolbarDims.h || 42);

    let left = selection.x + selection.w - measuredW;
    left = Math.max(12, Math.min(left, vw - measuredW - 12));

    let top = selection.y + selection.h + 10;
    let subAbove = false;

    if (top + stackH > vh - 10) {
      const aboveTop = selection.y - stackH - 10;
      if (aboveTop >= 10) {
        top = aboveTop;
        subAbove = true;
      } else {
        top = Math.max(10, Math.min(vh - stackH - 10, selection.y + selection.h - stackH - 12));
        subAbove = true;
      }
    }

    return {
      style: { left: `${left}px`, top: `${top}px` },
      subAbove,
      left,
      top,
      width: measuredW,
      height: stackH,
    };
  };

  const toolbarLayout = getToolbarLayout();

  const getOcrCardStyle = (): React.CSSProperties => {
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const cardW = Math.min(380, vw - 24);
    const liveCardH = Math.ceil(
      ocrCardRef.current?.getBoundingClientRect().height || 0
    );
    const cardH = Math.min(vh - 24, liveCardH || ocrCardHeight || 230);

    if (!selection) {
      return {
        left: `${Math.max(12, Math.round((vw - cardW) / 2))}px`,
        top: `${Math.max(12, Math.round((vh - cardH) / 2))}px`,
      };
    }

    // Prefer right side of selection, else left, else inside/near right edge
    let left = selection.x + selection.w + 12;
    if (left + cardW > vw - 12) {
      left = selection.x - cardW - 12;
    }
    if (left < 12) {
      left = Math.max(
        12,
        Math.min(selection.x + selection.w - cardW, vw - cardW - 12)
      );
    }

    let top = Math.max(12, Math.min(selection.y, vh - cardH - 12));

    // Avoid overlapping the floating toolbar if horizontally intersecting
    if (toolbarLayout.width > 0 && !isDraggingSelection) {
      const horizOverlap =
        left < toolbarLayout.left + toolbarLayout.width + 8 &&
        left + cardW > toolbarLayout.left - 8;
      const vertOverlap =
        top < toolbarLayout.top + toolbarLayout.height + 8 &&
        top + cardH > toolbarLayout.top - 8;

      if (horizOverlap && vertOverlap) {
        const aboveToolbar = toolbarLayout.top - cardH - 10;
        const belowToolbar = toolbarLayout.top + toolbarLayout.height + 10;
        if (aboveToolbar >= 12) {
          top = aboveToolbar;
        } else if (belowToolbar + cardH <= vh - 12) {
          top = belowToolbar;
        } else {
          top = Math.max(12, Math.min(top, vh - cardH - 12));
        }
      }
    }

    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  };

  const fontSizeForDraft =
    strokeWidth <= 2 ? 15 : strokeWidth <= 4 ? 18 : 23;
  const viewportW = window.innerWidth || 800;
  const viewportH = window.innerHeight || 600;
  const draftInputLeft = textDraft
    ? Math.max(4, Math.min(textDraft.x - 7.5, viewportW - 136))
    : 0;
  const draftInputTop = textDraft
    ? Math.max(4, Math.min(textDraft.y - 3.5, viewportH - (fontSizeForDraft + 14)))
    : 0;
  const draftInputMaxWidth = Math.max(124, viewportW - draftInputLeft - 8);

  return (
    <div
      className="capture-root"
      style={{ cursor: canvasCursor }}
      onContextMenu={(e) => {
        e.preventDefault();
        handleCancel();
      }}
    >
      {!selection && (
        <div className="capture-tip-badge">
          单击自动吸附窗口 · 按住左键自由框选 · 右键或 Esc 取消截图
        </div>
      )}

      {toastMsg && <div className="capture-toast">{toastMsg}</div>}

      <canvas
        ref={canvasRef}
        className="capture-canvas"
        style={{ cursor: canvasCursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      />

      {/* Inline Text Annotation Input */}
      {textDraft && (
        <input
          ref={textInputRef}
          value={textDraft.value}
          onChange={(e) => {
            const updated = { ...textDraft, value: e.target.value };
            textDraftRef.current = updated;
            setTextDraft(updated);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commitPendingText();
            } else if (e.key === "Escape") {
              e.stopPropagation();
              textDraftRef.current = null;
              setTextDraft(null);
            }
          }}
          onBlur={commitPendingText}
          placeholder="输入批注文字..."
          style={{
            position: "fixed",
            left: draftInputLeft,
            top: draftInputTop,
            zIndex: 40,
            background: "rgba(0,0,0,0.68)",
            color: activeColor,
            border: `1.5px dashed ${activeColor}`,
            borderRadius: 6,
            padding: "2px 6px",
            fontSize: fontSizeForDraft,
            fontWeight: 600,
            outline: "none",
            minWidth: 120,
            maxWidth: draftInputMaxWidth,
          }}
        />
      )}

      {/* Inline Floating OCR Result Card (P2-3) */}
      {ocrState && (
        <div
          ref={ocrCardRef}
          className="capture-ocr-card"
          style={getOcrCardStyle()}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.stopPropagation()}
        >
          <div className="capture-ocr-header">
            <div className="capture-ocr-title">
              {ocrState.loading ? (
                <Loader2 size={14} className="cap-spin" />
              ) : (
                <ScanText size={14} />
              )}
              <span>{ocrState.loading ? "正在离线提取文字..." : "提取文字 (离线 OCR)"}</span>
              {!ocrState.loading && ocrState.text && (
                <span className="capture-ocr-meta">
                  {ocrState.text.length} 字
                </span>
              )}
            </div>
            <button
              type="button"
              className="capture-ocr-close"
              title="关闭文字卡片 (Esc)"
              onClick={() => setOcrState(null)}
            >
              <X size={14} />
            </button>
          </div>

          {ocrState.error && !ocrState.text ? (
            <div className="capture-ocr-error">{ocrState.error}</div>
          ) : (
            <textarea
              className="capture-ocr-textarea"
              value={ocrState.text}
              disabled={ocrState.loading}
              placeholder={ocrState.loading ? "正在识别选区文字..." : "可编辑或划选复制文字..."}
              onChange={(e) =>
                setOcrState((prev) =>
                  prev ? { ...prev, text: e.target.value, error: undefined } : null
                )
              }
            />
          )}

          <div className="capture-ocr-footer">
            <button
              type="button"
              className="capture-ocr-btn"
              disabled={ocrState.loading || !ocrState.text.trim()}
              onClick={handleCopyOcrText}
            >
              {ocrState.copied ? <Check size={13} /> : <Copy size={13} />}
              <span>{ocrState.copied ? "已复制" : "复制文字"}</span>
            </button>

            <button
              type="button"
              className="capture-ocr-btn primary"
              disabled={ocrState.loading || !ocrState.text.trim()}
              onClick={handleSendOcrToGemini}
            >
              <Sparkles size={13} />
              <span>✦ 发给 Gemini</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating Pro Annotation & Action Toolbar */}
      {selection &&
        !isDraggingSelection &&
        selection.w >= 8 &&
        selection.h >= 8 && (
          <div
            ref={toolbarRef}
            className={`capture-toolbar-stack ${toolbarLayout.subAbove ? "sub-above" : ""}`}
            style={toolbarLayout.style}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="capture-toolbar-pro">
              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "rect" ? "active" : ""}`}
                title="矩形框重点（再点一次返回移动选区）"
                onClick={() => toggleTool("rect")}
              >
                <Square size={15} />
              </button>

              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "arrow" ? "active" : ""}`}
                title="箭头指向"
                onClick={() => toggleTool("arrow")}
              >
                <ArrowUpRight size={16} />
              </button>

              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "pen" ? "active" : ""}`}
                title="自由画笔"
                onClick={() => toggleTool("pen")}
              >
                <Pencil size={15} />
              </button>

              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "step" ? "active" : ""}`}
                title="步骤序号标注 ①②③"
                onClick={() => toggleTool("step")}
              >
                <span className="cap-step-icon">①</span>
              </button>

              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "text" ? "active" : ""}`}
                title="添加文字说明"
                onClick={() => toggleTool("text")}
              >
                <Type size={15} />
              </button>

              <button
                type="button"
                className={`cap-tool-btn ${activeTool === "mosaic" ? "active" : ""}`}
                title="马赛克涂抹打码"
                onClick={() => toggleTool("mosaic")}
              >
                <Grid size={15} />
              </button>

              <div className="cap-divider" />

              <button
                type="button"
                className="cap-tool-btn"
                title="撤销上一步标注 (Ctrl+Z)"
                disabled={actions.length === 0}
                onClick={() => setActions((prev) => prev.slice(0, -1))}
                style={{ opacity: actions.length === 0 ? 0.35 : 1 }}
              >
                <Undo2 size={15} />
              </button>

              <button
                type="button"
                className="cap-pill-btn"
                title="离线提取图中文字 (OCR)"
                disabled={Boolean(ocrState?.loading)}
                onClick={handleExtractText}
              >
                {ocrState?.loading ? (
                  <Loader2 size={13.5} className="cap-spin" />
                ) : (
                  <ScanText size={13.5} />
                )}
                <span>提取文字</span>
              </button>

              <button
                type="button"
                className="cap-pill-btn"
                title="将截图钉在桌面置顶参考"
                onClick={handlePinImage}
              >
                <Pin size={13.5} />
                <span>钉图</span>
              </button>

              <button
                type="button"
                className="cap-pill-btn"
                title="保存截图到本地 (Ctrl+S)"
                onClick={handleSaveImage}
              >
                <Download size={13.5} />
                <span>保存</span>
              </button>

              <button
                type="button"
                className="cap-pill-btn"
                title="复制截图到剪贴板 (Ctrl+C)"
                onClick={handleCopyImage}
              >
                <Copy size={13.5} />
                <span>复制</span>
              </button>

              <button
                type="button"
                className="cap-tool-btn"
                title="取消截图 (Esc)"
                onClick={handleCancel}
              >
                <X size={16} />
              </button>

              <div className="cap-divider" />

              <button
                type="button"
                className="cap-action-btn fill"
                title="将编辑后的截图放入悬浮窗输入框，可继续打字补充要求 (Enter)"
                onClick={() => handleComplete("fill")}
              >
                <Check size={14} />
                <span>带入输入框</span>
              </button>

              <button
                type="button"
                className="cap-action-btn send"
                title="直接将截图作为输入发送给 Gemini 立即解答 (Ctrl+Enter)"
                onClick={() => handleComplete("send")}
              >
                <Zap size={13.5} />
                <span>一键直发</span>
              </button>
            </div>

            {/* Stroke Width (2 | 4 | 7) & Color Palette Sub-bar */}
            {activeTool !== "none" && (
              <div className="capture-style-subbar">
                {STROKE_WIDTHS.map((w) => {
                  const dotPx = w === 2 ? 5 : w === 4 ? 8 : 11;
                  return (
                    <button
                      key={w}
                      type="button"
                      className={`cap-stroke-btn ${strokeWidth === w ? "active" : ""}`}
                      title={w === 2 ? "细线条" : w === 4 ? "中线条" : "粗线条"}
                      onClick={() => setStrokeWidth(w)}
                    >
                      <span
                        className="cap-stroke-dot"
                        style={{ width: dotPx, height: dotPx }}
                      />
                    </button>
                  );
                })}

                <div className="cap-divider" />

                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`cap-color-dot ${activeColor === c ? "active" : ""}`}
                    style={{ background: c }}
                    onClick={() => setActiveColor(c)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
    </div>
  );
};
