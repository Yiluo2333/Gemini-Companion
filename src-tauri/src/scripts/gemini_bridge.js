(function () {
  if (window !== window.top) return;
  const host = location.hostname;
  const isGeminiHost = host.endsWith("gemini.google.com");
  const isNotebookHost =
    host.endsWith("notebook.google.com") || host.endsWith("notebooklm.google.com");
  if (!isGeminiHost && !isNotebookHost) return;
  if (window.__GEMINI_COMPANION_BRIDGE__) return;

  // Keep target="_blank" / window.open inside this same bridged WebView
  const origOpen = window.open;
  window.open = function (url, target, features) {
    if (
      typeof url === "string" &&
      (url.includes("gemini.google.com") ||
        url.includes("notebook.google.com") ||
        url.includes("notebooklm.google.com"))
    ) {
      location.href = url;
      return window;
    }
    return origOpen ? origOpen.call(window, url, target, features) : null;
  };

  // Prevent document.hidden throttling when window is in background
  try {
    Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
    Object.defineProperty(document, "visibilityState", {
      get: () => "visible",
      configurable: true,
    });
  } catch {
    // ignore
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitForCondition(predicate, timeoutMs = 3000, intervalMs = 100) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const res = predicate();
        if (res) return res;
      } catch {
        // ignore transient DOM error
      }
      await sleep(intervalMs);
    }
    return null;
  }

  function emitEvent(eventName, payload) {
    try {
      if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.emit) {
        window.__TAURI__.event.emit(eventName, payload);
        return;
      }
      if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
        window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
          event: eventName,
          payload,
        });
      }
    } catch (err) {
      console.warn("[GeminiBridge] emit error:", err);
    }
  }

  function normalizeComparableUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    try {
      const u = new URL(rawUrl, location.origin);
      const cleanPath = u.pathname.replace(/\/+$/, "") || "/";
      return `${u.origin}${cleanPath}`;
    } catch {
      return rawUrl.trim().replace(/\/+$/, "");
    }
  }

  function isGenericHomeUrl(rawUrl) {
    const norm = normalizeComparableUrl(rawUrl);
    return (
      !norm ||
      norm === "https://gemini.google.com/app" ||
      norm === "https://gemini.google.com/" ||
      norm === "https://notebook.google.com/" ||
      norm === "https://notebooklm.google.com/"
    );
  }

  const ICON_LIGATURES = new Set([
    "check",
    "done",
    "lock",
    "lock_outline",
    "lock_person",
    "arrow_right",
    "chevron_right",
    "keyboard_arrow_right",
    "keyboard_arrow_down",
    "expand_more",
    "auto_awesome",
    "spark",
    "bolt",
    "psychology",
    "chat_bubble",
    "more_vert",
    "push_pin",
    "edit",
    "delete",
    "volume_up",
    "stop",
    "content_copy",
    "thumb_up",
    "thumb_down",
    "share",
    "refresh",
  ]);

  function extractLeafParts(el) {
    if (!el) return [];
    if (typeof document.createTreeWalker !== "function") {
      const raw = el.innerText || el.textContent || "";
      return String(raw)
        .split(/\r?\n/)
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter((s) => s.length > 0 && !ICON_LIGATURES.has(s.toLowerCase()));
    }
    const parts = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (
          parent.closest(
            "gem-icon, mat-icon, svg, .mat-icon, .google-symbols, .lumi-symbols, .cdk-visually-hidden, style, script"
          )
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        const txt = (node.nodeValue || "").replace(/\s+/g, " ").trim();
        if (!txt || ICON_LIGATURES.has(txt.toLowerCase())) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let cur;
    while ((cur = walker.nextNode())) {
      const lines = (cur.nodeValue || "")
        .split(/\r?\n/)
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter((s) => s.length > 0 && !ICON_LIGATURES.has(s.toLowerCase()));
      parts.push(...lines);
    }
    return parts;
  }

  function extractCleanLines(el) {
    return extractLeafParts(el);
  }

  function extractPureModelName(parts) {
    if (!parts || parts.length === 0) return "";
    const joined = parts.join(" ").replace(/\s+/g, " ").trim();
    if (/^auto\b/i.test(parts[0]) || /^auto\b/i.test(joined)) {
      return "Auto";
    }
    // Match versioned model names like "4 Hydrogen", "4 Neon", "4 Carbon", "2.5 Flash", "2.5 Pro", "2.5 Flash-Lite"
    const verMatch = joined.match(
      /\b(\d+(?:\.\d+)?\s+(?:Hydrogen|Neon|Carbon|Flash(?:-Lite)?|Pro|Ultra|Thinking|Experimental)(?:\s+[A-Za-z0-9.-]+)?)\b/i
    );
    if (verMatch) {
      return verMatch[1].trim();
    }
    // Match future versioned Gemini models on individual lines (e.g. "4 Argon", "4 Potassium", "5 Nova")
    for (const p of parts) {
      const trimmed = p.trim();
      if (/^\d+(?:\.\d+)?\s+[A-Z][A-Za-z0-9.-]{0,18}$/.test(trimmed)) {
        return trimmed;
      }
    }
    // Match standalone model codenames or localized labels
    const codeMatch = joined.match(
      /\b(Hydrogen|Neon|Carbon|Argon|Potassium|Deep\s+Research|Flash(?:-Lite)?|Pro|Ultra|Thinking)\b/i
    );
    if (codeMatch && parts.length >= 2) {
      const candidate = parts.find((p) =>
        new RegExp(`\\b${codeMatch[1]}\\b`, "i").test(p)
      );
      if (candidate && candidate.length <= 28) return candidate;
      return codeMatch[1];
    }
    if (
      parts.length >= 2 &&
      parts[1].length <= 28 &&
      !/adapts|efficient|balanced|thorough|日常|复杂|推理|最快/i.test(parts[1])
    ) {
      return parts[1];
    }
    return parts[0].slice(0, 28);
  }

  function findComposer() {
    if (isNotebookHost) {
      const nbSelectors = [
        "textarea.query-box-input",
        "chat-panel textarea",
        'textarea[placeholder*="Ask" i]',
        'textarea[placeholder*="提问"]',
        'textarea[placeholder*="开始输入"]',
        "query-box textarea",
        'div[role="textbox"][contenteditable="true"]',
        "textarea",
      ];
      for (const sel of nbSelectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
    }

    const selectors = [
      'rich-textarea div.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label*="Gemini"]',
      "textarea.query-box-input",
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findSendButton() {
    if (isNotebookHost) {
      const nbBtns = [
        "query-box button[type='submit']",
        "button.submit-button",
        'chat-panel button[aria-label*="Submit" i]',
        'chat-panel button[aria-label*="Send" i]',
        'button[aria-label*="提交"]',
        'button[aria-label*="发送"]',
      ];
      for (const sel of nbBtns) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      }
    }

    const selectors = [
      "button.send-button:not(.stop)",
      'button[aria-label*="Send message" i]',
      'button[aria-label*="Send" i]',
      'button[aria-label*="Submit" i]',
      'button[aria-label*="发送"]',
      'button[data-mat-icon-name="send"]',
    ];
    for (const sel of selectors) {
      const btns = Array.from(document.querySelectorAll(sel));
      for (const b of btns) {
        if (b.offsetParent !== null) return b;
      }
    }
    return null;
  }

  function isButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute("aria-disabled") === "true") return false;
    if (btn.classList.contains("mat-mdc-button-disabled")) return false;
    return true;
  }

  function isGeneratingNow() {
    const stopSelectors = [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      "button.stop-button",
      "button.send-button.stop",
      ".blue-circle.stop-icon",
      '[data-test-id*="stop" i] button',
      'button[data-test-id*="stop" i]',
      'button mat-icon[fonticon="stop"]',
      'button mat-icon[data-mat-icon-name="stop"]',
      "chat-panel mat-spinner",
      "model-response mat-progress-spinner",
      'model-response [aria-label*="Loading" i]',
      'model-response [aria-label*="加载"]',
      'bard-avatar[aria-busy="true"]',
      "bard-avatar.thinking",
      "model-response mat-progress-bar",
      ".response-container-content .loading-spinner",
      'model-thoughts [aria-busy="true"]',
      'model-response [aria-busy="true"]',
      ".loading-dots",
      ".thinking-progress-indicator",
    ];
    for (const sel of stopSelectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (el && el.offsetParent !== null) return true;
      }
    }
    return false;
  }

  function detectWebErrorBanner() {
    const errSelectors = [
      "mat-snack-bar-container simple-snack-bar",
      "mat-snack-bar-container .mdc-snackbar__label",
      ".error-banner",
      "model-response .error-message",
      "chat-window [role='alert']:not(.cdk-visually-hidden)",
    ];
    for (const sel of errSelectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) {
        const txt = extractCleanLines(el).join(" ").trim();
        if (txt && txt.length >= 4 && txt.length <= 260) {
          return txt;
        }
      }
    }
    return "";
  }

  function getResponseElements() {
    if (isNotebookHost) {
      const nb = Array.from(
        document.querySelectorAll(
          ".to-user-container, chat-message.model-message, [data-message-author='model']"
        )
      );
      if (nb.length > 0) return nb;
    }
    const primary = Array.from(
      document.querySelectorAll("model-response")
    );
    if (primary.length > 0) return primary;
    const secondary = Array.from(
      document.querySelectorAll(".model-response-text, message-content.model-response-text")
    );
    if (secondary.length > 0) return secondary;
    return Array.from(
      document.querySelectorAll('[data-message-author-role="model"], .response-container')
    );
  }

  function getUserQueryElements() {
    if (isNotebookHost) {
      const nb = Array.from(
        document.querySelectorAll(
          ".from-user-container, chat-message.user-message, [data-message-author='user']"
        )
      );
      return nb.filter(
        (el) =>
          !nb.some(
            (other) => other !== el && typeof other.contains === "function" && other.contains(el)
          )
      );
    }
    const primary = Array.from(document.querySelectorAll("user-query"));
    if (primary.length > 0) return primary;
    const raw = Array.from(
      document.querySelectorAll(
        'user-query, [data-message-author-role="user"], .user-query-container'
      )
    );
    return raw.filter(
      (el) =>
        !raw.some(
          (other) => other !== el && typeof other.contains === "function" && other.contains(el)
        )
    );
  }

  function isStrictlyFollowingInDom(refNode, targetNode) {
    if (!refNode || !targetNode || refNode === targetNode) return false;
    if (typeof refNode.contains === "function" && refNode.contains(targetNode)) return false;
    if (typeof targetNode.contains === "function" && targetNode.contains(refNode)) return false;
    if (typeof refNode.compareDocumentPosition === "function") {
      const disconnectedBit =
        typeof Node !== "undefined" && Node.DOCUMENT_POSITION_DISCONNECTED
          ? Node.DOCUMENT_POSITION_DISCONNECTED
          : 1;
      const followingBit =
        typeof Node !== "undefined" && Node.DOCUMENT_POSITION_FOLLOWING
          ? Node.DOCUMENT_POSITION_FOLLOWING
          : 4;
      const pos = refNode.compareDocumentPosition(targetNode);
      if ((pos & disconnectedBit) !== 0) return false;
      return (pos & followingBit) !== 0;
    }
    return true;
  }

  // ---- Serialized Menu Overlay Lock + Model & Thinking Discovery / Switching ----
  let overlayLockChain = Promise.resolve();
  let hasEmittedModelsOnce = false;
  function runWithOverlayLock(taskFn) {
    const next = overlayLockChain.then(taskFn, taskFn);
    overlayLockChain = next.catch(() => {});
    return next;
  }

  function findModelMenuTrigger() {
    if (isNotebookHost) return null;
    const selectors = [
      "bard-mode-switcher button",
      '[data-test-id="bard-mode-menu-button"]',
      "button.input-area-switch",
      '[aria-haspopup="menu"][aria-label*="mode" i]',
      '[aria-haspopup="menu"][aria-label*="model" i]',
      '[aria-haspopup="menu"][aria-label*="模型"]',
      '[aria-haspopup="menu"][aria-label*="模式"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) return el;
    }
    const buttons = Array.from(document.querySelectorAll("button[aria-haspopup='menu']"));
    for (const b of buttons) {
      if (b.offsetParent === null) continue;
      const lines = extractCleanLines(b);
      if (lines.length >= 1 && lines[0].length <= 28) {
        if (
          /^(Auto|4?\s*Hydrogen|4?\s*Neon|4?\s*Carbon|4?\s*Argon|4?\s*Potassium|2\.5\s*(Flash|Pro)|Gemini|Flash|Pro|Thinking|快速|思考)/i.test(
            lines[0]
          )
        ) {
          return b;
        }
      }
    }
    return null;
  }

  function detectCurrentModelBadge() {
    if (isNotebookHost) return "Notebook";
    const trigger = findModelMenuTrigger();
    if (!trigger) return "";
    const parts = extractLeafParts(trigger);
    return extractPureModelName(parts);
  }

  const MENU_OVERLAY_ITEM_SELECTOR =
    '.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane .mat-mdc-menu-item, .cdk-overlay-pane button';

  function isOverlayPaneVisible(pane) {
    if (!pane) return false;
    if (pane.hidden || (typeof pane.getAttribute === "function" && pane.getAttribute("aria-hidden") === "true")) {
      return false;
    }
    const style = pane.style;
    if (style && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
    if (pane.offsetParent !== null) return true;
    if (typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(pane);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
        if (cs && cs.position === "fixed") return true;
      } catch {
        // ignore
      }
    }
    if (typeof pane.getClientRects === "function") {
      try {
        const rects = pane.getClientRects();
        if (rects && rects.length > 0) return true;
      } catch {
        // ignore
      }
    }
    return false;
  }

  function isPeriodicElementButtonText(txt) {
    return /^\d+\s+[A-Z][a-z]?$/.test(txt);
  }

  function findPeriodicTableOverlay() {
    const panes = Array.from(document.querySelectorAll(".cdk-overlay-pane")).filter((p) =>
      isOverlayPaneVisible(p)
    );
    for (const pane of panes) {
      const paneText = (pane.textContent || pane.innerText || "").replace(/\s+/g, " ");
      if (/periodic\s+table/i.test(paneText)) {
        return pane;
      }
      if (
        (typeof pane.matches === "function" &&
          pane.matches('mat-dialog-container, [role="dialog"]')) ||
        (typeof pane.querySelector === "function" &&
          pane.querySelector('mat-dialog-container, [role="dialog"]'))
      ) {
        return pane;
      }
      if (typeof pane.querySelectorAll === "function") {
        const btns = Array.from(pane.querySelectorAll("button"));
        let elemCount = 0;
        for (const b of btns) {
          const rawTxt = (b.textContent || b.innerText || "").replace(/\s+/g, " ").trim();
          const matched =
            isPeriodicElementButtonText(rawTxt) ||
            isPeriodicElementButtonText(extractLeafParts(b).join(" ").trim());
          if (matched) {
            elemCount += 1;
            if (elemCount >= 15) return pane;
          }
        }
      }
    }
    return null;
  }

  function dispatchMenuClick(el) {
    if (!el) return;
    const downInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: 1,
    };
    const upInit = {
      ...downInit,
      buttons: 0,
    };
    try {
      if (typeof PointerEvent === "function" && typeof el.dispatchEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerdown", downInit));
      }
    } catch {
      // ignore
    }
    try {
      if (typeof MouseEvent === "function" && typeof el.dispatchEvent === "function") {
        el.dispatchEvent(new MouseEvent("mousedown", downInit));
      }
    } catch {
      // ignore
    }
    try {
      if (typeof PointerEvent === "function" && typeof el.dispatchEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerup", upInit));
      }
    } catch {
      // ignore
    }
    try {
      if (typeof MouseEvent === "function" && typeof el.dispatchEvent === "function") {
        el.dispatchEvent(new MouseEvent("mouseup", upInit));
      }
    } catch {
      // ignore
    }
    if (typeof el.click === "function") {
      el.click();
    } else if (typeof MouseEvent === "function" && typeof el.dispatchEvent === "function") {
      el.dispatchEvent(new MouseEvent("click", upInit));
    }
  }

  async function dismissPeriodicTableOverlay() {
    const ptPane = findPeriodicTableOverlay();
    if (!ptPane) return;

    let closeBtn = null;
    if (typeof ptPane.querySelector === "function") {
      try {
        closeBtn = ptPane.querySelector(
          'button[aria-label*="Close" i], button[aria-label*="关闭"], [mat-dialog-close], button.close-button'
        );
      } catch {
        // fallback to manual button scan below if selector engine rejects CSS4 case flag
      }
    }

    if (!closeBtn && typeof ptPane.querySelectorAll === "function") {
      const allBtns = Array.from(ptPane.querySelectorAll("button"));
      for (const btn of allBtns) {
        const aria = (
          (typeof btn.getAttribute === "function" && btn.getAttribute("aria-label")) ||
          ""
        ).toLowerCase();
        const hasDialogClose =
          typeof btn.hasAttribute === "function" &&
          (btn.hasAttribute("mat-dialog-close") || btn.hasAttribute("matdialogclose"));
        const cls = typeof btn.className === "string" ? btn.className.toLowerCase() : "";
        if (
          aria.includes("close") ||
          aria.includes("关闭") ||
          hasDialogClose ||
          cls.includes("close-button") ||
          cls.includes("close-btn")
        ) {
          closeBtn = btn;
          break;
        }

        const rawTxt = (btn.textContent || btn.innerText || "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();
        const iconEls =
          typeof btn.querySelectorAll === "function"
            ? Array.from(
                btn.querySelectorAll(
                  "mat-icon, .mat-icon, .google-symbols, [data-mat-icon-name], [fonticon]"
                )
              )
            : [];
        const iconTokens = iconEls
          .map(
            (n) =>
              `${(typeof n.getAttribute === "function" && n.getAttribute("data-mat-icon-name")) || ""} ${
                (typeof n.getAttribute === "function" && n.getAttribute("fonticon")) || ""
              } ${n.textContent || ""}`
          )
          .join(" ")
          .toLowerCase();

        if (
          rawTxt === "close" ||
          rawTxt === "×" ||
          rawTxt === "\u00d7" ||
          rawTxt === "✕" ||
          rawTxt === "✖" ||
          rawTxt === "clear" ||
          /\b(close|clear)\b/.test(iconTokens)
        ) {
          closeBtn = btn;
          break;
        }
      }

      // Fallback: first header <button> near "The Periodic Table of Gemini" (non-element button)
      if (!closeBtn) {
        let headerBtn = null;
        if (typeof ptPane.querySelector === "function") {
          try {
            headerBtn = ptPane.querySelector(
              "header button, [mat-dialog-title] button, .dialog-header button, .modal-header button"
            );
          } catch {
            // ignore
          }
        }
        if (headerBtn) {
          closeBtn = headerBtn;
        } else {
          for (const btn of allBtns) {
            const rawTxt = (btn.textContent || btn.innerText || "").replace(/\s+/g, " ").trim();
            if (!/^\d+\s*[A-Za-z]{1,3}$/.test(rawTxt) && rawTxt.length <= 12) {
              closeBtn = btn;
              break;
            }
          }
        }
      }
    }

    if (closeBtn) {
      dispatchMenuClick(closeBtn);
    }

    const escInit = {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true,
    };
    try {
      if (typeof KeyboardEvent === "function" && typeof ptPane.dispatchEvent === "function") {
        ptPane.dispatchEvent(new KeyboardEvent("keydown", escInit));
      }
    } catch {
      // ignore
    }
    try {
      if (
        typeof KeyboardEvent === "function" &&
        document.body &&
        typeof document.body.dispatchEvent === "function"
      ) {
        document.body.dispatchEvent(new KeyboardEvent("keydown", escInit));
      }
    } catch {
      // ignore
    }

    await waitForCondition(() => !findPeriodicTableOverlay(), 450, 50);
  }

  async function closeOpenOverlays() {
    if (findPeriodicTableOverlay()) {
      await dismissPeriodicTableOverlay();
      return;
    }
    const backdrops = Array.from(document.querySelectorAll(".cdk-overlay-backdrop")).filter(
      (b) => !b.hidden && (!b.style || b.style.display !== "none")
    );
    backdrops.forEach((b) => {
      try {
        b.click();
      } catch {
        // ignore
      }
    });
    try {
      if (
        typeof KeyboardEvent === "function" &&
        document.body &&
        typeof document.body.dispatchEvent === "function"
      ) {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            which: 27,
            bubbles: true,
            cancelable: true,
          })
        );
      }
    } catch {
      // ignore
    }
  }

  async function openCleanModelMenu(trigger) {
    if (!trigger) return;
    if (findPeriodicTableOverlay()) {
      await dismissPeriodicTableOverlay();
      await sleep(60);
    }

    trigger.click();
    await waitForCondition(
      () => document.querySelector(MENU_OVERLAY_ITEM_SELECTOR),
      600,
      50
    );
    await sleep(120);

    if (findPeriodicTableOverlay()) {
      await dismissPeriodicTableOverlay();
      await sleep(80);
      trigger.click();
      await waitForCondition(
        () => document.querySelector(MENU_OVERLAY_ITEM_SELECTOR),
        600,
        50
      );
      await sleep(120);
    }
  }

  function hasOpenOverlayMenuItems() {
    const els = Array.from(document.querySelectorAll(MENU_OVERLAY_ITEM_SELECTOR));
    return els.some(
      (el) =>
        el.offsetParent !== null &&
        !(typeof el.closest === "function" && el.closest("mat-snack-bar-container"))
    );
  }

  function hasVisibleOverlayPane() {
    if (findPeriodicTableOverlay()) return true;
    const panes = Array.from(document.querySelectorAll(".cdk-overlay-pane"));
    return panes.some(
      (p) =>
        isOverlayPaneVisible(p) &&
        !(typeof p.querySelector === "function" && p.querySelector("mat-snack-bar-container")) &&
        Boolean(
          typeof p.querySelector === "function"
            ? p.querySelector(
                '[role="menu"], [role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-panel, .mat-mdc-menu-item, [role="dialog"], mat-dialog-container, button'
              )
            : true
        )
    );
  }

  function isModelAlreadyActive(curBadge, targetModel) {
    if (!curBadge || !targetModel) return false;
    const cur = String(curBadge).trim().toLowerCase();
    const norm = String(targetModel).trim().toLowerCase();
    if (!cur || !norm) return false;
    return cur === norm || norm.endsWith(" " + cur) || cur.endsWith(" " + norm);
  }

  function resolveActiveBadgeFromModels(models, fallbackBadge) {
    const activeM = models.find((m) => m.selected);
    if (activeM) return activeM.badge;
    const cur = String(fallbackBadge || detectCurrentModelBadge() || "").trim();
    if (!cur) return "";
    const curLower = cur.toLowerCase();
    const bySuffix = models.find(
      (m) =>
        m.badge.toLowerCase() === curLower ||
        m.badge.toLowerCase().endsWith(" " + curLower)
    );
    return bySuffix ? bySuffix.badge : cur;
  }

  function inspectMenuItemFlags(el) {
    const rawHtml = (el.innerHTML || "").toLowerCase();
    const iconTexts = Array.from(
      el.querySelectorAll("mat-icon, .mat-icon, .google-symbols, [data-mat-icon-name]")
    )
      .map(
        (n) =>
          `${n.getAttribute("data-mat-icon-name") || ""} ${n.getAttribute("fonticon") || ""} ${
            n.textContent || ""
          }`
      )
      .join(" ")
      .toLowerCase();

    const locked =
      iconTexts.includes("lock") ||
      rawHtml.includes('"lock"') ||
      el.getAttribute("aria-disabled") === "true";

    const selected =
      el.getAttribute("aria-checked") === "true" ||
      el.classList.contains("is-selected") ||
      el.classList.contains("mdc-list-item--selected") ||
      iconTexts.includes("check") ||
      iconTexts.includes("done");

    return { locked, selected };
  }

  function parseOpenModelPanels() {
    const ptOverlay = findPeriodicTableOverlay();
    const ptExcluded =
      ptOverlay && typeof ptOverlay.querySelectorAll === "function"
        ? new Set(
            Array.from(
              ptOverlay.querySelectorAll(
                '[role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-item, button, *'
              )
            )
          )
        : null;

    const items = Array.from(document.querySelectorAll(MENU_OVERLAY_ITEM_SELECTOR)).filter(
      (el) => {
        if (el.offsetParent === null) return false;
        if (
          ptOverlay &&
          (ptOverlay === el ||
            (ptExcluded && ptExcluded.has(el)) ||
            (typeof ptOverlay.contains === "function" && ptOverlay.contains(el)))
        ) {
          return false;
        }
        if (
          typeof el.closest === "function" &&
          el.closest('[role="dialog"], mat-dialog-container')
        ) {
          return false;
        }
        return true;
      }
    );

    const models = [];
    const thinkingLevels = [];
    let thinkingTrigger = null;
    const seenModels = new Set();
    const seenThinking = new Set();

    for (const item of items) {
      const lines = extractCleanLines(item);
      if (lines.length === 0) continue;
      const title = lines[0];
      const subtitle = lines.slice(1).join(" · ");

      if (/^(thinking\s*level|思考级别|思考程度|思考深度)/i.test(title)) {
        thinkingTrigger = item;
        continue;
      }

      if (/^(low|medium|high|minimal|低|中|高)$/i.test(title)) {
        const key = title.toLowerCase();
        if (!seenThinking.has(key)) {
          seenThinking.add(key);
          const { selected } = inspectMenuItemFlags(item);
          thinkingLevels.push({
            id: title,
            title,
            subtitle,
            selected,
            _el: item,
          });
        }
        continue;
      }

      if (/^(upgrade|get gemini|try gemini|learn more|manage|升级|了解详情)/i.test(title)) {
        continue;
      }

      if (title.length > 42) continue;
      const pureName = extractPureModelName(lines);
      if (!pureName) continue;
      const key = pureName.toLowerCase();
      if (seenModels.has(key)) continue;
      seenModels.add(key);

      const { locked, selected } = inspectMenuItemFlags(item);
      models.push({
        id: pureName,
        title: pureName,
        subtitle: "",
        badge: pureName,
        locked,
        selected,
        _el: item,
      });
    }

    return { models, thinkingLevels, thinkingTrigger };
  }

  function discoverModelsInternal() {
    if (isNotebookHost) return Promise.resolve();
    return runWithOverlayLock(async () => {
      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        let parsed = parseOpenModelPanels();
        if (parsed.thinkingTrigger && parsed.thinkingLevels.length === 0) {
          try {
            if (typeof MouseEvent === "function") {
              parsed.thinkingTrigger.dispatchEvent(
                new MouseEvent("mouseenter", { bubbles: true, cancelable: true, view: window })
              );
            }
          } catch {
            // ignore
          }
          dispatchMenuClick(parsed.thinkingTrigger);
          await sleep(150);
          const subParsed = parseOpenModelPanels();
          if (subParsed.thinkingLevels.length > 0) {
            parsed.thinkingLevels = subParsed.thinkingLevels;
          }
        }

        await closeOpenOverlays();
        await sleep(60);

        const cleanModels = parsed.models.map(({ _el, ...rest }) => rest);
        const cleanThinking = parsed.thinkingLevels.map(({ _el, ...rest }) => rest);

        if (cleanModels.length > 0) {
          hasEmittedModelsOnce = true;
          const activeT = cleanThinking.find((t) => t.selected);
          emitEvent("gemini-models-state", {
            models: cleanModels,
            activeBadge: resolveActiveBadgeFromModels(cleanModels),
            thinkingLevels: cleanThinking,
            activeThinkingLevel: activeT ? activeT.id : undefined,
          });
        }
      } catch (e) {
        console.warn("[GeminiBridge] discoverModels error:", e);
        await closeOpenOverlays();
      }
    });
  }

  function switchModelInternal(modelTarget) {
    if (!modelTarget || isNotebookHost) return Promise.resolve();
    return runWithOverlayLock(async () => {
      const norm = String(modelTarget).trim().toLowerCase();
      if (!norm) return;

      const cur = detectCurrentModelBadge();
      if (cur && isModelAlreadyActive(cur, modelTarget)) {
        reportStatusInternal(true);
        return;
      }

      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        const { models, thinkingLevels } = parseOpenModelPanels();
        const match = models.find((m) => {
          const idL = m.id.toLowerCase();
          const titleL = m.title.toLowerCase();
          const badgeL = m.badge.toLowerCase();
          return (
            idL === norm ||
            titleL === norm ||
            badgeL === norm ||
            idL.endsWith(" " + norm) ||
            badgeL.endsWith(" " + norm) ||
            norm.endsWith(" " + idL) ||
            `${m.title} ${m.subtitle}`.toLowerCase().includes(norm)
          );
        });

        if (match && !match.locked && match._el) {
          dispatchMenuClick(match._el);
          await waitForCondition(
            () =>
              !document.querySelector(
                '.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane .mat-mdc-menu-item'
              ) && !hasOpenOverlayMenuItems(),
            500,
            50
          );
          if (hasVisibleOverlayPane()) {
            await closeOpenOverlays();
          }
        } else {
          await closeOpenOverlays();
        }

        const cleanModels = models.map(({ _el, ...rest }) => ({
          ...rest,
          selected: match ? rest.id === match.id : rest.selected,
        }));
        if (cleanModels.length > 0) {
          hasEmittedModelsOnce = true;
          emitEvent("gemini-models-state", {
            models: cleanModels,
            activeBadge: match ? match.badge : resolveActiveBadgeFromModels(cleanModels),
            thinkingLevels: thinkingLevels.map(({ _el, ...r }) => r),
          });
        }
        setTimeout(() => reportStatusInternal(true), 180);
      } catch (e) {
        console.warn("[GeminiBridge] switchModel error:", e);
        await closeOpenOverlays();
      }
    });
  }

  function setThinkingLevelInternal(levelTarget) {
    if (!levelTarget || isNotebookHost) return Promise.resolve();
    return runWithOverlayLock(async () => {
      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        let parsed = parseOpenModelPanels();
        if (parsed.thinkingTrigger && parsed.thinkingLevels.length === 0) {
          try {
            if (typeof MouseEvent === "function") {
              parsed.thinkingTrigger.dispatchEvent(
                new MouseEvent("mouseenter", { bubbles: true, cancelable: true, view: window })
              );
            }
          } catch {
            // ignore
          }
          dispatchMenuClick(parsed.thinkingTrigger);
          await sleep(160);
          const subParsed = parseOpenModelPanels();
          if (subParsed.thinkingLevels.length > 0) {
            parsed.thinkingLevels = subParsed.thinkingLevels;
          }
          if (subParsed.models.length > 0) {
            parsed.models = subParsed.models;
          }
        }

        const norm = String(levelTarget).trim().toLowerCase();
        const match = parsed.thinkingLevels.find((t) => t.title.toLowerCase() === norm);
        if (match && match._el) {
          dispatchMenuClick(match._el);
          await waitForCondition(
            () =>
              !document.querySelector(
                '.cdk-overlay-pane [role="menuitem"], .cdk-overlay-pane [role="menuitemradio"], .cdk-overlay-pane .mat-mdc-menu-item'
              ) && !hasOpenOverlayMenuItems(),
            500,
            50
          );
          if (hasVisibleOverlayPane()) {
            await closeOpenOverlays();
          }
        } else {
          await closeOpenOverlays();
        }

        const cleanModels = parsed.models.map(({ _el, ...r }) => r);
        if (cleanModels.length > 0) {
          hasEmittedModelsOnce = true;
        }
        emitEvent("gemini-models-state", {
          models: cleanModels,
          activeBadge: resolveActiveBadgeFromModels(cleanModels),
          thinkingLevels: parsed.thinkingLevels.map(({ _el, ...r }) => ({
            ...r,
            selected: match ? r.id === match.id : r.selected,
          })),
          activeThinkingLevel: match ? match.id : levelTarget,
        });
      } catch (e) {
        console.warn("[GeminiBridge] setThinkingLevel error:", e);
        await closeOpenOverlays();
      }
    });
  }

  // ---- Sidebar History Chats, Notebooks & Gems Scraping + Fast Navigation ----
  let sidenavWarm = false;

  function getLeftSidenavRoot() {
    return document.querySelector("side-navigation-content, bard-sidenav, mat-sidenav");
  }

  async function ensureGeminiSidenavExpanded() {
    if (!isGeminiHost) return;
    let sidenav = getLeftSidenavRoot();
    if (!sidenav) {
      const menuBtn = document.querySelector(
        'button[data-test-id="side-nav-menu-button"], chat-app-side-nav-menu-button button, button[aria-label*="Main menu" i], button[aria-label*="主菜单"]'
      );
      if (menuBtn) {
        menuBtn.click();
        await waitForCondition(() => getLeftSidenavRoot(), 900, 80);
      }
      sidenav = getLeftSidenavRoot();
    }

    const maxWait = sidenavWarm ? 350 : 2200;
    await waitForCondition(() => {
      return document.querySelector(
        'project-sidenav-list a[href*="/notebook/"], conversations-list a[href*="/app/"], conversations-list [data-test-id="conversation"], bot-list a[href*="/gem/"], conversations-list .empty-state'
      );
    }, maxWait, 120);
    sidenavWarm = true;

    // Ensure expandable-section for notebooks & gems are expanded if present
    const collapsedHeaders = Array.from(
      document.querySelectorAll(
        'expandable-section[storagekey="notebooks"] button.expandable-section-header[aria-expanded="false"], expandable-section[storagekey*="gem" i] button.expandable-section-header[aria-expanded="false"], bot-list button.expandable-section-header[aria-expanded="false"]'
      )
    );
    if (collapsedHeaders.length > 0) {
      collapsedHeaders.forEach((btn) => btn.click());
      await sleep(160);
    }
  }

  function scrapeGemsFromSidenav(sidenav) {
    const gems = [];
    const seenGemKeys = new Set();
    const root = sidenav || document.body;

    const gemCandidates = Array.from(
      root.querySelectorAll(
        'bot-list a[href*="/gem/"], gems-list a[href*="/gem/"], side-nav-entry-button a[href*="/gem/"], [data-test-id*="bot-item" i] a[href*="/gem/"], [data-test-id*="gem" i] a[href*="/gem/"], a[href*="/gem/"]'
      )
    );

    // Also include standalone Gem cards if currently browsing /gems/view
    if (location.pathname.startsWith("/gems")) {
      const managerCards = Array.from(
        document.querySelectorAll('a[href*="/gem/"], [data-test-id*="gem-card" i]')
      );
      managerCards.forEach((c) => {
        if (!gemCandidates.includes(c)) gemCandidates.push(c);
      });
    }

    gemCandidates.forEach((el, idx) => {
      const aTag = el.tagName.toLowerCase() === "a" ? el : el.querySelector('a[href*="/gem/"]');
      const href = aTag ? aTag.href || aTag.getAttribute("href") || "" : el.getAttribute("href") || "";
      if (
        !href ||
        /\/gems\/(view|create|edit|manage)\b/i.test(href) ||
        /\/gem\/create\b/i.test(href)
      ) {
        return;
      }

      const titleSpan = el.querySelector(".title-text, .bot-title, .gem-title, .bot-name");
      const lines = extractLeafParts(el);
      const title =
        (titleSpan && titleSpan.textContent ? titleSpan.textContent.trim() : "") ||
        lines[0] ||
        (el.getAttribute("aria-label") || "").trim();

      if (
        !title ||
        title.length > 72 ||
        /^(explore gems|gem manager|new gem|create gem|all gems|探索\s*gem|gem\s*管理器|新建\s*gem|创建\s*gem|更多|more)$/i.test(
          title
        )
      ) {
        return;
      }

      const normHref = normalizeComparableUrl(href);
      const dedup = normHref || title.toLowerCase();
      if (seenGemKeys.has(dedup)) return;
      seenGemKeys.add(dedup);

      const domKey = `gem_role_${idx}`;
      el.setAttribute("data-companion-gem", domKey);
      el.setAttribute("data-companion-key", domKey);

      const active =
        (normHref && normalizeComparableUrl(location.href).startsWith(normHref)) ||
        el.classList.contains("is-active") ||
        el.classList.contains("selected") ||
        el.classList.contains("mdc-list-item--activated");

      gems.push({
        id: domKey,
        domKey,
        title,
        subtitle: lines[1] && lines[1] !== title ? lines[1] : "Gem 角色",
        href,
        active,
      });
    });

    // If currently inside an active /gem/<id> conversation not listed in collapsed shortlist
    if (location.pathname.startsWith("/gem/")) {
      const curNorm = normalizeComparableUrl(location.href);
      if (!gems.some((g) => g.href && normalizeComparableUrl(g.href) === curNorm)) {
        const headerTitleEl = document.querySelector(
          'bot-info-card .bot-name, .gem-header-title, [data-test-id="conversation-title"], h1.gem-title'
        );
        const curTitle =
          (headerTitleEl && headerTitleEl.textContent ? headerTitleEl.textContent.trim() : "") ||
          document.title.replace(/\s*-\s*Gemini.*$/i, "").trim() ||
          "当前 Gem";
        gems.unshift({
          id: "gem_current_active",
          domKey: "gem_current_active",
          title: curTitle,
          subtitle: "当前对话中的 Gem",
          href: location.href,
          active: true,
        });
      }
    }

    return gems;
  }

  async function syncSidebarInternal() {
    try {
      if (isNotebookHost) {
        const notebooks = [];
        const seen = new Set();

        const cards = Array.from(
          document.querySelectorAll(
            'project-button, a[href*="/notebook/"], mat-card.project-button-card, [role="listitem"]'
          )
        );

        cards.forEach((el, idx) => {
          const lines = extractCleanLines(el).filter(
            (l) => !/^(create new|新建|recent|my notebooks|\d+\s*sources?)/i.test(l)
          );
          const title = lines[0];
          if (!title || title.length > 80) return;
          const aTag = el.tagName.toLowerCase() === "a" ? el : el.querySelector("a[href]");
          const href = aTag ? aTag.href : "";
          const domKey = `nb_card_${idx}`;
          el.setAttribute("data-companion-key", domKey);
          const dedup = href || title;
          if (seen.has(dedup)) return;
          seen.add(dedup);
          notebooks.push({
            id: domKey,
            domKey,
            title,
            subtitle: lines[1] || "Gemini Notebook",
            href,
            kind: "notebook",
            active: href ? location.href.includes(href) : false,
          });
        });

        if (location.pathname.includes("/notebook/")) {
          const titleEl = document.querySelector(
            "notebook-header input, .notebook-title, h1, header .title"
          );
          const nbTitle =
            (titleEl && (titleEl.value || titleEl.textContent || "").trim()) ||
            document.title.replace(/\s*-\s*NotebookLM.*$/i, "").trim() ||
            "当前 Notebook";
          if (!notebooks.some((n) => n.href === location.href)) {
            notebooks.unshift({
              id: "nb_current",
              domKey: "nb_current",
              title: nbTitle,
              subtitle: "当前正在对话的 Notebook",
              href: location.href,
              kind: "notebook",
              active: true,
            });
          }
        }

        emitEvent("gemini-sidebar-data", {
          onNotebookHost: true,
          notebooks,
          chats: [],
          gems: [],
        });
        return;
      }

      // On gemini.google.com
      await ensureGeminiSidenavExpanded();

      const sidenav = getLeftSidenavRoot() || document.body;
      const chats = [];
      const notebooks = [];
      const seenChatKeys = new Set();
      const seenNbKeys = new Set();

      // 1. Sidebar Notebooks
      const nbLinks = Array.from(
        sidenav.querySelectorAll(
          'project-sidenav-list a[href*="/notebook/"], [data-test-id="project-item-button-gem"] a[href*="/notebook/"], a[href^="/notebook/"]'
        )
      );

      nbLinks.forEach((aEl, idx) => {
        const href = aEl.href || aEl.getAttribute("href") || "";
        if (href.includes("/notebooks/create")) return;

        const titleSpan = aEl.querySelector(".title-text");
        const title =
          (titleSpan && titleSpan.textContent ? titleSpan.textContent.trim() : "") ||
          (aEl.getAttribute("aria-label") || "").trim() ||
          extractLeafParts(aEl)[0] ||
          "";

        if (!title || /^(new notebook|all notebooks|新建笔记本|全部笔记本)$/i.test(title)) {
          return;
        }

        const domKey = `gem_nb_${idx}`;
        aEl.setAttribute("data-companion-key", domKey);
        const dedup = href || title;
        if (seenNbKeys.has(dedup)) return;
        seenNbKeys.add(dedup);

        const active =
          (href && normalizeComparableUrl(location.href) === normalizeComparableUrl(href)) ||
          aEl.classList.contains("is-active") ||
          aEl.classList.contains("mdc-list-item--activated");

        notebooks.push({
          id: domKey,
          domKey,
          title,
          subtitle: "Notebook",
          href,
          kind: "notebook",
          active,
        });
      });

      // 2. Recent History Conversations
      const chatCandidates = Array.from(
        sidenav.querySelectorAll(
          'conversations-list [data-test-id="conversation"], conversations-list a[href*="/app/"], .conversation-items-container a[href*="/app/"], a[href^="/app/"]'
        )
      );

      chatCandidates.forEach((el, idx) => {
        if (el.closest("project-sidenav-list") || el.closest("bot-list")) return;
        const aTag = el.tagName.toLowerCase() === "a" ? el : el.querySelector("a[href]");
        const href = aTag ? aTag.href : el.getAttribute("href") || "";
        if (href && /\/app\/?$/.test(href)) return;

        const titleSpan = el.querySelector(".conversation-title, .title-text");
        const title =
          (titleSpan && titleSpan.textContent ? titleSpan.textContent.trim() : "") ||
          extractLeafParts(el)[0] ||
          "";

        if (
          !title ||
          /^(new chat|发起新对话|新对话|recent|all|library|images|scheduled|daily brief|more|settings)$/i.test(
            title
          )
        ) {
          return;
        }

        const domKey = `gem_chat_${idx}`;
        el.setAttribute("data-companion-key", domKey);
        const dedup = href || title;
        if (seenChatKeys.has(dedup)) return;
        seenChatKeys.add(dedup);

        const active =
          (href && normalizeComparableUrl(location.href) === normalizeComparableUrl(href)) ||
          el.classList.contains("selected") ||
          el.classList.contains("is-active") ||
          el.classList.contains("mdc-list-item--activated");

        chats.push({
          id: domKey,
          domKey,
          title,
          subtitle: "",
          href,
          kind: "chat",
          active,
        });
      });

      // 3. Gems Roles List
      const gems = scrapeGemsFromSidenav(sidenav);

      emitEvent("gemini-sidebar-data", {
        onNotebookHost: false,
        notebooks,
        chats,
        gems,
      });
    } catch (err) {
      console.warn("[GeminiBridge] syncSidebar error:", err);
    }
  }

  // ---- Lossless HTML / KaTeX / Citations / Tables / Code -> Markdown Serializer ----
  function extractCitationNumber(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = el.tagName.toLowerCase();
    const cls = (typeof el.className === "string" ? el.className : "").toLowerCase();
    const aria = (el.getAttribute("aria-label") || "").toLowerCase();
    const isCitationEl =
      cls.includes("citation") ||
      cls.includes("footnote") ||
      tag === "source-footnote" ||
      tag === "inline-citation" ||
      tag === "citation-marker" ||
      el.hasAttribute("data-citation-index") ||
      Boolean(
        (tag === "button" || tag === "sup") &&
          el.closest("source-footnote, inline-citation, .citation, .footnote, .citation-marker")
      ) ||
      Boolean(
        tag === "button" &&
          (aria.includes("source") || aria.includes("citation") || aria.includes("来源") || aria.includes("引用")) &&
          /^[(\[]?\d{1,3}[)\]]?$/.test((el.textContent || "").trim())
      );

    if (!isCitationEl) return null;
    const rawIdx = el.getAttribute("data-citation-index") || (el.textContent || "").trim();
    const m = rawIdx.match(/\b(\d{1,3})\b/);
    return m ? Number(m[1]) : null;
  }

  function escapeTableCellMarkdown(raw) {
    // Escape '|' outside backtick inline code spans
    const parts = raw.split(/(`+[^`]*`+)/g);
    return parts
      .map((seg) => (seg.startsWith("`") ? seg : seg.replace(/\|/g, "\\|")))
      .join("");
  }

  function serializeInlineOrBlock(node, inTable = false) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return "";
    }

    const el = node;
    const tag = el.tagName.toLowerCase();

    // Preserve inline [1], [2] citation markers before stripping generic buttons!
    const citNum = extractCitationNumber(el);
    if (citNum !== null) {
      return `[${citNum}]`;
    }

    if (
      tag === "button" ||
      tag === "mat-icon" ||
      tag === "svg" ||
      tag === "style" ||
      tag === "script" ||
      tag === "model-thoughts" ||
      tag === "sources-carousel" ||
      tag === "grounding-sources" ||
      el.classList.contains("code-block-decoration") ||
      el.classList.contains("buttons") ||
      el.classList.contains("sources-container") ||
      el.getAttribute("aria-hidden") === "true"
    ) {
      if (
        !el.hasAttribute("data-math") &&
        !el.classList.contains("katex") &&
        !el.classList.contains("katex-display")
      ) {
        return "";
      }
    }

    // Zero-reflow math extraction (no getComputedStyle layout thrashing)
    if (el.hasAttribute("data-math")) {
      const rawTex = (el.getAttribute("data-math") || "").trim();
      if (rawTex) {
        const isBlock =
          el.classList.contains("math-block") ||
          el.classList.contains("katex-display") ||
          tag === "div" ||
          el.getAttribute("display") === "block" ||
          Boolean(el.parentElement && el.parentElement.classList.contains("math-block"));
        if (isBlock && !inTable) {
          return `\n\n$$\n${rawTex}\n$$\n\n`;
        }
        return `$${rawTex}$`;
      }
      return "";
    }

    if (el.classList.contains("katex-display") || el.classList.contains("math-block")) {
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const rawTex = ann ? ann.textContent.trim() : (el.getAttribute("data-math") || "").trim();
      if (rawTex) {
        return inTable ? `$${rawTex}$` : `\n\n$$\n${rawTex}\n$$\n\n`;
      }
      const katexHtml = el.querySelector(".katex-html");
      return katexHtml ? katexHtml.textContent || "" : "";
    }

    if (el.classList.contains("katex") || el.classList.contains("math-inline")) {
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const rawTex = ann ? ann.textContent.trim() : (el.getAttribute("data-math") || "").trim();
      if (rawTex) {
        return `$${rawTex}$`;
      }
      const katexHtml = el.querySelector(".katex-html");
      return katexHtml ? katexHtml.textContent || "" : "";
    }

    if (tag === "code-block" || tag === "pre") {
      let lang = "";
      const langSpan = el.querySelector(".code-block-decoration span, .header-formatted span");
      if (langSpan && langSpan.textContent) {
        lang = langSpan.textContent.trim().toLowerCase().replace(/[^a-z0-9+#_-]/g, "");
      }
      const codeEl = el.querySelector("pre code, code") || el;
      if (!lang && codeEl.className && typeof codeEl.className === "string") {
        const m = codeEl.className.match(/language-([a-zA-Z0-9+#_-]+)/);
        if (m) lang = m[1];
      }
      const codeText = (codeEl.textContent || "").replace(/\n+$/, "");
      return `\n\n\`\`\`${lang}\n${codeText}\n\`\`\`\n\n`;
    }

    if (tag === "code") {
      const txt = (el.textContent || "").trim();
      return txt.includes("`") ? `\`\` ${txt} \`\`` : `\`${txt}\``;
    }

    if (tag === "table") {
      const rows = Array.from(el.querySelectorAll("tr"));
      if (rows.length === 0) return "";
      const matrix = rows.map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((cell) =>
          escapeTableCellMarkdown(
            serializeChildren(cell, true)
              .replace(/\s*\n+\s*/g, " ")
              .trim()
          )
        )
      );
      const colCount = Math.max(...matrix.map((r) => r.length), 0);
      if (colCount === 0) return "";
      const padRow = (r) => {
        const copy = r.slice();
        while (copy.length < colCount) copy.push("");
        return `| ${copy.join(" | ")} |`;
      };
      const header = padRow(matrix[0]);
      const divider = `| ${Array(colCount).fill("---").join(" | ")} |`;
      const body = matrix.slice(1).map(padRow).join("\n");
      return `\n\n${header}\n${divider}${body ? "\n" + body : ""}\n\n`;
    }

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1]);
      const content = serializeChildren(el, inTable).trim();
      return content ? `\n\n${"#".repeat(level)} ${content}\n\n` : "";
    }

    if (tag === "br") return inTable ? " " : "\n";
    if (tag === "hr") return "\n\n---\n\n";
    if (tag === "p") {
      const content = serializeChildren(el, inTable).trim();
      return content ? (inTable ? `${content} ` : `\n\n${content}\n\n`) : "";
    }

    if (tag === "strong" || tag === "b") {
      const c = serializeChildren(el, inTable).trim();
      return c ? `**${c}**` : "";
    }
    if (tag === "em" || tag === "i") {
      const c = serializeChildren(el, inTable).trim();
      return c ? `*${c}*` : "";
    }
    if (tag === "del" || tag === "s") {
      const c = serializeChildren(el, inTable).trim();
      return c ? `~~${c}~~` : "";
    }
    if (tag === "a") {
      const c = serializeChildren(el, inTable).trim();
      const rawHref = el.getAttribute("href") || "";
      if (rawHref) {
        let fullHref = rawHref;
        if (rawHref.startsWith("/")) {
          fullHref = `${location.origin}${rawHref}`;
        }
        if (fullHref.startsWith("http")) {
          return `[${c || fullHref}](${fullHref})`;
        }
      }
      return c;
    }

    if (tag === "ul" || tag === "ol") {
      const isOrdered = tag === "ol";
      const startAttr = isOrdered ? parseInt(el.getAttribute("start") || "1", 10) || 1 : 1;
      const items = Array.from(el.children).filter((ch) => ch.tagName.toLowerCase() === "li");
      const lines = items.map((li, idx) => {
        const prefix = isOrdered ? `${startAttr + idx}. ` : "- ";
        const indent = " ".repeat(prefix.length);
        const body = serializeChildren(li, inTable)
          .trim()
          .replace(/\n{3,}/g, "\n\n")
          .split("\n")
          .map((line, lIdx) => (lIdx === 0 ? line : line ? `${indent}${line}` : ""))
          .join("\n");
        return `${prefix}${body}`;
      });
      return `\n\n${lines.join("\n")}\n\n`;
    }

    if (tag === "blockquote") {
      const c = serializeChildren(el, inTable).trim();
      if (!c) return "";
      const quoted = c
        .split("\n")
        .map((l) => `> ${l}`)
        .join("\n");
      return `\n\n${quoted}\n\n`;
    }

    // Images are extracted cleanly into `generatedImages` array so we don't inline ephemeral blob URLs
    if (tag === "img" || tag === "canvas") {
      return "";
    }

    return serializeChildren(el, inTable);
  }

  function serializeChildren(parent, inTable = false) {
    let out = "";
    for (const child of parent.childNodes) {
      out += serializeInlineOrBlock(child, inTable);
    }
    return out;
  }

  // ---- Generated Images / Charts Same-Origin WebP DataURL Cache (P1-4) ----
  const imageDataUrlCache = new Map();
  const pendingImageConversions = new Map();

  function rememberCachedImage(key, dataUrl) {
    if (!key || !dataUrl) return;
    if (imageDataUrlCache.size >= 64) {
      const oldestKey = imageDataUrlCache.keys().next().value;
      if (oldestKey) imageDataUrlCache.delete(oldestKey);
    }
    imageDataUrlCache.set(key, dataUrl);
  }

  function isLikelyDecorativeOrAvatarImg(imgEl) {
    const src = (imgEl.currentSrc || imgEl.getAttribute("src") || "").trim();
    if (!src) return true;
    const lower = src.toLowerCase();
    if (
      lower.includes("googleusercontent.com/a/") ||
      lower.includes("gstatic.com/lamda") ||
      lower.includes("gstatic.com/images/branding") ||
      lower.includes("favicon") ||
      lower.endsWith(".svg")
    ) {
      return true;
    }
    if (
      imgEl.closest(
        "model-thoughts, sources-carousel, grounding-sources, .sources-container, .avatar, mat-icon, button.citation-marker"
      )
    ) {
      return true;
    }
    return false;
  }

  function getCandidateMediaNodes(respContainer) {
    if (!respContainer) return [];
    const nodes = Array.from(
      respContainer.querySelectorAll(
        "generated-image img, single-image img, .generated-image img, .image-container img, message-content img, .markdown img, .to-user-container img, message-content canvas, .markdown canvas"
      )
    );
    const unique = [];
    const seen = new Set();
    for (const el of nodes) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.tagName.toLowerCase() === "img" && isLikelyDecorativeOrAvatarImg(el)) {
        continue;
      }
      unique.push(el);
    }
    return unique;
  }

  function rasterizeDrawableToWebp(drawable, naturalW, naturalH) {
    const maxDim = 1560;
    let targetW = naturalW;
    let targetH = naturalH;
    if (targetW > maxDim || targetH > maxDim) {
      const scale = Math.min(maxDim / targetW, maxDim / targetH);
      targetW = Math.max(1, Math.round(targetW * scale));
      targetH = Math.max(1, Math.round(targetH * scale));
    }
    const offscreen = document.createElement("canvas");
    offscreen.width = targetW;
    offscreen.height = targetH;
    const ctx = offscreen.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(drawable, 0, 0, targetW, targetH);
    return offscreen.toDataURL("image/webp", 0.86);
  }

  async function convertImgElementToDataUrl(imgEl) {
    const src = (imgEl.currentSrc || imgEl.getAttribute("src") || "").trim();
    if (!src) return null;
    if (src.startsWith("data:image/")) return src;
    if (imageDataUrlCache.has(src)) return imageDataUrlCache.get(src);
    if (pendingImageConversions.has(src)) return pendingImageConversions.get(src);

    const job = (async () => {
      try {
        if (!imgEl.complete) {
          await waitForCondition(() => imgEl.complete && imgEl.naturalWidth > 0, 1800, 90);
        }
        const w = imgEl.naturalWidth || imgEl.width || imgEl.clientWidth || 0;
        const h = imgEl.naturalHeight || imgEl.height || imgEl.clientHeight || 0;
        if (w > 0 && h > 0 && (w < 64 || h < 64)) {
          return null;
        }

        // Fast path 1: direct canvas draw if same-origin / CORS-clean
        if (imgEl.complete && imgEl.naturalWidth >= 64 && imgEl.naturalHeight >= 64) {
          try {
            const direct = rasterizeDrawableToWebp(imgEl, imgEl.naturalWidth, imgEl.naturalHeight);
            if (direct && direct.startsWith("data:image/")) {
              rememberCachedImage(src, direct);
              return direct;
            }
          } catch {
            // Tainted canvas; fall through to authenticated same-context fetch
          }
        }

        // Fast path 2: fetch with Google session cookies inside gemini-web WebView
        const resp = await fetch(src, { credentials: "include" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        if (!blob.type.startsWith("image/")) return null;

        if (typeof createImageBitmap === "function") {
          const bmp = await createImageBitmap(blob);
          try {
            if (bmp.width < 64 || bmp.height < 64) return null;
            const webp = rasterizeDrawableToWebp(bmp, bmp.width, bmp.height);
            if (webp) {
              rememberCachedImage(src, webp);
              return webp;
            }
          } finally {
            if (typeof bmp.close === "function") bmp.close();
          }
        }

        const fallbackDataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () =>
            resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
        if (fallbackDataUrl) {
          rememberCachedImage(src, fallbackDataUrl);
          return fallbackDataUrl;
        }
      } catch {
        // If external public https image blocked fetch CORS, pass https URL directly (never pass cross-origin blob:)
        const w = imgEl.naturalWidth || imgEl.width || imgEl.clientWidth || 0;
        const h = imgEl.naturalHeight || imgEl.height || imgEl.clientHeight || 0;
        if (src.startsWith("https://") && w >= 64 && h >= 64) {
          return src;
        }
      } finally {
        pendingImageConversions.delete(src);
      }
      return null;
    })();

    pendingImageConversions.set(src, job);
    return job;
  }

  function extractResponseImagesSync(respContainer) {
    const out = [];
    const mediaNodes = getCandidateMediaNodes(respContainer);
    for (const el of mediaNodes) {
      const tag = el.tagName.toLowerCase();
      if (tag === "canvas") {
        const w = el.width || el.clientWidth || 0;
        const h = el.height || el.clientHeight || 0;
        if (w >= 64 && h >= 64) {
          try {
            const url = rasterizeDrawableToWebp(el, w, h);
            if (url && !out.includes(url)) out.push(url);
          } catch {
            // ignore tainted canvas
          }
        }
        continue;
      }

      const src = (el.currentSrc || el.getAttribute("src") || "").trim();
      if (!src) continue;
      if (src.startsWith("data:image/")) {
        const w = el.naturalWidth || el.width || el.clientWidth || 128;
        const h = el.naturalHeight || el.height || el.clientHeight || 128;
        if (w >= 64 && h >= 64 && !out.includes(src)) out.push(src);
        continue;
      }
      if (imageDataUrlCache.has(src)) {
        const cached = imageDataUrlCache.get(src);
        if (cached && !out.includes(cached)) out.push(cached);
        continue;
      }
      // Kick off non-blocking conversion so subsequent delta / done picks up cached WebP DataURL
      if (el.complete && (el.naturalWidth || 0) >= 64 && (el.naturalHeight || 0) >= 64) {
        convertImgElementToDataUrl(el);
      }
    }
    return out;
  }

  async function resolveResponseImagesAsync(respContainer) {
    const out = [];
    const mediaNodes = getCandidateMediaNodes(respContainer);
    for (const el of mediaNodes) {
      const tag = el.tagName.toLowerCase();
      if (tag === "canvas") {
        const w = el.width || el.clientWidth || 0;
        const h = el.height || el.clientHeight || 0;
        if (w >= 64 && h >= 64) {
          try {
            const url = rasterizeDrawableToWebp(el, w, h);
            if (url && !out.includes(url)) out.push(url);
          } catch {
            // ignore
          }
        }
        continue;
      }
      const converted = await convertImgElementToDataUrl(el);
      if (converted && !out.includes(converted)) {
        out.push(converted);
      }
    }
    return out;
  }

  // ---- Citations (Google Search Grounding & NotebookLM Sources) Extraction (P1-4) ----
  function extractResponseCitations(respContainer) {
    if (!respContainer) return [];
    const citations = [];
    const seen = new Set();

    // 1. Grounding / Search source cards & attribution links
    const linkCandidates = Array.from(
      respContainer.querySelectorAll(
        'sources-carousel a[href], grounding-sources a[href], source-inline-chip a[href], fact-check-source a[href], .sources-container a[href], .sources-list a[href], [data-test-id*="source" i] a[href], a.attribution-link[href]'
      )
    );

    linkCandidates.forEach((aEl) => {
      const rawHref = aEl.href || aEl.getAttribute("href") || "";
      if (!rawHref.startsWith("http")) return;
      if (rawHref.includes("support.google.com")) return;
      const lines = extractCleanLines(aEl);
      let title = lines[0] || (aEl.getAttribute("aria-label") || "").trim();
      if (!title) {
        try {
          title = new URL(rawHref).hostname.replace(/^www\./, "");
        } catch {
          title = rawHref;
        }
      }
      const snippet = lines.length > 1 ? lines.slice(1).join(" · ").slice(0, 180) : undefined;
      const dedupKey = rawHref;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);
      citations.push({
        index: citations.length + 1,
        title: title.slice(0, 100),
        url: rawHref,
        snippet,
      });
    });

    // 2. Inline citation footnotes (NotebookLM & Gemini inline numbered chips)
    const footnoteEls = Array.from(
      respContainer.querySelectorAll(
        "source-footnote, inline-citation, button.citation-marker, .citation-marker, [data-citation-index]"
      )
    );
    const byIndex = new Map();
    footnoteEls.forEach((fnEl) => {
      const idx = extractCitationNumber(fnEl);
      if (idx === null || byIndex.has(idx)) return;
      const tooltip =
        (fnEl.getAttribute("aria-label") || "").trim() ||
        (fnEl.getAttribute("mattooltip") || "").trim() ||
        (fnEl.getAttribute("data-tooltip") || "").trim() ||
        (fnEl.getAttribute("title") || "").trim();
      const innerLink = fnEl.querySelector ? fnEl.querySelector("a[href^='http']") : null;
      const url = innerLink ? innerLink.href : undefined;

      let cleanTitle = tooltip
        .replace(/^(source|citation|来源|引用)\s*\d*\s*[:：-]?\s*/i, "")
        .trim();
      if (!cleanTitle) {
        cleanTitle = isNotebookHost ? `知识源引用 [${idx}]` : `参考来源 [${idx}]`;
      }

      byIndex.set(idx, {
        index: idx,
        title: cleanTitle.slice(0, 100),
        url,
        snippet: tooltip && tooltip.length > cleanTitle.length ? tooltip.slice(0, 180) : undefined,
      });
    });

    if (byIndex.size > 0) {
      const sortedIndices = Array.from(byIndex.keys()).sort((a, b) => a - b);
      for (const idx of sortedIndices) {
        const item = byIndex.get(idx);
        const key = item.url || `idx_${idx}_${item.title}`;
        if (!seen.has(key)) {
          seen.add(key);
          // Merge index onto matching grounding item if needed, otherwise push
          if (citations[idx - 1] && !citations[idx - 1].url && item.url) {
            citations[idx - 1].url = item.url;
          } else if (!citations.some((c) => c.index === idx && c.url)) {
            citations.push(item);
          }
        }
      }
    }

    return citations.slice(0, 24);
  }

  // ---- Gemini Canvas Panel Extraction (P2-4) ----
  function inferCanvasLanguageFromTitle(title, hintClass) {
    if (hintClass) {
      const m = String(hintClass).match(/language-([a-zA-Z0-9+#_-]+)/);
      if (m) return m[1].toLowerCase();
    }
    const lower = (title || "").toLowerCase();
    const extMap = [
      [/\.tsx$/, "tsx"],
      [/\.ts$/, "typescript"],
      [/\.jsx$/, "jsx"],
      [/\.js$/, "javascript"],
      [/\.py$/, "python"],
      [/\.rs$/, "rust"],
      [/\.go$/, "go"],
      [/\.java$/, "java"],
      [/\.cpp$|\.cc$|\.cxx$/, "cpp"],
      [/\.c$|\.h$/, "c"],
      [/\.cs$/, "csharp"],
      [/\.html?$/, "html"],
      [/\.css$/, "css"],
      [/\.json$/, "json"],
      [/\.ya?ml$/, "yaml"],
      [/\.sql$/, "sql"],
      [/\.sh$|\.bash$/, "bash"],
      [/\.md$/, "markdown"],
    ];
    for (const [re, lang] of extMap) {
      if (re.test(lower)) return lang;
    }
    return undefined;
  }

  function extractActiveCanvas(respContainer) {
    if (!isGeminiHost) return undefined;

    const panel = document.querySelector(
      'immersive-panel, code-immersive-panel, document-immersive-panel, canvas-panel, [data-test-id*="immersive-panel" i]'
    );
    if (!panel || (panel.clientWidth === 0 && panel.offsetParent === null)) {
      return undefined;
    }

    // Extract Canvas title from panel header or inline chip in respContainer
    const titleEl =
      panel.querySelector(
        '.immersive-panel-header .title, header .title, [data-test-id*="immersive-title" i], [data-test-id*="canvas-title" i], .artifact-title, h1, h2'
      ) ||
      (respContainer &&
        respContainer.querySelector(
          'immersive-entry-chip .title, [data-test-id*="immersive-chip" i] .title, immersive-entry-chip'
        ));

    const titleLines = titleEl ? extractCleanLines(titleEl) : [];
    const title = (titleLines[0] || "Gemini Canvas").slice(0, 100);

    // 1. Check Monaco Editor lines (sorted visually top -> bottom)
    const monacoLines = Array.from(panel.querySelectorAll(".monaco-editor .view-lines .view-line"));
    if (monacoLines.length > 0) {
      const sorted = monacoLines
        .map((lineEl) => ({
          top: parseFloat(lineEl.style.top || "0") || 0,
          text: (lineEl.textContent || "").replace(/\u00a0/g, " "),
        }))
        .sort((a, b) => a.top - b.top);
      const code = sorted.map((x) => x.text).join("\n").trimEnd();
      if (code.trim()) {
        return {
          title,
          content: code,
          language: inferCanvasLanguageFromTitle(title, "") || "code",
        };
      }
    }

    // 2. Check CodeMirror 6 lines
    const cmLines = Array.from(panel.querySelectorAll(".cm-editor .cm-content .cm-line"));
    if (cmLines.length > 0) {
      const code = cmLines
        .map((lineEl) => (lineEl.textContent || "").replace(/\u00a0/g, " "))
        .join("\n")
        .trimEnd();
      if (code.trim()) {
        const cmContent = panel.querySelector(".cm-content");
        const langAttr = cmContent ? cmContent.getAttribute("data-language") || "" : "";
        return {
          title,
          content: code,
          language: langAttr || inferCanvasLanguageFromTitle(title, "") || "code",
        };
      }
    }

    // 3. Check standard <pre><code> inside code-immersive-panel
    const preCode = panel.querySelector("pre code, code-block pre");
    if (preCode && (preCode.textContent || "").trim()) {
      return {
        title,
        content: (preCode.textContent || "").replace(/\n+$/, ""),
        language: inferCanvasLanguageFromTitle(title, preCode.className) || "code",
      };
    }

    // 4. Rich-text / Document Canvas (.ProseMirror / [contenteditable] / .markdown inside panel)
    const docEditor = panel.querySelector(
      '.ProseMirror, .immersive-editor [contenteditable="true"], document-immersive-panel [contenteditable="true"], .document-content, .markdown'
    );
    if (docEditor) {
      const md = serializeChildren(docEditor, false)
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (md) {
        return {
          title,
          content: md,
          language: "markdown",
        };
      }
    }

    return undefined;
  }

  // ---- Multi-Paragraph Deduplicated Response Payload Extractor (P0-4 + P1-4 + P2-4) ----
  function extractResponsePayload(respContainer, includeCanvas = true) {
    if (!respContainer) {
      return {
        markdown: "",
        thinking: "",
        generatedImages: [],
        citations: [],
        canvas: undefined,
      };
    }

    let thinking = "";
    const thoughtEls = Array.from(
      respContainer.querySelectorAll(
        "model-thoughts .markdown, model-thoughts, [data-test-id*='thought'] .markdown"
      )
    );
    const leafThoughtEls = thoughtEls.filter(
      (el) => !thoughtEls.some((other) => other !== el && el.contains(other))
    );
    if (leafThoughtEls.length > 0) {
      thinking = leafThoughtEls
        .map((el) =>
          serializeChildren(el, false)
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        )
        .filter(Boolean)
        .join("\n\n");
    }

    const mdCandidates = Array.from(
      respContainer.querySelectorAll(
        "message-content .markdown, .model-response-text .markdown, .message-text-content, .markdown"
      )
    ).filter(
      (el) =>
        !el.closest("model-thoughts") &&
        !el.closest("immersive-panel, code-immersive-panel, document-immersive-panel")
    );

    // Filter parent/ancestor containers so nested matches never duplicate text!
    const leafMdNodes = mdCandidates.filter(
      (el) => !mdCandidates.some((other) => other !== el && el.contains(other))
    );

    const isGeminiModelResponse =
      isGeminiHost &&
      Boolean(respContainer.tagName) &&
      respContainer.tagName.toLowerCase() === "model-response";

    let rawMd = "";
    if (leafMdNodes.length > 0) {
      rawMd = leafMdNodes
        .map((el) =>
          serializeChildren(el, false)
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim()
        )
        .filter(Boolean)
        .join("\n\n");
    } else if (isNotebookHost || !isGeminiModelResponse) {
      rawMd = serializeChildren(respContainer, false)
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }

    const generatedImages = extractResponseImagesSync(respContainer);
    const citations = extractResponseCitations(respContainer);
    const canvas = includeCanvas ? extractActiveCanvas(respContainer) : undefined;

    return {
      markdown: rawMd,
      thinking,
      generatedImages,
      citations,
      canvas,
    };
  }

  async function scrapeFullThreadMessages() {
    const messages = [];
    if (isNotebookHost) {
      const turns = Array.from(
        document.querySelectorAll(".from-user-container, .to-user-container, chat-message")
      );
      for (let idx = 0; idx < turns.length; idx++) {
        const node = turns[idx];
        const isUser =
          node.classList.contains("from-user-container") ||
          node.classList.contains("user-message") ||
          node.getAttribute("data-message-author") === "user";
        if (isUser) {
          const txt = extractCleanLines(node).join("\n").trim();
          if (txt) {
            messages.push({
              id: `nb_u_${idx}_${Date.now()}`,
              role: "user",
              content: txt,
              createdAt: Date.now(),
            });
          }
        } else {
          const { markdown, thinking, citations } = extractResponsePayload(node, false);
          const generatedImages = await resolveResponseImagesAsync(node);
          if (markdown || generatedImages.length > 0) {
            messages.push({
              id: `nb_a_${idx}_${Date.now()}`,
              role: "assistant",
              content: markdown,
              thinking: thinking || undefined,
              generatedImages: generatedImages.length > 0 ? generatedImages : undefined,
              citations: citations.length > 0 ? citations : undefined,
              model: "Notebook",
              createdAt: Date.now(),
            });
          }
        }
      }
      return messages;
    }

    const turnNodes = Array.from(document.querySelectorAll("user-query, model-response"));
    const curBadge = detectCurrentModelBadge() || "Gemini";

    for (let idx = 0; idx < turnNodes.length; idx++) {
      const node = turnNodes[idx];
      const tag = node.tagName.toLowerCase();
      const isLastTurn = idx === turnNodes.length - 1;

      if (tag === "user-query") {
        const qEl = node.querySelector(".query-text, .user-query-text") || node;
        const txt = extractCleanLines(qEl).join("\n").trim();
        const rawImgEls = Array.from(node.querySelectorAll("img[src]")).filter(
          (im) => !isLikelyDecorativeOrAvatarImg(im)
        );
        const imgs = [];
        for (const im of rawImgEls) {
          const converted = await convertImgElementToDataUrl(im);
          if (converted && !imgs.includes(converted)) imgs.push(converted);
        }
        if (txt || imgs.length > 0) {
          messages.push({
            id: `web_u_${idx}_${Date.now()}`,
            role: "user",
            content: txt,
            images: imgs.length > 0 ? imgs : undefined,
            createdAt: Date.now(),
          });
        }
      } else {
        const { markdown, thinking, citations, canvas } = extractResponsePayload(node, isLastTurn);
        const generatedImages = await resolveResponseImagesAsync(node);
        if (markdown || thinking || generatedImages.length > 0 || canvas) {
          messages.push({
            id: `web_a_${idx}_${Date.now()}`,
            role: "assistant",
            content: markdown,
            thinking: thinking || undefined,
            generatedImages: generatedImages.length > 0 ? generatedImages : undefined,
            citations: citations.length > 0 ? citations : undefined,
            canvas: canvas || undefined,
            model: curBadge,
            createdAt: Date.now(),
          });
        }
      }
    }
    return messages;
  }

  let lastActiveNotebook = null;
  let activeNavigationPromise = null;

  function triggerRealisticClick(el) {
    if (!el) return;
    try {
      el.scrollIntoView({ block: "center", inline: "nearest" });
    } catch {
      // ignore
    }
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
  }

  function scrapeNotebookPastChats() {
    if (isNotebookHost) {
      const nbItems = [];
      const seen = new Set();
      let candidates = Array.from(
        document.querySelectorAll(
          ".single-source-container, .source-item, source-picker [role='listitem'], [role='treeitem'], [role='option'], mat-list-item, .source-title"
        )
      );

      if (candidates.length === 0) {
        const allNodes = Array.from(document.body.querySelectorAll("*"));
        const anchor = allNodes.find((el) => {
          if (el.children.length > 4) return false;
          const t = (el.textContent || "").replace(/\s+/g, " ").trim();
          return /^(Chats from Gemini|Select all|全选)/i.test(t);
        });
        if (anchor) {
          const leftPane =
            anchor.closest("source-picker, aside, nav, .sources-panel, .left-panel") ||
            anchor.parentElement?.parentElement ||
            document.body;
          candidates = Array.from(leftPane.querySelectorAll("div, li, button, a, span")).filter(
            (el) => {
              if (!(anchor.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
                return false;
              }
              const parts = extractLeafParts(el);
              return parts.length === 1 && parts[0].length >= 2 && parts[0].length <= 80;
            }
          );
        }
      }

      candidates.forEach((el, idx) => {
        const myParts = extractLeafParts(el);
        if (
          Array.from(el.querySelectorAll("*")).some(
            (ch) => candidates.includes(ch) && extractLeafParts(ch).join("|") === myParts.join("|")
          )
        ) {
          return;
        }
        const parts = myParts.filter(
          (p) =>
            !/^(select all|sources|add source|\+ sources|\+ note|chats from gemini|\(\d+\)|^\d+$)$/i.test(
              p
            )
        );
        const title = parts[0];
        if (!title || title.length < 2 || title.length > 90 || seen.has(title)) return;
        seen.add(title);
        const domKey = `nb_host_src_${idx}`;
        el.setAttribute("data-companion-past-chat", domKey);
        nbItems.push({
          id: domKey,
          domKey,
          title,
          date: "Chats from Gemini",
          href: "",
        });
      });
      return nbItems;
    }

    const sidenav = getLeftSidenavRoot();
    const pastChats = [];
    const seenKeys = new Set();

    const rowLinks = Array.from(
      document.querySelectorAll(
        'project-chat-row a[data-test-id="navigate-to-recent-chat"], .project-chat-history-scroller a[href*="/app/"], project-chat-row a[href*="/app/"]'
      )
    );

    rowLinks.forEach((aEl, idx) => {
      if (sidenav && sidenav.contains(aEl)) return;
      const titleEl = aEl.querySelector('[data-test-id="chat-title"], .chat-title');
      const timeEl = aEl.querySelector('[data-test-id="chat-timestamp"], .chat-timestamp');
      const parts = extractLeafParts(aEl);

      const title =
        (titleEl && titleEl.textContent ? titleEl.textContent.trim() : "") ||
        parts[0] ||
        "";
      if (!title) return;

      const date =
        (timeEl && timeEl.textContent ? timeEl.textContent.trim() : "") ||
        parts.slice(1).join(" · ");
      const href = aEl.href || aEl.getAttribute("href") || "";
      const dedup = href || title;
      if (seenKeys.has(dedup)) return;
      seenKeys.add(dedup);

      const domKey = `nb_past_${idx}`;
      aEl.setAttribute("data-companion-past-chat", domKey);
      pastChats.push({
        id: domKey,
        domKey,
        title,
        date,
        href,
      });
    });

    if (pastChats.length > 0) {
      return pastChats;
    }

    const mainLinks = Array.from(document.querySelectorAll('a[href*="/app/"]')).filter(
      (aEl) => !(sidenav && sidenav.contains(aEl)) && !/\/app\/?$/.test(aEl.getAttribute("href") || "")
    );
    mainLinks.forEach((aEl, idx) => {
      const parts = extractLeafParts(aEl);
      const title = parts[0];
      if (!title) return;
      const href = aEl.href || "";
      const dedup = href || title;
      if (seenKeys.has(dedup)) return;
      seenKeys.add(dedup);
      const domKey = `nb_past_fb_${idx}`;
      aEl.setAttribute("data-companion-past-chat", domKey);
      pastChats.push({
        id: domKey,
        domKey,
        title,
        date: parts.slice(1).join(" · "),
        href,
      });
    });

    return pastChats;
  }

  // ---- Fast SPA-first URL Alignment & `openUrl` / `openGem` (P0-4 & P1-4) ----
  function findMatchingSpaAnchor(targetNormUrl) {
    const anchors = Array.from(document.querySelectorAll("a[href]"));
    for (const a of anchors) {
      const href = a.href || a.getAttribute("href") || "";
      if (!href) continue;
      if (normalizeComparableUrl(href) === targetNormUrl) {
        return a;
      }
    }
    return null;
  }

  async function alignToUrlInternal(rawUrl, options = {}) {
    const { emitThreadLoaded = false, pendingPromptPayload = null } = options;
    if (!rawUrl || typeof rawUrl !== "string") return { navigatedFullPage: false };

    let parsedTarget;
    try {
      parsedTarget = new URL(rawUrl, location.origin);
    } catch {
      return { navigatedFullPage: false };
    }

    const allowedHost =
      parsedTarget.hostname.endsWith("gemini.google.com") ||
      parsedTarget.hostname.endsWith("notebook.google.com") ||
      parsedTarget.hostname.endsWith("notebooklm.google.com");
    if (!allowedHost) return { navigatedFullPage: false };

    const targetNorm = normalizeComparableUrl(parsedTarget.href);
    const currentNorm = normalizeComparableUrl(location.href);
    if (targetNorm === currentNorm) {
      return { navigatedFullPage: false };
    }

    // Deduplicate concurrent navigation to the same target URL
    if (activeNavigationPromise && activeNavigationPromise.targetNorm === targetNorm) {
      return activeNavigationPromise.promise;
    }

    const navJob = (async () => {
      // Fast Path: Same-origin SPA anchor click (avoids 2s full-page reload!)
      if (parsedTarget.origin === location.origin) {
        let spaAnchor = findMatchingSpaAnchor(targetNorm);
        if (!spaAnchor && isGeminiHost) {
          await ensureGeminiSidenavExpanded();
          spaAnchor = findMatchingSpaAnchor(targetNorm);
        }
        // If target is fresh /app home, click New Chat button for instant SPA reset
        if (!spaAnchor && isGeminiHost && /^\/app\/?$/.test(parsedTarget.pathname)) {
          const newBtn = document.querySelector(
            '[data-test-id="new-chat-button"] button, a[aria-label*="New chat" i], button[aria-label*="New chat" i], a[aria-label*="发起新对话"], button[aria-label*="新对话"]'
          );
          if (newBtn) {
            newBtn.click();
            await waitForCondition(
              () => /^\/app\/?$/.test(location.pathname) && findComposer(),
              2200,
              90
            );
            reportStatusInternal(true);
            return { navigatedFullPage: false };
          }
        }

        if (spaAnchor) {
          spaAnchor.removeAttribute("target");
          triggerRealisticClick(spaAnchor);
          await waitForCondition(
            () => normalizeComparableUrl(location.href) === targetNorm && findComposer(),
            2800,
            90
          );
          await sleep(120);
          if (emitThreadLoaded) {
            const isNb = location.pathname.startsWith("/notebook/") || isNotebookHost;
            const messages = await scrapeFullThreadMessages();
            const pastChats = isNb ? scrapeNotebookPastChats() : [];
            emitEvent("gemini-thread-loaded", {
              kind: isNb ? "notebook" : "chat",
              title: document.title.replace(/\s*-\s*(Gemini|NotebookLM).*$/i, "").trim() || "会话",
              url: location.href,
              messages,
              pastChats,
            });
          }
          reportStatusInternal(true);
          return { navigatedFullPage: false };
        }
      }

      // Fallback: Full-page navigation via location.href
      if (pendingPromptPayload) {
        sessionStorage.setItem(
          "__COMPANION_PENDING_PROMPT__",
          JSON.stringify({ ...pendingPromptPayload, _resumedFromNav: true })
        );
      } else if (emitThreadLoaded) {
        const isNb =
          parsedTarget.pathname.startsWith("/notebook/") ||
          parsedTarget.hostname.includes("notebook");
        sessionStorage.setItem(
          "__COMPANION_PENDING_THREAD__",
          JSON.stringify({ kind: isNb ? "notebook" : "chat", title: "" })
        );
      }
      location.href = parsedTarget.href;
      return { navigatedFullPage: true };
    })();

    activeNavigationPromise = { targetNorm, promise: navJob };
    try {
      return await navJob;
    } finally {
      if (activeNavigationPromise && activeNavigationPromise.targetNorm === targetNorm) {
        activeNavigationPromise = null;
      }
    }
  }

  async function openUrlInternal(urlOrObj) {
    const rawUrl =
      urlOrObj && typeof urlOrObj === "object" ? String(urlOrObj.url || "") : String(urlOrObj || "");
    if (!rawUrl.trim()) return;
    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
    }
    // Note: Do NOT emit gemini-thread-loaded on silent URL alignment unless requested by openWorkspaceItem
    await alignToUrlInternal(rawUrl.trim(), { emitThreadLoaded: false });
  }

  async function openGemInternal(gemInput) {
    let gem = gemInput;
    if (typeof gemInput === "string") {
      const trimmed = gemInput.trim();
      if (!trimmed) return;
      if (trimmed.startsWith("{")) {
        try {
          gem = JSON.parse(trimmed);
        } catch {
          gem = { href: trimmed, title: "Gem" };
        }
      } else {
        gem = { href: trimmed, title: "Gem" };
      }
    }
    if (!gem || typeof gem !== "object") return;

    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
    }

    lastActiveNotebook = null;
    const prevUrl = location.href;
    let clicked = false;

    if (isGeminiHost) {
      await ensureGeminiSidenavExpanded();
      let targetEl = null;
      if (gem.domKey) {
        targetEl =
          document.querySelector(`[data-companion-gem="${gem.domKey}"]`) ||
          document.querySelector(`[data-companion-key="${gem.domKey}"]`);
      }
      if (!targetEl && gem.href) {
        targetEl = findMatchingSpaAnchor(normalizeComparableUrl(gem.href));
      }
      if (!targetEl && gem.title) {
        const sidenav = getLeftSidenavRoot() || document.body;
        const gems = scrapeGemsFromSidenav(sidenav);
        const found = gems.find((g) => g.title === gem.title);
        if (found && found.domKey) {
          targetEl = document.querySelector(`[data-companion-gem="${found.domKey}"]`);
        }
      }

      if (targetEl) {
        if (targetEl.tagName.toLowerCase() === "a") targetEl.removeAttribute("target");
        targetEl.querySelectorAll("a[target]").forEach((a) => a.removeAttribute("target"));
        triggerRealisticClick(targetEl);
        clicked = true;
      }
    }

    if (!clicked && gem.href) {
      const fullHref = gem.href.startsWith("/")
        ? `https://gemini.google.com${gem.href}`
        : gem.href;
      sessionStorage.setItem(
        "__COMPANION_PENDING_THREAD__",
        JSON.stringify({ kind: "chat", title: gem.title || "Gem" })
      );
      location.href = fullHref;
      return;
    }

    await waitForCondition(
      () => (location.href !== prevUrl || findComposer()) && document.readyState === "complete",
      2400,
      100
    );
    await sleep(160);
    const messages = await scrapeFullThreadMessages();

    emitEvent("gemini-thread-loaded", {
      kind: "chat",
      title: gem.title || document.title.replace(/\s*-\s*Gemini.*$/i, "").trim() || "Gem",
      url: location.href,
      messages,
      pastChats: [],
    });
    reportStatusInternal(true);
    syncSidebarInternal();
  }

  async function openWorkspaceItemInternal(item) {
    if (!item) return;

    if (item.kind === "gem" || item.action === "open_gem") {
      await openGemInternal(item);
      return;
    }

    if (item.action === "expand_all_notebooks") {
      await ensureGeminiSidenavExpanded();
      const sidenav = getLeftSidenavRoot() || document.body;
      const allNbBtn = Array.from(sidenav.querySelectorAll("button, a, [role='button']")).find(
        (el) => /^(all notebooks|全部笔记本|\.\.\.\s*all notebooks)/i.test((el.textContent || "").trim())
      );
      if (allNbBtn) {
        allNbBtn.click();
        await sleep(350);
      }
      await syncSidebarInternal();
      return;
    }

    if (item.action === "goto_notebook_hub") {
      sessionStorage.setItem("__COMPANION_AUTO_SYNC_NB__", "1");
      location.href = "https://notebook.google.com/";
      return;
    }
    if (item.action === "goto_gemini_home") {
      lastActiveNotebook = null;
      location.href = "https://gemini.google.com/app";
      return;
    }

    if (item.action === "open_past_chat") {
      const prevUrl = location.href;
      let rowEl = item.domKey
        ? document.querySelector(`[data-companion-past-chat="${item.domKey}"]`)
        : null;
      if (!rowEl && item.title) {
        scrapeNotebookPastChats();
        rowEl = Array.from(document.querySelectorAll("[data-companion-past-chat]")).find((el) =>
          (el.textContent || "").includes(item.title)
        );
      }
      if (rowEl) {
        let innerTarget = rowEl;
        if (isNotebookHost) {
          const titleSpan = Array.from(rowEl.querySelectorAll("span, div")).find(
            (n) => n.children.length === 0 && (n.textContent || "").trim() === item.title
          );
          innerTarget = titleSpan || rowEl;
        } else {
          innerTarget =
            rowEl.querySelector("a[href], button:not([aria-label*='More' i]):not([role='checkbox'])") ||
            rowEl;
        }
        triggerRealisticClick(innerTarget);
      } else if (item.href) {
        sessionStorage.setItem(
          "__COMPANION_PENDING_THREAD__",
          JSON.stringify({
            kind: "notebook",
            title: item.title || "Notebook 对话",
            notebookTitle: item.notebookTitle,
          })
        );
        location.href = item.href;
        return;
      }

      await waitForCondition(() => location.href !== prevUrl, 600, 80);
      const waitStart = Date.now();
      let messages = [];
      while (Date.now() - waitStart < 4200) {
        messages = await scrapeFullThreadMessages();
        if (messages.length === 0 && isNotebookHost) {
          const srcView = document.querySelector(
            "source-viewer, .source-viewer-container, .source-content"
          );
          if (srcView && (srcView.textContent || "").trim().length > 20) {
            const md = serializeChildren(srcView, false)
              .replace(/[ \t]+\n/g, "\n")
              .replace(/\n{3,}/g, "\n\n")
              .trim();
            if (md) {
              messages = [
                {
                  id: `nb_src_${Date.now()}`,
                  role: "assistant",
                  content: md,
                  model: "Notebook 来源记录",
                  createdAt: Date.now(),
                },
              ];
            }
          }
        }
        if (messages.length > 0) break;
        await sleep(160);
      }

      emitEvent("gemini-thread-loaded", {
        kind: "notebook",
        notebookTitle:
          item.notebookTitle || (lastActiveNotebook && lastActiveNotebook.title) || "Notebook",
        title: item.title || "Notebook 对话",
        url: location.href,
        messages,
        pastChats: [],
      });
      reportStatusInternal(true);
      return;
    }

    if (
      item.action === "return_notebook_overview" ||
      item.action === "sync_notebook_past_chats"
    ) {
      const nbTitle = item.notebookTitle || (lastActiveNotebook && lastActiveNotebook.title);
      const onNotebookRoute = location.pathname.startsWith("/notebook/");
      let pastChats =
        item.action === "sync_notebook_past_chats" && onNotebookRoute
          ? scrapeNotebookPastChats()
          : [];

      if ((pastChats.length === 0 || !onNotebookRoute) && nbTitle && !isNotebookHost) {
        await syncSidebarInternal();
        const sidenav = getLeftSidenavRoot() || document.body;
        let nbEl = null;
        if (nbTitle) {
          nbEl = Array.from(
            sidenav.querySelectorAll('project-sidenav-list a[href*="/notebook/"], [data-companion-key]')
          ).find((el) => {
            const tSpan = el.querySelector(".title-text");
            const label =
              (tSpan && tSpan.textContent ? tSpan.textContent.trim() : "") ||
              (el.getAttribute("aria-label") || "").trim();
            return label === nbTitle;
          });
        }
        if (!nbEl && lastActiveNotebook && lastActiveNotebook.domKey) {
          nbEl = document.querySelector(`[data-companion-key="${lastActiveNotebook.domKey}"]`);
        }
        if (nbEl) {
          nbEl.click();
          lastActiveNotebook = {
            title: nbTitle,
            domKey: nbEl.getAttribute("data-companion-key") || undefined,
            url: nbEl.href || location.href,
          };
          await waitForCondition(() => location.pathname.startsWith("/notebook/"), 1200, 90);
        }
      }

      const waitStart = Date.now();
      while (Date.now() - waitStart < 3800) {
        pastChats = scrapeNotebookPastChats();
        if (pastChats.length > 0) break;
        await sleep(180);
      }

      const scroller = document.querySelector("infinite-scroller.project-chat-history-scroller");
      if (scroller && pastChats.length >= 4) {
        scroller.scrollTop = 900;
        await sleep(220);
        pastChats = scrapeNotebookPastChats();
        scroller.scrollTop = 0;
      }

      emitEvent("gemini-thread-loaded", {
        kind: "notebook",
        notebookTitle: nbTitle || "Notebook",
        title: nbTitle || "Notebook",
        url: location.href,
        messages: [],
        pastChats,
      });
      reportStatusInternal(true);
      return;
    }

    const prevUrl = location.href;
    let clicked = false;
    if (item.domKey) {
      const targetEl = document.querySelector(`[data-companion-key="${item.domKey}"]`);
      if (targetEl) {
        if (targetEl.tagName.toLowerCase() === "a") {
          targetEl.removeAttribute("target");
        }
        targetEl.querySelectorAll("a[target]").forEach((a) => a.removeAttribute("target"));
        triggerRealisticClick(targetEl);
        clicked = true;
      }
    }

    if (!clicked && item.href) {
      const spaAnchor = findMatchingSpaAnchor(normalizeComparableUrl(item.href));
      if (spaAnchor) {
        spaAnchor.removeAttribute("target");
        triggerRealisticClick(spaAnchor);
        clicked = true;
      } else {
        sessionStorage.setItem(
          "__COMPANION_PENDING_THREAD__",
          JSON.stringify({ kind: item.kind, title: item.title })
        );
        location.href = item.href;
        return;
      }
    }

    await waitForCondition(() => location.href !== prevUrl, 500, 70);
    await sleep(120);

    const waitStart = Date.now();
    let messages = [];
    let pastChats = [];

    while (Date.now() - waitStart < 3600) {
      messages = await scrapeFullThreadMessages();
      pastChats = item.kind === "notebook" ? scrapeNotebookPastChats() : [];
      if (messages.length > 0 || pastChats.length > 0) break;
      await sleep(160);
    }

    if (item.kind === "notebook") {
      lastActiveNotebook = {
        title: item.title,
        domKey: item.domKey,
        url: location.href,
      };
    } else {
      lastActiveNotebook = null;
    }

    emitEvent("gemini-thread-loaded", {
      kind: item.kind || (isNotebookHost ? "notebook" : "chat"),
      notebookTitle: item.kind === "notebook" ? item.title : undefined,
      title: item.title || document.title || "会话",
      url: location.href,
      messages,
      pastChats,
    });
    reportStatusInternal(true);
  }

  function checkAuthState() {
    const composer = findComposer();
    const signInBtn = document.querySelector(
      'a[href*="accounts.google.com/ServiceLogin"], a[aria-label^="Sign in" i], a[aria-label^="登录"]'
    );
    const avatar = document.querySelector(
      'a[aria-label*="Google Account" i], a[aria-label*="Google 账号"], img[src*="googleusercontent.com"]'
    );
    const onNotebookDashboard =
      isNotebookHost && !location.pathname.includes("/notebook/") && Boolean(avatar || !signInBtn);

    const loggedIn =
      (Boolean(composer) && (Boolean(avatar) || !signInBtn)) || onNotebookDashboard;
    const hasGuestComposer = Boolean(composer) && Boolean(signInBtn) && !avatar;

    return {
      ready: Boolean(composer) || onNotebookDashboard,
      loggedIn,
      hasGuestComposer,
      currentModel: detectCurrentModelBadge(),
      isNotebookMode: isNotebookHost,
      url: location.href,
    };
  }

  // ---- Universal Multimodal File & Image Upload (`payload.images` + `payload.files`) (P2-1) ----
  const MIME_EXT_MAP = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "text/csv": "csv",
    "text/html": "html",
    "text/css": "css",
    "text/javascript": "js",
    "application/javascript": "js",
    "application/json": "json",
    "application/xml": "xml",
    "application/zip": "zip",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "video/mp4": "mp4",
  };

  function dataUrlToFile(dataUrl, index, customName, customMime) {
    if (!dataUrl || typeof dataUrl !== "string") {
      throw new Error("Invalid file dataUrl");
    }
    let mime = customMime || "";
    let base64Body = dataUrl;

    if (dataUrl.startsWith("data:")) {
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx !== -1) {
        const header = dataUrl.slice(0, commaIdx);
        base64Body = dataUrl.slice(commaIdx + 1);
        const mimeMatch = header.match(/^data:([^;,]+)/i);
        if (!mime && mimeMatch) {
          mime = mimeMatch[1].trim();
        }
      }
    }

    if (!mime) mime = "application/octet-stream";
    const bstr = atob(base64Body);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8[i] = bstr.charCodeAt(i);
    }

    let finalName = (customName || "").trim();
    if (!finalName) {
      const ext =
        MIME_EXT_MAP[mime.toLowerCase()] ||
        (mime.startsWith("image/") ? mime.split("/")[1].replace(/[^a-z0-9]/gi, "") : "bin");
      finalName = `companion_upload_${Date.now()}_${index}.${ext || "bin"}`;
    }

    return new File([u8], finalName, { type: mime, lastModified: Date.now() });
  }

  function countAttachmentPreviews() {
    return document.querySelectorAll(
      "uploader-file-preview, .file-preview, .attachment-preview, .uploaded-file, rich-textarea img, .xap-filednd-preview"
    ).length;
  }

  function isUploadingAttachmentsNow() {
    const spinner = document.querySelector(
      'uploader-file-preview [role="progressbar"], .file-preview [role="progressbar"], uploader mat-progress-spinner, .file-upload-spinner, [aria-label*="Uploading" i], [aria-label*="正在上传"]'
    );
    return Boolean(spinner && spinner.offsetParent !== null);
  }

  function tryAssignFileInput(dt) {
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
    for (const input of fileInputs) {
      try {
        const nativeFilesSetter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "files"
        )?.set;
        if (nativeFilesSetter) {
          nativeFilesSetter.call(input, dt.files);
        } else {
          input.files = dt.files;
        }
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      } catch {
        // try next input
      }
    }
    return false;
  }

  function dispatchSyntheticDrop(targetEl, dt) {
    if (!targetEl) return;
    const eventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      dataTransfer: dt,
    };
    try {
      targetEl.dispatchEvent(new DragEvent("dragenter", eventInit));
      targetEl.dispatchEvent(new DragEvent("dragover", eventInit));
      targetEl.dispatchEvent(new DragEvent("drop", eventInit));
    } catch (e) {
      console.warn("[GeminiBridge] drop dispatch error:", e);
    }
  }

  async function uploadFilesIntoComposer(composer, fileObjects) {
    if (!fileObjects || fileObjects.length === 0) return;
    composer.focus();

    const dt = new DataTransfer();
    fileObjects.forEach((f) => dt.items.add(f));

    const allImages = fileObjects.every((f) => f.type && f.type.startsWith("image/"));
    const baselinePreviews = countAttachmentPreviews();
    let attached = false;

    // 1. For pure images, paste event into composer is fastest & native in Gemini Web
    if (allImages) {
      composer.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        })
      );
      const detectedPaste = await waitForCondition(
        () => countAttachmentPreviews() > baselinePreviews || isUploadingAttachmentsNow(),
        550,
        80
      );
      if (detectedPaste) attached = true;
    }

    // 2. For PDFs / code / documents (or if paste didn't attach), try existing <input type="file">
    if (!attached) {
      if (tryAssignFileInput(dt)) {
        const detectedInput = await waitForCondition(
          () => countAttachmentPreviews() > baselinePreviews || isUploadingAttachmentsNow(),
          600,
          80
        );
        if (detectedInput) attached = true;
      }
    }

    // 3. Synthetic Drag & Drop onto Gemini/Notebook uploader dropzone (handles PDF/code/multi-file without OS dialog!)
    if (!attached) {
      const dropTarget =
        document.querySelector(
          "rich-textarea, .input-area-container, .text-input-field, uploader, query-box, chat-panel"
        ) || composer;
      dispatchSyntheticDrop(dropTarget, dt);
      const detectedDrop = await waitForCondition(
        () => countAttachmentPreviews() > baselinePreviews || isUploadingAttachmentsNow(),
        650,
        80
      );
      if (detectedDrop) attached = true;
    }

    // 4. Last fallback: paste event for non-image files too
    if (!attached && !allImages) {
      composer.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        })
      );
      await sleep(300);
    }

    // Wait dynamically until upload progressbar clears and send button can activate (up to 20s for large PDFs)
    await sleep(240);
    const waitStart = Date.now();
    while (Date.now() - waitStart < 20000) {
      const uploading = isUploadingAttachmentsNow();
      const sendBtn = findSendButton();
      if (!uploading && (!sendBtn || isButtonEnabled(sendBtn))) {
        break;
      }
      await sleep(160);
    }
    await sleep(120);
  }

  function hasExpectedComposerText(composer, normalized) {
    const normTarget = String(normalized || "")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00A0/g, " ");
    const nonEmptyLines = normTarget
      .split("\n")
      .map((l) => l.replace(/[ \t\u00A0]+/g, " ").trim())
      .filter((l) => l.length > 0);

    const rawInner = typeof composer.innerText === "string" ? composer.innerText : "";
    const rawTextContent = typeof composer.textContent === "string" ? composer.textContent : "";
    const rawActual = (rawInner.trim() ? rawInner : rawTextContent)
      .replace(/\r\n?/g, "\n")
      .replace(/\u00A0/g, " ");
    const collapsedActual = rawActual.replace(/[ \t\u00A0]+/g, " ").trim();

    if (nonEmptyLines.length === 0) {
      return rawActual.length >= normTarget.length;
    }

    const firstLine = nonEmptyLines[0];
    const lastLine = nonEmptyLines[nonEmptyLines.length - 1];
    if (!collapsedActual.includes(firstLine) || !collapsedActual.includes(lastLine)) {
      return false;
    }

    const expectedCompactLen = normTarget.replace(/\s+/g, "").length;
    const actualCompactLen = rawActual.replace(/\s+/g, "").length;
    if (
      expectedCompactLen > 0 &&
      actualCompactLen < Math.max(1, Math.floor(expectedCompactLen * 0.85))
    ) {
      return false;
    }

    return true;
  }

  async function fillTextIntoComposer(composer, text) {
    if (!composer) return;
    const normalized = String(text || "").replace(/\r\n?/g, "\n");
    if (!normalized) return;

    composer.focus();
    if (composer.tagName.toLowerCase() === "textarea") {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value"
      )?.set;
      if (nativeSetter) {
        nativeSetter.call(composer, normalized);
      } else {
        composer.value = normalized;
      }
      composer.dispatchEvent(new Event("input", { bubbles: true }));
      composer.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(90);
      return;
    }

    // Clear any existing content cleanly without firing insertParagraph / Enter
    const sel = window.getSelection();
    if (sel) {
      try {
        if ((composer.textContent || "").trim().length > 0) {
          const clearRange = document.createRange();
          clearRange.selectNodeContents(composer);
          sel.removeAllRanges();
          sel.addRange(clearRange);
          try {
            document.execCommand("delete", false);
          } catch {
            // ignore if execCommand is restricted
          }
          await sleep(20);
        }

        const caretRange = document.createRange();
        if ((composer.textContent || "").trim().length > 0) {
          caretRange.selectNodeContents(composer);
        } else {
          caretRange.selectNodeContents(composer.firstChild || composer);
          caretRange.collapse(true);
        }
        sel.removeAllRanges();
        sel.addRange(caretRange);
      } catch {
        // ignore selection errors
      }
    }

    // Strategy A: Synthetic Paste (matches real Ctrl+V in Quill without firing Enter / insertParagraph)
    let populated = false;
    if (typeof ClipboardEvent !== "undefined" && typeof DataTransfer !== "undefined") {
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", normalized);
        const pasteEvt = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        composer.dispatchEvent(pasteEvt);
        await sleep(50);
        if (!isGeneratingNow() && hasExpectedComposerText(composer, normalized)) {
          populated = true;
        }
      } catch (err) {
        console.warn("[GeminiBridge] Synthetic paste fallback:", err);
      }
    }

    // Strategy B: Deterministic Quill paragraph <p> DOM injection (TrustedHTML-safe via replaceChildren)
    const applyDomParagraphs = () => {
      composer.focus();
      if (typeof composer.replaceChildren === "function") {
        composer.replaceChildren();
      } else {
        while (composer.firstChild) {
          composer.removeChild(composer.firstChild);
        }
      }

      const lines = normalized.split("\n");
      for (const line of lines) {
        const p = document.createElement("p");
        if (line.length > 0) {
          p.textContent = line;
        } else {
          p.appendChild(document.createElement("br"));
        }
        composer.appendChild(p);
      }

      if (composer.classList && composer.classList.contains("ql-blank")) {
        composer.classList.remove("ql-blank");
      }

      const selAfter = window.getSelection();
      if (selAfter) {
        try {
          const endRange = document.createRange();
          endRange.selectNodeContents(composer);
          endRange.collapse(false);
          selAfter.removeAllRanges();
          selAfter.addRange(endRange);
        } catch {
          // ignore selection errors
        }
      }

      try {
        composer.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            cancelable: false,
            inputType: "insertFromPaste",
            data: normalized,
          })
        );
      } catch {
        composer.dispatchEvent(new Event("input", { bubbles: true }));
      }
      composer.dispatchEvent(new Event("change", { bubbles: true }));
    };

    if (!populated) {
      applyDomParagraphs();
      await sleep(90);
      const textAfter = (composer.textContent || "").replace(/\u00A0/g, " ");
      const nonEmpty = normalized
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      const lastNonEmpty = nonEmpty.length > 0 ? nonEmpty[nonEmpty.length - 1] : "";
      if (
        !hasExpectedComposerText(composer, normalized) ||
        (lastNonEmpty && !textAfter.replace(/[ \t]+/g, " ").includes(lastNonEmpty.replace(/[ \t\u00A0]+/g, " ")))
      ) {
        applyDomParagraphs();
        await sleep(60);
      }
    } else {
      await sleep(40);
    }
  }

  // ---- MutationObserver + 80ms Throttled Streaming Engine (P0-4 + P1-4 + P2-1 + P2-4) ----
  let activeStreamAbort = null;

  async function sendPromptInternal(payload) {
    const {
      requestId,
      text = "",
      images = [],
      files = [],
      model = "",
      sessionWebUrl = "",
      _resumedFromNav = false,
    } = payload || {};

    // Allow brief settle if page is still loading
    if (document.readyState === "loading") {
      await waitForCondition(() => document.readyState !== "loading" && findComposer(), 900, 90);
    }

    let auth = checkAuthState();
    if (!auth.ready) {
      await waitForCondition(() => checkAuthState().ready, 700, 100);
      auth = checkAuthState();
    }

    if (isNotebookHost && !location.pathname.includes("/notebook/") && !sessionWebUrl) {
      emitEvent("gemini-stream-event", {
        requestId,
        type: "error",
        message: "当前处于 Notebook 列表页，请先在「历史与 Notebook」面板点选一个具体的 Notebook 进入对话。",
      });
      return;
    }

    if (!auth.ready || (!auth.loggedIn && !auth.hasGuestComposer)) {
      emitEvent("gemini-stream-event", {
        requestId,
        type: "auth-required",
        message: "请先在弹出的网页窗口登录 Google 账号，登录完成后即可直接对话。",
      });
      return;
    }

    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
      if (typeof activeStreamAbort.cleanup === "function") {
        activeStreamAbort.cleanup();
      }
    }
    const streamToken = { aborted: false, cleanup: null };
    activeStreamAbort = streamToken;

    try {
      // Align sessionWebUrl if provided and different from current URL (before submitting!)
      if (
        sessionWebUrl &&
        !_resumedFromNav &&
        !isGenericHomeUrl(sessionWebUrl) &&
        normalizeComparableUrl(sessionWebUrl) !== normalizeComparableUrl(location.href)
      ) {
        // Emit immediate started ACK so frontend 3.5s watchdog knows bridge received the prompt!
        emitEvent("gemini-stream-event", {
          requestId,
          type: "started",
          currentModel: detectCurrentModelBadge(),
          sessionWebUrl,
        });
        const alignRes = await alignToUrlInternal(sessionWebUrl, {
          emitThreadLoaded: false,
          pendingPromptPayload: payload,
        });
        if (alignRes.navigatedFullPage || streamToken.aborted) {
          return;
        }
      }

      if (model && !isNotebookHost) {
        const curBadge = detectCurrentModelBadge();
        if (curBadge && !isModelAlreadyActive(curBadge, model)) {
          await switchModelInternal(model);
        }
      }

      const composer = findComposer();
      if (!composer) {
        throw new Error("未检测到当前页面输入框，可在设置中打开网页会话窗检查状态。");
      }

      const activeModelAtStart = detectCurrentModelBadge();
      emitEvent("gemini-stream-event", {
        requestId,
        type: "started",
        currentModel: activeModelAtStart,
        sessionWebUrl: location.href,
      });

      // Assemble all image + arbitrary file attachments
      const allFileObjs = [];
      if (Array.isArray(images)) {
        images.forEach((imgUrl, idx) => {
          try {
            allFileObjs.push(dataUrlToFile(imgUrl, idx));
          } catch (e) {
            console.warn("[GeminiBridge] Failed converting image:", e);
          }
        });
      }
      if (Array.isArray(files)) {
        files.forEach((fileSpec, idx) => {
          if (!fileSpec || !fileSpec.dataUrl) return;
          try {
            allFileObjs.push(
              dataUrlToFile(
                fileSpec.dataUrl,
                images.length + idx,
                fileSpec.name,
                fileSpec.mimeType
              )
            );
          } catch (e) {
            console.warn("[GeminiBridge] Failed converting file:", e);
          }
        });
      }

      if (allFileObjs.length > 0) {
        await uploadFilesIntoComposer(composer, allFileObjs);
      }

      const liveComposer =
        composer && composer.isConnected ? composer : findComposer() || composer;
      const defaultAttachmentPrompt =
        files.length > 0 ? "请详细分析所附文件的内容。" : "请详细解析图片中的内容。";
      const finalPrompt =
        (text || "").trim() || (allFileObjs.length > 0 ? defaultAttachmentPrompt : "");
      await fillTextIntoComposer(liveComposer, finalPrompt);

      let sendBtn = findSendButton();
      let nudgedComposer = false;
      const waitSendStart = Date.now();
      while (Date.now() - waitSendStart < 6000) {
        sendBtn = findSendButton();
        if (sendBtn && isButtonEnabled(sendBtn)) break;
        if (!nudgedComposer && Date.now() - waitSendStart >= 400 && liveComposer.isConnected) {
          nudgedComposer = true;
          liveComposer.focus();
          try {
            liveComposer.dispatchEvent(
              new InputEvent("input", {
                bubbles: true,
                cancelable: false,
                inputType: "insertFromPaste",
                data: finalPrompt,
              })
            );
          } catch {
            liveComposer.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
        await sleep(80);
      }

      const baselineEls = getResponseElements();
      const preSendRespSet = new WeakSet(baselineEls);
      baselineEls.forEach((el) => {
        try {
          el.setAttribute("data-companion-pre-turn", requestId);
        } catch {
          // ignore
        }
      });

      const baselineUserEls = getUserQueryElements();
      const preSendUserSet = new WeakSet(baselineUserEls);
      baselineUserEls.forEach((el) => {
        try {
          el.setAttribute("data-companion-pre-turn", requestId);
        } catch {
          // ignore
        }
      });

      const baselineLastMarkdown =
        baselineEls.length > 0
          ? extractResponsePayload(baselineEls[baselineEls.length - 1], false).markdown
          : "";
      const normalizePromptMatch = (s) => (s || "").replace(/\s+/g, " ").trim();
      const finalPromptPrefix = normalizePromptMatch(finalPrompt).slice(0, 32);
      const baselineCanvasObj = extractActiveCanvas(null);
      const baselineCanvasKey = baselineCanvasObj
        ? `${baselineCanvasObj.title}\n${baselineCanvasObj.content}`
        : "";

      const sanitizeTurnCanvas = (canvasObj, respEl) => {
        if (!canvasObj) return undefined;
        if (
          baselineCanvasKey &&
          `${canvasObj.title}\n${canvasObj.content}` === baselineCanvasKey &&
          !(
            respEl &&
            typeof respEl.querySelector === "function" &&
            respEl.querySelector('immersive-entry-chip, [data-test-id*="immersive-chip" i]')
          )
        ) {
          return undefined;
        }
        return canvasObj;
      };

      if (sendBtn && isButtonEnabled(sendBtn)) {
        sendBtn.click();
      } else if (!isGeneratingNow()) {
        liveComposer.focus();
        liveComposer.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          })
        );
      }

      // Stream via MutationObserver + 80ms throttle + 600ms fallback heartbeat
      let targetResp = null;
      let lastEmittedMd = "";
      let lastEmittedThinking = "";
      let lastImgCount = 0;
      let lastCitationCount = 0;
      let lastCanvasSig = "";
      let sawAnyContent = false;
      let cachedStreamModel = activeModelAtStart;
      let lastModelRefreshAt = Date.now();

      const streamStart = Date.now();
      let lastActivityAt = streamStart;
      let lastGeneratingSeenAt = streamStart;

      await new Promise((resolveStream) => {
        let throttleTimer = null;
        let lastInspectAt = 0;
        let finished = false;

        const finishLoop = () => {
          if (finished) return;
          finished = true;
          if (throttleTimer) {
            clearTimeout(throttleTimer);
            throttleTimer = null;
          }
          clearInterval(heartbeatTimer);
          observer.disconnect();
          resolveStream();
        };

        streamToken.cleanup = finishLoop;

        const inspectOnce = () => {
          if (finished || streamToken.aborted) {
            finishLoop();
            return;
          }

          lastInspectAt = Date.now();
          if (lastInspectAt - streamStart > 240000) {
            finishLoop();
            return;
          }

          const currentEls = getResponseElements();
          const curUserEls = getUserQueryElements();

          let lastConnBaseResp = null;
          for (let i = baselineEls.length - 1; i >= 0; i--) {
            if (baselineEls[i] && baselineEls[i].isConnected) {
              lastConnBaseResp = baselineEls[i];
              break;
            }
          }
          let lastConnBaseUser = null;
          for (let i = baselineUserEls.length - 1; i >= 0; i--) {
            if (baselineUserEls[i] && baselineUserEls[i].isConnected) {
              lastConnBaseUser = baselineUserEls[i];
              break;
            }
          }

          const newUserEls = curUserEls.filter((u) => {
            if (!u) return false;
            if (
              preSendUserSet.has(u) ||
              u.getAttribute("data-companion-pre-turn") === requestId
            ) {
              return false;
            }
            if (lastConnBaseResp && !isStrictlyFollowingInDom(lastConnBaseResp, u)) {
              return false;
            }
            if (lastConnBaseUser && !isStrictlyFollowingInDom(lastConnBaseUser, u)) {
              return false;
            }
            if (
              (baselineUserEls.length > 0 || baselineEls.length > 0) &&
              !lastConnBaseResp &&
              !lastConnBaseUser &&
              finalPromptPrefix
            ) {
              const uNorm = normalizePromptMatch(u.textContent || "");
              if (!uNorm.includes(finalPromptPrefix)) {
                return false;
              }
            }
            return true;
          });
          const anchorUserEl = newUserEls.length > 0 ? newUserEls[newUserEls.length - 1] : null;

          const freshCandidates = currentEls.filter((el) => {
            if (!el) return false;
            if (
              preSendRespSet.has(el) ||
              el.getAttribute("data-companion-pre-turn") === requestId
            ) {
              return false;
            }
            if (lastConnBaseResp && !isStrictlyFollowingInDom(lastConnBaseResp, el)) {
              return false;
            }
            if (lastConnBaseUser && !isStrictlyFollowingInDom(lastConnBaseUser, el)) {
              return false;
            }
            if (anchorUserEl) {
              if (!isStrictlyFollowingInDom(anchorUserEl, el)) return false;
              if (
                (baselineUserEls.length > 0 || baselineEls.length > 0) &&
                !lastConnBaseResp &&
                !lastConnBaseUser &&
                currentEls.length <= baselineEls.length &&
                baselineLastMarkdown &&
                extractResponsePayload(el, false).markdown === baselineLastMarkdown
              ) {
                return false;
              }
              return true;
            }
            if (baselineUserEls.length > 0 || baselineEls.length > 0) {
              if (!lastConnBaseResp && !lastConnBaseUser) {
                return false;
              }
              if (
                baselineLastMarkdown &&
                extractResponsePayload(el, false).markdown === baselineLastMarkdown
              ) {
                return false;
              }
            }
            return true;
          });

          targetResp =
            freshCandidates.length > 0 ? freshCandidates[freshCandidates.length - 1] : null;

          const generating = isGeneratingNow();
          if (generating) {
            lastGeneratingSeenAt = lastInspectAt;
          }

          if (lastInspectAt - lastModelRefreshAt > 2500) {
            cachedStreamModel = detectCurrentModelBadge() || cachedStreamModel;
            lastModelRefreshAt = lastInspectAt;
          }

          if (targetResp) {
            const payloadSnap = extractResponsePayload(targetResp, true);
            payloadSnap.canvas = sanitizeTurnCanvas(payloadSnap.canvas, targetResp);
            const canvasSig = payloadSnap.canvas
              ? `${payloadSnap.canvas.title}\n${payloadSnap.canvas.content}`
              : "";

            const thinkingChanged =
              Boolean(payloadSnap.thinking) && payloadSnap.thinking !== lastEmittedThinking;
            const changed =
              payloadSnap.markdown !== lastEmittedMd ||
              thinkingChanged ||
              payloadSnap.generatedImages.length !== lastImgCount ||
              payloadSnap.citations.length !== lastCitationCount ||
              canvasSig !== lastCanvasSig;

            if (changed) {
              lastEmittedMd = payloadSnap.markdown;
              if (payloadSnap.thinking) {
                lastEmittedThinking = payloadSnap.thinking;
              }
              lastImgCount = payloadSnap.generatedImages.length;
              lastCitationCount = payloadSnap.citations.length;
              lastCanvasSig = canvasSig;
              lastActivityAt = lastInspectAt;

              if (
                lastEmittedMd ||
                lastEmittedThinking ||
                lastImgCount > 0 ||
                Boolean(payloadSnap.canvas)
              ) {
                sawAnyContent = true;
              }

              emitEvent("gemini-stream-event", {
                requestId,
                type: "delta",
                markdown: lastEmittedMd,
                thinking: lastEmittedThinking || undefined,
                currentModel: cachedStreamModel,
                sessionWebUrl: location.href,
                generatedImages:
                  payloadSnap.generatedImages.length > 0
                    ? payloadSnap.generatedImages
                    : undefined,
                citations:
                  payloadSnap.citations.length > 0 ? payloadSnap.citations : undefined,
                canvas: payloadSnap.canvas,
              });
            } else if (sawAnyContent && !generating) {
              const quietMs =
                lastInspectAt - Math.max(lastActivityAt, lastGeneratingSeenAt);
              const hasMainBody =
                Boolean(lastEmittedMd.trim()) ||
                lastImgCount > 0 ||
                Boolean(lastCanvasSig);

              // Distinguish thinking-only (>= 3200ms quiet) vs body present (>= 1100ms quiet)
              const requiredQuietMs = hasMainBody ? 1150 : 3300;
              if (quietMs >= requiredQuietMs) {
                finishLoop();
                return;
              }
            } else if (
              !sawAnyContent &&
              !generating &&
              lastInspectAt - streamStart > 16000 &&
              lastInspectAt - lastGeneratingSeenAt > 2000
            ) {
              finishLoop();
              return;
            }
          } else if (
            !generating &&
            lastInspectAt - streamStart > 16000 &&
            lastInspectAt - lastGeneratingSeenAt > 2000
          ) {
            finishLoop();
            return;
          }
        };

        const scheduleThrottledInspect = () => {
          if (finished || streamToken.aborted) return;
          const elapsed = Date.now() - lastInspectAt;
          if (elapsed >= 80) {
            if (throttleTimer) {
              clearTimeout(throttleTimer);
              throttleTimer = null;
            }
            inspectOnce();
          } else if (!throttleTimer) {
            throttleTimer = setTimeout(() => {
              throttleTimer = null;
              inspectOnce();
            }, 80 - elapsed);
          }
        };

        const observeRoot =
          document.querySelector("chat-window, chat-panel, main") || document.body;
        const observer = new MutationObserver(scheduleThrottledInspect);
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            "class",
            "aria-label",
            "aria-busy",
            "disabled",
            "aria-disabled",
            "src",
            "data-math",
          ],
        });

        // Lightweight 600ms fallback heartbeat for idle completion timing
        const heartbeatTimer = setInterval(inspectOnce, 600);
        scheduleThrottledInspect();
      });

      if (streamToken.aborted) return;

      // Final pass on targetResp: ensure all generated images are converted to WebP DataURLs,
      // and final citations + Canvas are captured cleanly!
      let finalImages = [];
      let finalCitations = [];
      let finalCanvas = undefined;

      if (targetResp) {
        const finalSnap = extractResponsePayload(targetResp, true);
        finalSnap.canvas = sanitizeTurnCanvas(finalSnap.canvas, targetResp);
        if (finalSnap.markdown) lastEmittedMd = finalSnap.markdown;
        if (finalSnap.thinking) lastEmittedThinking = finalSnap.thinking;
        finalCitations = finalSnap.citations;
        finalCanvas = finalSnap.canvas;
        finalImages = await resolveResponseImagesAsync(targetResp);
      }

      const finalModel = detectCurrentModelBadge() || cachedStreamModel;

      if (
        lastEmittedMd ||
        lastEmittedThinking ||
        finalImages.length > 0 ||
        Boolean(finalCanvas)
      ) {
        emitEvent("gemini-stream-event", {
          requestId,
          type: "done",
          markdown: lastEmittedMd,
          thinking: lastEmittedThinking || undefined,
          currentModel: finalModel,
          sessionWebUrl: location.href,
          generatedImages: finalImages.length > 0 ? finalImages : undefined,
          citations: finalCitations.length > 0 ? finalCitations : undefined,
          canvas: finalCanvas,
        });
      } else {
        const webBannerErr = detectWebErrorBanner();
        emitEvent("gemini-stream-event", {
          requestId,
          type: "error",
          message:
            webBannerErr ||
            "暂未读取到网页端回复，可点击设置中的「打开网页会话窗」确认页面状态。",
        });
      }
    } catch (err) {
      emitEvent("gemini-stream-event", {
        requestId,
        type: "error",
        message: err && err.message ? err.message : String(err),
      });
    }
  }

  function stopGenerationInternal() {
    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
      if (typeof activeStreamAbort.cleanup === "function") {
        activeStreamAbort.cleanup();
      }
    }
    const stopSelectors = [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      "button.stop-button",
      "button.send-button.stop",
      '[data-test-id*="stop" i] button',
    ];
    for (const sel of stopSelectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) {
        btn.click();
        break;
      }
    }
  }

  function newChatInternal() {
    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
      if (typeof activeStreamAbort.cleanup === "function") {
        activeStreamAbort.cleanup();
      }
    }
    lastActiveNotebook = null;
    if (isNotebookHost) {
      location.href = "https://gemini.google.com/app";
      return;
    }
    const newChatBtn = document.querySelector(
      '[data-test-id="new-chat-button"] button, a[aria-label*="New chat" i], button[aria-label*="New chat" i], a[aria-label*="发起新对话"], button[aria-label*="新对话"]'
    );
    if (newChatBtn) {
      newChatBtn.click();
    } else {
      location.href = "https://gemini.google.com/app";
    }
  }

  // ---- Native Gemini Listen / Web Speech TTS Integration (P2-4) ----
  let activeNativeTtsButton = null;
  let ttsMonitorTimer = null;

  function clearTtsMonitor(emitFalse = true) {
    if (ttsMonitorTimer) {
      clearInterval(ttsMonitorTimer);
      ttsMonitorTimer = null;
    }
    activeNativeTtsButton = null;
    if (emitFalse) {
      emitEvent("gemini-tts-state", { speaking: false });
    }
  }

  function isNativeTtsButtonPlaying(btn) {
    if (!btn || !document.contains(btn)) return false;
    const aria = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("mattooltip") || ""}`.toLowerCase();
    const iconTxt = (btn.textContent || "").toLowerCase();
    if (
      aria.includes("stop") ||
      aria.includes("pause") ||
      aria.includes("停止") ||
      aria.includes("暂停") ||
      btn.getAttribute("aria-pressed") === "true" ||
      iconTxt.includes("stop") ||
      iconTxt.includes("pause")
    ) {
      return true;
    }
    return false;
  }

  function findNativeListenButtonForText(targetText) {
    const responses = getResponseElements();
    if (responses.length === 0) return null;

    const cleanSnippet = (targetText || "")
      .replace(/[#*`>$_\[\]()~-]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48);

    let matchedResp = null;
    if (cleanSnippet.length >= 6) {
      for (let i = responses.length - 1; i >= 0; i--) {
        const respTxt = (responses[i].textContent || "").replace(/\s+/g, " ");
        if (respTxt.includes(cleanSnippet)) {
          matchedResp = responses[i];
          break;
        }
      }
    }
    if (!matchedResp) {
      matchedResp = responses[responses.length - 1];
    }

    // Reveal hover-only action buttons if needed
    matchedResp.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    matchedResp.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

    const ttsSelectors = [
      "tts-control button",
      'button[data-test-id*="tts" i]',
      'button[data-test-id*="listen" i]',
      'button[aria-label*="Listen" i]',
      'button[aria-label*="Read aloud" i]',
      'button[aria-label*="朗读"]',
      'button[aria-label*="收听"]',
      'button[aria-label*="播放"]',
      'button[mattooltip*="Listen" i]',
      'button[mattooltip*="朗读"]',
    ];

    for (const sel of ttsSelectors) {
      const btn = matchedResp.querySelector(sel);
      if (btn && btn.offsetParent !== null && isButtonEnabled(btn)) {
        return btn;
      }
    }

    // Icon ligature fallback (volume_up / text_to_speech)
    const actionBtns = Array.from(matchedResp.querySelectorAll("button"));
    for (const btn of actionBtns) {
      if (btn.offsetParent === null || !isButtonEnabled(btn)) continue;
      const iconEl = btn.querySelector("mat-icon, .mat-icon, .google-symbols");
      const iconName = `${iconEl?.getAttribute("data-mat-icon-name") || ""} ${
        iconEl?.getAttribute("fonticon") || ""
      } ${iconEl?.textContent || ""}`.toLowerCase();
      if (iconName.includes("volume_up") || iconName.includes("text_to_speech")) {
        return btn;
      }
    }

    return null;
  }

  function stripMarkdownForSpeech(md) {
    return String(md || "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/\$\$[\s\S]*?\$\$/g, " ")
      .replace(/\$[^$\n]+\$/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[\d{1,3}\]/g, "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/[*_~`>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function speakTextInternal(textOrOpts, stopArg) {
    let text = "";
    let stop = false;
    if (textOrOpts && typeof textOrOpts === "object") {
      text = String(textOrOpts.text || "");
      stop = Boolean(textOrOpts.stop);
    } else {
      text = String(textOrOpts || "");
      stop = Boolean(stopArg);
    }

    // Stop any ongoing speech first
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }

    if (activeNativeTtsButton && isNativeTtsButtonPlaying(activeNativeTtsButton)) {
      try {
        activeNativeTtsButton.click();
      } catch {
        // ignore
      }
    } else if (stop) {
      // Also check any other playing TTS button on the page
      const playingBtn = document.querySelector(
        'tts-control button[aria-label*="Stop" i], tts-control button[aria-label*="Pause" i], button[aria-label*="停止朗读"], button[aria-label*="暂停"]'
      );
      if (playingBtn) {
        try {
          playingBtn.click();
        } catch {
          // ignore
        }
      }
    }

    if (stop) {
      clearTtsMonitor(true);
      return;
    }

    clearTtsMonitor(false);

    // Priority 1: Native Gemini Web Listen / 朗读 button (high-naturalness cloud TTS)
    const nativeBtn = findNativeListenButtonForText(text);
    if (nativeBtn) {
      activeNativeTtsButton = nativeBtn;
      triggerRealisticClick(nativeBtn);
      emitEvent("gemini-tts-state", { speaking: true });

      let ticks = 0;
      let sawActiveState = false;
      ttsMonitorTimer = setInterval(() => {
        ticks += 1;
        const playingNow = isNativeTtsButtonPlaying(activeNativeTtsButton);
        if (playingNow) {
          sawActiveState = true;
        }
        // Give Gemini up to ~3.2s to synthesize audio and flip button state to playing/stop
        if ((sawActiveState && !playingNow) || (!sawActiveState && ticks >= 9) || ticks > 750) {
          // If native TTS never entered active state (e.g. unsupported in current view), fall back to Web Speech
          const shouldFallback = !sawActiveState && ticks >= 9;
          clearTtsMonitor(!shouldFallback);
          if (shouldFallback && text.trim()) {
            speakViaWebSpeechFallback(text);
          }
        }
      }, 400);
      return;
    }

    // Priority 2: Web Speech API (`window.speechSynthesis`)
    speakViaWebSpeechFallback(text);
  }

  function speakViaWebSpeechFallback(rawText) {
    const clean = stripMarkdownForSpeech(rawText);
    if (!clean || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      emitEvent("gemini-tts-state", { speaking: false });
      return;
    }

    const utter = new SpeechSynthesisUtterance(clean);
    const cjkMatches = clean.match(/[\u4e00-\u9fff]/g);
    const isChinese = Boolean(cjkMatches && cjkMatches.length >= Math.min(4, clean.length * 0.12));
    utter.lang = isChinese ? "zh-CN" : navigator.language || "en-US";

    try {
      const voices = window.speechSynthesis.getVoices() || [];
      const langPrefix = isChinese ? "zh" : utter.lang.slice(0, 2).toLowerCase();
      const preferred =
        voices.find(
          (v) =>
            v.lang.toLowerCase().startsWith(langPrefix) &&
            /natural|online|neural|google|xiaoxiao|yunxi/i.test(v.name)
        ) || voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
      if (preferred) utter.voice = preferred;
    } catch {
      // ignore
    }

    utter.onstart = () => emitEvent("gemini-tts-state", { speaking: true });
    utter.onend = () => clearTtsMonitor(true);
    utter.onerror = () => clearTtsMonitor(true);

    emitEvent("gemini-tts-state", { speaking: true });
    window.speechSynthesis.speak(utter);

    let idleChecks = 0;
    ttsMonitorTimer = setInterval(() => {
      if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
        idleChecks += 1;
        if (idleChecks >= 2) {
          clearTtsMonitor(true);
        }
      } else {
        idleChecks = 0;
      }
    }, 500);
  }

  let lastAuthJson = "";
  function reportStatusInternal(force = false) {
    const state = checkAuthState();
    const json = JSON.stringify(state);
    if (force || json !== lastAuthJson) {
      lastAuthJson = json;
      emitEvent("gemini-auth-state", state);
    }
  }

  window.__GEMINI_COMPANION_BRIDGE__ = {
    sendPrompt: sendPromptInternal,
    stopGeneration: stopGenerationInternal,
    newChat: newChatInternal,
    switchModel: switchModelInternal,
    setThinkingLevel: setThinkingLevelInternal,
    discoverModels: discoverModelsInternal,
    syncSidebar: syncSidebarInternal,
    openWorkspaceItem: openWorkspaceItemInternal,
    openUrl: openUrlInternal,
    openGem: openGemInternal,
    speakText: speakTextInternal,
    reportStatus: () => reportStatusInternal(true),
  };

  setInterval(() => reportStatusInternal(false), 2000);
  setTimeout(async () => {
    reportStatusInternal(true);

    // 1. Resume pending prompt if `sendPrompt` triggered a full-page `sessionWebUrl` navigation
    const pendingPromptRaw = sessionStorage.getItem("__COMPANION_PENDING_PROMPT__");
    if (pendingPromptRaw) {
      sessionStorage.removeItem("__COMPANION_PENDING_PROMPT__");
      try {
        const promptPayload = JSON.parse(pendingPromptRaw);
        await waitForCondition(() => findComposer(), 4500, 120);
        sendPromptInternal(promptPayload);
      } catch (e) {
        console.warn("[GeminiBridge] Failed resuming pending prompt:", e);
      }
    }

    // 2. Pre-sync sidebar Notebooks, Chats & Gems once ready in background
    if (isGeminiHost) {
      await syncSidebarInternal();
      for (let attempt = 0; attempt < 5; attempt++) {
        if (hasEmittedModelsOnce) break;
        if (findModelMenuTrigger()) {
          if (!hasEmittedModelsOnce) {
            await discoverModelsInternal();
          }
          break;
        }
        await sleep(700);
      }
    }

    // 3. Handle cross-page navigation thread load or notebook hub sync
    const pendingRaw = sessionStorage.getItem("__COMPANION_PENDING_THREAD__");
    if (pendingRaw) {
      sessionStorage.removeItem("__COMPANION_PENDING_THREAD__");
      try {
        const meta = JSON.parse(pendingRaw);
        await waitForCondition(
          () => getResponseElements().length > 0 || findComposer(),
          3200,
          120
        );
        await sleep(250);
        const messages = await scrapeFullThreadMessages();
        const pastChats = meta.kind === "notebook" ? scrapeNotebookPastChats() : [];
        emitEvent("gemini-thread-loaded", {
          kind: meta.kind || (isNotebookHost ? "notebook" : "chat"),
          notebookTitle: meta.notebookTitle || (meta.kind === "notebook" ? meta.title : undefined),
          title:
            meta.title ||
            document.title.replace(/\s*-\s*(Gemini|NotebookLM).*$/i, "").trim() ||
            "会话",
          url: location.href,
          messages,
          pastChats,
        });
      } catch {
        // ignore
      }
    }

    if (sessionStorage.getItem("__COMPANION_AUTO_SYNC_NB__") === "1") {
      sessionStorage.removeItem("__COMPANION_AUTO_SYNC_NB__");
      await waitForCondition(
        () => document.querySelector('project-button, a[href*="/notebook/"]'),
        3000,
        140
      );
      await syncSidebarInternal();
    }
  }, 800);
})();
