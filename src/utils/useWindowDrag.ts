import React, { useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useCompanionStore } from "../store/useCompanionStore";
import { ExpandDirection, ExpandHorizontal } from "../types";

interface UseWindowDragOptions {
  isExpanded: boolean;
  onClickWithoutDrag?: () => void;
}

interface DragUpdateResult {
  dist: number;
  expandDirection: ExpandDirection;
  expandHorizontal: ExpandHorizontal;
  flipped: boolean;
}

export function useWindowDrag({ isExpanded, onClickWithoutDrag }: UseWindowDragOptions) {
  const dragSessionRef = useRef<{
    pointerId: number;
    startScreenX: number;
    startScreenY: number;
    captured: boolean;
    maxDist: number;
    rafPending: boolean;
  } | null>(null);

  const applyDragResult = useCallback(
    (res: DragUpdateResult | number): number => {
      if (typeof res === "number") {
        return res;
      }
      if (isExpanded && res) {
        const st = useCompanionStore.getState();
        if (
          res.flipped ||
          res.expandDirection !== st.expandDirection ||
          res.expandHorizontal !== st.expandHorizontal
        ) {
          flushSync(() => {
            st.setLayoutInfo(
              res.expandDirection,
              res.expandHorizontal,
              st.dockedSide
            );
          });
        }
      }
      return res?.dist ?? 0;
    },
    [isExpanded]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;

      const target = e.target as HTMLElement;
      if (isExpanded) {
        const forceDrag = Boolean(target.closest("[data-force-drag]"));
        const interactive = Boolean(
          target.closest(
            'button, input, textarea, select, a, label, summary, [role="button"], [data-no-drag]'
          )
        );
        if (interactive && !forceDrag) {
          return;
        }
      }

      dragSessionRef.current = {
        pointerId: e.pointerId,
        startScreenX: e.screenX,
        startScreenY: e.screenY,
        captured: false,
        maxDist: 0,
        rafPending: false,
      };

      invoke("begin_window_drag").catch(() => {});
    },
    [isExpanded]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const sess = dragSessionRef.current;
      if (!sess || sess.pointerId !== e.pointerId) return;

      if (!sess.captured) {
        const moveDist = Math.hypot(
          e.screenX - sess.startScreenX,
          e.screenY - sess.startScreenY
        );
        if (moveDist < 3) {
          return;
        }
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        sess.captured = true;
      }

      if (sess.rafPending) return;

      sess.rafPending = true;
      requestAnimationFrame(async () => {
        const current = dragSessionRef.current;
        if (!current) return;
        try {
          const res = await invoke<DragUpdateResult | number>("update_window_drag");
          const dist = applyDragResult(res);
          if (dragSessionRef.current) {
            dragSessionRef.current.maxDist = Math.max(
              dragSessionRef.current.maxDist,
              dist
            );
          }
        } catch {
          // ignore
        } finally {
          if (dragSessionRef.current) {
            dragSessionRef.current.rafPending = false;
          }
        }
      });
    },
    [applyDragResult]
  );

  const finishPointerSession = useCallback(
    async (e: React.PointerEvent<HTMLElement>, allowClick: boolean) => {
      const sess = dragSessionRef.current;
      if (!sess || sess.pointerId !== e.pointerId) return;
      dragSessionRef.current = null;

      if (sess.captured) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }

      let finalDist = sess.maxDist;
      if (sess.captured) {
        try {
          const res = await invoke<DragUpdateResult | number>("update_window_drag");
          const d = applyDragResult(res);
          finalDist = Math.max(finalDist, d);
        } catch {
          // ignore
        }
      }

      const st = useCompanionStore.getState();
      try {
        const dockedSide = await invoke<string | null>("end_window_drag", {
          isExpanded,
          edgeAutoHide: st.settings.edgeAutoHide,
        });
        if (!isExpanded) {
          st.setLayoutInfo(st.expandDirection, st.expandHorizontal, dockedSide);
        }
      } catch {
        // ignore
      }

      if (allowClick && finalDist < 6 && onClickWithoutDrag) {
        onClickWithoutDrag();
      }
    },
    [applyDragResult, isExpanded, onClickWithoutDrag]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      finishPointerSession(e, true);
    },
    [finishPointerSession]
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      finishPointerSession(e, false);
    },
    [finishPointerSession]
  );

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
  };
}
