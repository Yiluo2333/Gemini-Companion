(function () {
  if (window !== window.top) return;
  function isAllowedCompanionHost(hostname) {
    if (!hostname || typeof hostname !== "string") return false;
    const h = hostname.toLowerCase();
    return (
      h === "gemini.google.com" ||
      h.endsWith(".gemini.google.com") ||
      h === "notebook.google.com" ||
      h.endsWith(".notebook.google.com") ||
      h === "notebooklm.google.com" ||
      h.endsWith(".notebooklm.google.com")
    );
  }

  const host = location.hostname;
  const isGeminiHost = host === "gemini.google.com" || host.endsWith(".gemini.google.com");
  const isNotebookHost =
    host === "notebook.google.com" ||
    host.endsWith(".notebook.google.com") ||
    host === "notebooklm.google.com" ||
    host.endsWith(".notebooklm.google.com");
  if (!isGeminiHost && !isNotebookHost) return;
  if (window.__GEMINI_COMPANION_BRIDGE__) return;

  // Keep target="_blank" / window.open inside this same bridged WebView when hostname matches
  const origOpen = window.open;
  window.open = function (url, target, features) {
    if (typeof url === "string" && url.trim()) {
      try {
        const parsed = new URL(url, location.origin);
        if (
          (parsed.protocol === "https:" || parsed.protocol === "http:") &&
          isAllowedCompanionHost(parsed.hostname)
        ) {
          location.href = parsed.href;
          return window;
        }
      } catch {
        // fall through to origOpen
      }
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

  function stripGoogleAccountPrefix(pathname) {
    return String(pathname || "/").replace(/^\/u\/\d+(?=\/|$)/, "") || "/";
  }

  function getActiveAccountPrefix() {
    const m = String(location.pathname || "").match(/^(\/u\/\d+)(?=\/|$)/);
    return m ? m[1] : "";
  }

  function getGeminiAppHomeUrl() {
    const prefix = getActiveAccountPrefix();
    return `https://gemini.google.com${prefix}/app`;
  }

  function normalizeComparableUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    try {
      const u = new URL(rawUrl, location.origin);
      const cleanPath = stripGoogleAccountPrefix(u.pathname).replace(/\/+$/, "") || "/";
      return `${u.origin}${cleanPath}`;
    } catch {
      return rawUrl
        .trim()
        .replace(/\/u\/\d+(?=\/|$)/, "")
        .replace(/\/+$/, "");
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

  const NON_MODEL_LABEL_RE =
    /^(unlock\b|upgrade\b|get\s+gemini|try\s+gemini|gemini\s+advanced\b|google\s+one\b|learn\s+more|manage\b|temporary\s+chat|more\s+models|view\s+all|periodic\s+table|settings|help|activity|feedback|saved\s+info|extensions|public\s+links|new\s+chat|解锁|升级|了解详情|临时对话|更多模型|元素周期表|设置|帮助|反馈|发起新对话|新对话)/i;

  function extractPureModelName(parts, itemEl) {
    if (!parts || parts.length === 0) return "";
    const cleanedParts = parts
      .map((p) =>
        String(p || "")
          .replace(/[🔒🔐]/g, "")
          .replace(/\s*\((?:limit\s+resets|额度重置)[^)]*\)\s*$/i, "")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean);
    if (cleanedParts.length === 0) return "";

    const first = cleanedParts[0];
    if (NON_MODEL_LABEL_RE.test(first) && cleanedParts.length === 1) {
      return "";
    }

    const validLines = cleanedParts.filter((line) => !NON_MODEL_LABEL_RE.test(line));
    if (validLines.length === 0) return "";

    // 1. Match known versioned Gemini model names across ALL lines (handles <gem-menu-item> where line 0 is description and line 1 is "4 Hydrogen")
    const verRe =
      /\b(\d+(?:\.\d+)?\s+(?:Hydrogen|Neon|Carbon|Argon|Potassium|Helium|Lithium|Beryllium|Boron|Nitrogen|Oxygen|Fluorine|Sodium|Magnesium|Aluminum|Silicon|Phosphorus|Sulfur|Chlorine|Flash(?:-Lite)?|Pro|Ultra|Nano|Thinking|Experimental)(?:\s+(?:Experimental|Preview|Thinking|Lite|\d+(?:-\d+)?))?)\b/i;
    for (const line of validLines) {
      const m = line.match(verRe);
      if (m) return m[1].trim();
    }

    // 2. Match generic versioned Gemini models across ALL lines (e.g. "4 Argon", "5 Nova", "3.0 Pro")
    for (const line of validLines) {
      if (/^\d+(?:\.\d+)?\s+[A-Z][A-Za-z0-9.-]{1,18}$/.test(line)) {
        return line;
      }
    }

    // 3. Match Auto / 自动 across lines
    for (const line of validLines) {
      if (/^(auto|自动)$/i.test(line)) {
        return "Auto";
      }
    }
    if (/^auto\b/i.test(validLines[0])) {
      return "Auto";
    }

    // 4. Match standalone model codenames or localized model labels across lines
    const standaloneRe =
      /^(?:Gemini\s+)?(Hydrogen|Neon|Carbon|Argon|Potassium|Deep\s+Research|Flash(?:-Lite)?(?:\s+Thinking)?|Pro|Ultra|Thinking|Fast|快速|思考|进阶版|专业版)(?:\s+(?:Experimental|Preview|Lite))?$/i;
    for (const line of validLines) {
      const m = line.match(standaloneRe);
      if (m) {
        return line.replace(/^Gemini\s+/i, "").trim();
      }
    }

    // 5. Fallback via data-test-id="bard-mode-option-..." or explicit menuitemradio/data-mode-id
    if (itemEl && typeof itemEl.getAttribute === "function") {
      const hasModeAttr =
        itemEl.hasAttribute?.("data-mode-id") ||
        /^bard-mode-option-/i.test(itemEl.getAttribute("data-test-id") || "") ||
        itemEl.getAttribute("role") === "menuitemradio";
      if (hasModeAttr) {
        // When <gem-menu-item> puts description on line 0 and short title on line 1, prefer shorter title-like line
        const candidate =
          validLines.length >= 2 && validLines[1].length <= 24 && validLines[0].length > validLines[1].length
            ? validLines[1]
            : validLines[0];
        if (
          candidate &&
          candidate.length <= 28 &&
          !/^(low|medium|high|minimal|低|中|高)$/i.test(candidate) &&
          !NON_MODEL_LABEL_RE.test(candidate)
        ) {
          return candidate;
        }
      }
    }

    return "";
  }

  function isElementVisible(el) {
    if (!el) return false;
    if (el.hidden) return false;
    const style = el.style;
    if (style && (style.display === "none" || style.visibility === "hidden")) {
      return false;
    }
    if (el.offsetParent !== null && el.offsetParent !== undefined) {
      return true;
    }
    if (typeof window.getComputedStyle === "function") {
      try {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false;
        if (typeof el.getClientRects === "function") {
          const rects = el.getClientRects();
          return Boolean(rects && rects.length > 0);
        }
        if (cs && cs.position === "fixed") return true;
      } catch {
        // ignore
      }
    }
    if (typeof el.getClientRects === "function") {
      try {
        const rects = el.getClientRects();
        if (rects && rects.length > 0) return true;
      } catch {
        // ignore
      }
    }
    return el.offsetParent === undefined;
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
      'button gem-icon[fonticon="stop"]',
      'button gem-icon[data-mat-icon-name="stop"]',
      'button gem-icon[icon="stop"]',
      "chat-panel mat-spinner",
      "model-response mat-progress-spinner",
      "model-response mat-spinner",
      'model-response [aria-label*="Loading" i]',
      'model-response [aria-label*="加载"]',
      'bard-avatar[aria-busy="true"]',
      "bard-avatar.thinking",
      "bard-avatar.loading",
      "model-response mat-progress-bar",
      ".response-container-content .loading-spinner",
      'model-thoughts [aria-busy="true"]',
      'model-response [aria-busy="true"]',
      ".loading-dots",
      ".thinking-progress-indicator",
      // Imagen shimmer / image generation progress loaders
      "generated-image mat-progress-spinner",
      "generated-image mat-progress-bar",
      'generated-image [role="progressbar"]',
      'generated-image [aria-busy="true"]',
      "generated-image .loading",
      "generated-image .shimmer",
      "generated-image .image-loader",
      "single-image .loading",
      "single-image .shimmer",
      ".generated-image-placeholder",
      // Canvas / immersive-panel streaming progress indicators
      "immersive-panel mat-progress-bar",
      "immersive-panel mat-progress-spinner",
      'immersive-panel [role="progressbar"]',
      'immersive-panel [aria-busy="true"]',
      "code-immersive-panel mat-progress-bar",
      "document-immersive-panel mat-progress-bar",
      "immersive-entry-chip mat-progress-spinner",
      'immersive-entry-chip [role="progressbar"]',
      // Deep Research progress indicators
      "deep-research-panel mat-progress-bar",
      "deep-research-panel mat-progress-spinner",
      'deep-research-panel [role="progressbar"]',
      '[data-test-id*="deep-research" i] [role="progressbar"]',
      '[data-test-id*="deep-research" i] mat-progress-bar',
      '[data-test-id*="deep-research" i] mat-progress-spinner',
      'research-steps [aria-busy="true"]',
      ".deep-research-progress",
      ".research-in-progress",
    ];
    for (const sel of stopSelectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (!el) continue;
        if (typeof el.closest === "function" && el.closest("tts-control")) continue;
        const target =
          (typeof el.closest === "function" && el.closest("button")) || el;
        if (isElementVisible(target)) return true;
      }
    }

    // Check google-symbols / lumi-symbols / gem-icon stop ligatures inside composer / input area buttons
    const symbolIcons = document.querySelectorAll(
      "rich-textarea button .google-symbols, rich-textarea button .lumi-symbols, rich-textarea button gem-icon, .input-area-container button .google-symbols, .input-area-container button .lumi-symbols, .input-area-container button gem-icon, query-box button .google-symbols, query-box button mat-icon"
    );
    for (const icon of symbolIcons) {
      const token = `${icon.getAttribute?.("data-mat-icon-name") || ""} ${
        icon.getAttribute?.("fonticon") || ""
      } ${icon.textContent || ""}`
        .trim()
        .toLowerCase();
      if (/\b(stop|stop_circle)\b/.test(token)) {
        const btn = typeof icon.closest === "function" ? icon.closest("button") : icon;
        if (btn && !(typeof btn.closest === "function" && btn.closest("tts-control")) && isElementVisible(btn)) {
          return true;
        }
      }
    }

    return false;
  }

  function isDeepResearchActiveNow() {
    const curBadge = detectCurrentModelBadge();
    if (curBadge && /deep\s*research/i.test(curBadge)) return true;
    const drEl = document.querySelector(
      'deep-research-panel, [data-test-id*="deep-research" i], research-steps, .deep-research-progress, .research-in-progress'
    );
    return Boolean(drEl && isElementVisible(drEl));
  }

  function hasResponseCompletionActions(respEl) {
    if (!respEl || typeof respEl.querySelectorAll !== "function") return false;
    const actionBar =
      typeof respEl.querySelector === "function"
        ? respEl.querySelector(
            'message-actions, .message-actions, .response-footer-actions, [data-test-id*="message-actions" i]'
          )
        : null;
    const scope = actionBar || respEl;
    const btns = Array.from(scope.querySelectorAll("button"));
    for (const btn of btns) {
      if (
        typeof btn.closest === "function" &&
        btn.closest("code-block, pre, model-thoughts, sources-carousel, grounding-sources")
      ) {
        continue;
      }
      if (!isElementVisible(btn)) continue;
      const aria = `${btn.getAttribute?.("aria-label") || ""} ${
        btn.getAttribute?.("mattooltip") || ""
      } ${btn.getAttribute?.("data-test-id") || ""}`.toLowerCase();
      if (
        /\b(good response|bad response|copy|regenerate|redo|modify response)\b/.test(aria) ||
        /赞同|不赞同|复制|重新生成|重试|修改回复/.test(aria)
      ) {
        return true;
      }
      const iconEls =
        typeof btn.querySelectorAll === "function"
          ? Array.from(
              btn.querySelectorAll(
                "gem-icon, mat-icon, .mat-icon, .google-symbols, .lumi-symbols, [data-mat-icon-name], [fonticon]"
              )
            )
          : [];
      const iconTxt = iconEls
        .map(
          (n) =>
            `${n.getAttribute?.("data-mat-icon-name") || ""} ${
              n.getAttribute?.("fonticon") || ""
            } ${n.textContent || ""}`
        )
        .join(" ")
        .toLowerCase();
      if (/\b(thumb_up|thumb_down|content_copy|refresh|redo)\b/.test(iconTxt)) {
        return true;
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

  // ---- Direct Angular <bard-mode-switcher> Engine + Serialized DOM Fallback ----
  let overlayLockChain = Promise.resolve();
  let hasEmittedModelsOnce = false;
  function runWithOverlayLock(taskFn) {
    const next = overlayLockChain.then(taskFn, taskFn);
    overlayLockChain = next.catch(() => {});
    return next;
  }

  let cachedAngularLViewMap = null;

  function isMapLike(v) {
    return Boolean(
      v &&
        typeof v === "object" &&
        typeof v.get === "function" &&
        typeof v.entries === "function" &&
        typeof v.values === "function" &&
        typeof v.size === "number"
    );
  }

  function findAngularLViewMap() {
    if (isMapLike(cachedAngularLViewMap) && cachedAngularLViewMap.size > 0) {
      return cachedAngularLViewMap;
    }
    const namespaces = [];
    if (window.default_BardChatUi && typeof window.default_BardChatUi === "object") {
      namespaces.push(window.default_BardChatUi);
    }
    for (const k of Object.keys(window)) {
      if ((k.startsWith("default_") || k === "_") && k !== "default_BardChatUi") {
        try {
          const ns = window[k];
          if (ns && typeof ns === "object") namespaces.push(ns);
        } catch {
          // ignore
        }
      }
    }
    for (const ns of namespaces) {
      for (const key of Object.keys(ns)) {
        let val;
        try {
          val = ns[key];
        } catch {
          continue;
        }
        if (!isMapLike(val) || val.size === 0) continue;
        const firstEntry = val.entries().next().value;
        if (
          firstEntry &&
          typeof firstEntry[0] === "number" &&
          Array.isArray(firstEntry[1]) &&
          firstEntry[1].length >= 15 &&
          typeof firstEntry[1][1] === "object"
        ) {
          cachedAngularLViewMap = val;
          return val;
        }
      }
    }
    return null;
  }

  function extractLViewFromNgContext(ctx, lViewMap) {
    if (ctx == null) return null;
    if (typeof ctx === "number" && isMapLike(lViewMap)) {
      const mapped = lViewMap.get(ctx);
      return Array.isArray(mapped) ? mapped : null;
    }
    if (Array.isArray(ctx)) return ctx;
    if (typeof ctx === "object" && Array.isArray(ctx.lView)) return ctx.lView;
    return null;
  }

  function isModeSwitcherInstance(obj) {
    return Boolean(
      obj &&
        typeof obj === "object" &&
        !Array.isArray(obj) &&
        !(typeof Node !== "undefined" && obj instanceof Node) &&
        obj.bardModeService &&
        typeof obj.bardModeService === "object" &&
        typeof obj.togglePopover === "function" &&
        typeof obj.startNewConversation === "function"
    );
  }

  function extractModeSwitcherFromLView(lView, expectedHostEl) {
    if (!Array.isArray(lView)) return null;
    if (isModeSwitcherInstance(lView[8])) return lView[8];
    if (Array.isArray(lView[15]) && isModeSwitcherInstance(lView[15][8])) {
      return lView[15][8];
    }

    // Scan ALL slots (Gemini parent LViews routinely have 250+ slots!)
    let fallback = null;
    for (let i = 0; i < lView.length; i++) {
      const slot = lView[i];
      if (!slot || typeof slot !== "object") continue;
      if (Array.isArray(slot)) {
        const slotHost = Array.isArray(slot[0]) ? slot[0][0] : slot[0];
        if (expectedHostEl && slotHost === expectedHostEl && isModeSwitcherInstance(slot[8])) {
          return slot[8];
        }
        if (isModeSwitcherInstance(slot[8])) {
          if (!fallback) fallback = slot[8];
        } else if (Array.isArray(slot[15]) && isModeSwitcherInstance(slot[15][8])) {
          if (!fallback) fallback = slot[15][8];
        }
        continue;
      }
      if (isModeSwitcherInstance(slot)) {
        return slot;
      }
    }
    return fallback;
  }

  function findAngularZone(hostEl) {
    const candidates = [];
    if (hostEl) {
      candidates.push(hostEl);
      if (typeof hostEl.querySelectorAll === "function") {
        candidates.push(
          ...Array.from(hostEl.querySelectorAll("button, [tabindex], div")).slice(0, 14)
        );
      }
    }
    if (typeof document.querySelectorAll === "function") {
      candidates.push(...Array.from(document.querySelectorAll("button")).slice(0, 16));
    }
    for (const el of candidates) {
      if (!el || typeof el !== "object") continue;
      let props = [];
      try {
        props = Object.getOwnPropertyNames(el);
      } catch {
        continue;
      }
      for (const prop of props) {
        if (!prop.startsWith("__zone_symbol__")) continue;
        let tasks;
        try {
          tasks = el[prop];
        } catch {
          continue;
        }
        if (!Array.isArray(tasks)) continue;
        for (const t of tasks) {
          if (
            t &&
            t.zone &&
            typeof t.zone.run === "function" &&
            t.zone.name === "angular"
          ) {
            return t.zone;
          }
        }
      }
    }
    return null;
  }

  function runInAngularZone(entry, fn) {
    const zone = entry && entry.angularZone;
    if (zone && typeof zone.run === "function") {
      return zone.run(fn);
    }
    return fn();
  }

  function findBardModeSwitcherEntry() {
    if (isNotebookHost) return null;
    const lViewMap = findAngularLViewMap();

    // 1. Deep scan of Angular 18+ LView registry Map (recursing nested child LViews up to depth 4)
    if (lViewMap) {
      const matches = [];
      const seenComps = new Set();
      const seenLViews = new Set();
      const walkLView = (lv, depth) => {
        if (!Array.isArray(lv) || depth > 4 || seenLViews.has(lv)) return;
        seenLViews.add(lv);
        const rawHost = lv[0];
        const hostNode =
          rawHost && typeof rawHost === "object" && !Array.isArray(rawHost)
            ? rawHost
            : null;
        if (Array.isArray(lv[15]) && isModeSwitcherInstance(lv[15][8])) {
          const c15 = lv[15][8];
          if (!seenComps.has(c15)) {
            seenComps.add(c15);
            const h15 =
              lv[15][0] && typeof lv[15][0] === "object" && !Array.isArray(lv[15][0])
                ? lv[15][0]
                : hostNode;
            matches.push({ comp: c15, hostEl: h15 });
          }
        }
        for (let i = 0; i < lv.length; i++) {
          const slot = lv[i];
          if (!slot || typeof slot !== "object") continue;
          if (Array.isArray(slot)) {
            walkLView(slot, depth + 1);
            continue;
          }
          if (isModeSwitcherInstance(slot) && !seenComps.has(slot)) {
            seenComps.add(slot);
            matches.push({ comp: slot, hostEl: hostNode });
          }
        }
      };

      for (const lv of lViewMap.values()) {
        walkLView(lv, 0);
      }
      if (matches.length > 0) {
        matches.sort((a, b) => {
          const aConn = a.hostEl ? a.hostEl.isConnected !== false : false;
          const bConn = b.hostEl ? b.hostEl.isConnected !== false : false;
          if (aConn !== bConn) return Number(bConn) - Number(aConn);
          const aVis = a.hostEl ? isElementVisible(a.hostEl) : false;
          const bVis = b.hostEl ? isElementVisible(b.hostEl) : false;
          return Number(bVis) - Number(aVis);
        });
        const best = matches[0];
        const domHost =
          best.hostEl ||
          (typeof document.querySelector === "function"
            ? document.querySelector("bard-mode-switcher")
            : null);
        return {
          comp: best.comp,
          hostEl: domHost,
          angularZone: findAngularZone(domHost),
        };
      }
    }

    // 2. Host, ancestor & descendant __ngContext__ lookup (Google's exact `bys` formula + window.ng)
    if (typeof document.querySelectorAll !== "function") return null;
    const hosts = Array.from(document.querySelectorAll("bard-mode-switcher"));
    if (hosts.length === 0) return null;
    hosts.sort((a, b) => Number(isElementVisible(b)) - Number(isElementVisible(a)));

    for (const hostEl of hosts) {
      if (!hostEl) continue;
      try {
        if (window.ng && typeof window.ng.getComponent === "function") {
          const direct = window.ng.getComponent(hostEl);
          if (direct && typeof direct === "object" && direct.bardModeService) {
            return {
              comp: direct,
              hostEl,
              angularZone: findAngularZone(hostEl),
            };
          }
        }
      } catch {
        // ignore
      }

      const probeNodes = [hostEl];
      if (hostEl.parentNode) probeNodes.push(hostEl.parentNode);
      if (typeof hostEl.querySelectorAll === "function") {
        probeNodes.push(...Array.from(hostEl.querySelectorAll("*")).slice(0, 20));
      }

      let fallbackCandidate = null;
      for (const node of probeNodes) {
        if (!node) continue;
        const propNames = Object.getOwnPropertyNames(node).filter(
          (k) => k === "__ngContext__" || k.includes("ngContext")
        );
        if (!propNames.includes("__ngContext__") && "__ngContext__" in node) {
          propNames.unshift("__ngContext__");
        }
        for (const prop of propNames) {
          let lView = null;
          try {
            lView = extractLViewFromNgContext(node[prop], lViewMap);
          } catch {
            lView = null;
          }
          if (!lView) continue;
          const found = extractModeSwitcherFromLView(lView, hostEl);
          if (found) {
            if (typeof found.startNewConversation === "function") {
              return {
                comp: found,
                hostEl,
                angularZone: findAngularZone(hostEl),
              };
            }
            if (!fallbackCandidate) fallbackCandidate = found;
          }
        }
      }
      if (fallbackCandidate) {
        return {
          comp: fallbackCandidate,
          hostEl,
          angularZone: findAngularZone(hostEl),
        };
      }
    }
    return null;
  }

  function findBardModeSwitcherComponent() {
    const entry = findBardModeSwitcherEntry();
    return entry ? entry.comp : null;
  }

  function isAngularSignalGetter(obj, key) {
    if (!obj || !Object.prototype.hasOwnProperty.call(obj, key)) return false;
    let fn;
    try {
      fn = obj[key];
    } catch {
      return false;
    }
    if (typeof fn !== "function" || fn.length !== 0) return false;
    if (fn.__ngSignal__ === true) return true;
    try {
      return Object.getOwnPropertySymbols(fn).length > 0;
    } catch {
      return false;
    }
  }

  function readObservableSync(obs) {
    if (!obs || typeof obs !== "object" || typeof obs.subscribe !== "function") {
      return { emitted: false, value: undefined };
    }
    let emitted = false;
    let value;
    let sub = null;
    let syncDone = false;
    try {
      sub = obs.subscribe({
        next(v) {
          emitted = true;
          value = v;
          if (syncDone && sub && typeof sub.unsubscribe === "function") {
            try {
              sub.unsubscribe();
            } catch {
              // ignore
            }
          }
        },
        error() {},
      });
      syncDone = true;
      if (sub && typeof sub.unsubscribe === "function") {
        sub.unsubscribe();
      }
    } catch {
      if (sub && typeof sub.unsubscribe === "function") {
        try {
          sub.unsubscribe();
        } catch {
          // ignore
        }
      }
    }
    return { emitted, value };
  }

  function cleanAngularModelTitle(rawItem) {
    if (!rawItem || typeof rawItem !== "object") return "";
    // Gather known string fields plus any other short string properties on rawItem (handles Closure field swaps like title="Deeper analysis" + description/e3b/x8a="4 Neon")
    const rawStrings = [
      rawItem.e3b,
      rawItem.x8a,
      rawItem.description,
      rawItem.Q5,
      rawItem.title,
      rawItem.displayName,
    ];
    for (const k of Object.keys(rawItem)) {
      if (
        k === "id" ||
        k === "modeId" ||
        k === "xG" ||
        k === "modeCategory" ||
        k === "ibc" ||
        k === "S1" ||
        k === "Bva" ||
        k === "F7h" ||
        k === "J6a" ||
        k === "Pn" ||
        k === "H2h" ||
        k === "qSa" ||
        k === "icon"
      ) {
        continue;
      }
      const v = rawItem[k];
      if (typeof v === "string" && v.length > 0 && v.length <= 36) {
        rawStrings.push(v);
      }
    }

    const candidates = rawStrings
      .filter((v) => typeof v === "string")
      .map((v) =>
        v
          .replace(/[🔒🔐]/g, "")
          .replace(/\s*\((?:limit\s+resets|额度重置)[^)]*\)\s*$/i, "")
          .replace(/\s+/g, " ")
          .trim()
      )
      .filter(Boolean);
    if (candidates.length === 0) return "";

    for (const c of candidates) {
      if (/^(auto|自动)$/i.test(c)) return "Auto";
    }
    for (const c of candidates) {
      if (
        /^\d+(?:\.\d+)?\s+[A-Za-z][A-Za-z0-9.-]{1,22}(?:\s+(?:Experimental|Preview|Thinking|Lite|\d+(?:-\d+)?))?$/i.test(
          c
        ) &&
        !NON_MODEL_LABEL_RE.test(c)
      ) {
        return c;
      }
    }
    const standaloneCodenameRe =
      /^(?:Gemini\s+)?(Hydrogen|Neon|Carbon|Argon|Potassium|Flash(?:-Lite)?|Pro|Ultra|Thinking|Fast|快速|思考|进阶版|专业版)$/i;
    for (const c of candidates) {
      if (standaloneCodenameRe.test(c)) {
        return c.replace(/^Gemini\s+/i, "").trim();
      }
    }
    const primary = candidates[0];
    if (NON_MODEL_LABEL_RE.test(primary)) return "";
    return primary;
  }

  function findAngularSelectModeMethod(comp) {
    if (!comp || typeof comp !== "object") return null;
    let proto = Object.getPrototypeOf(comp);
    while (proto && proto !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (
          key === "constructor" ||
          key === "startNewConversation" ||
          key === "togglePopover"
        ) {
          continue;
        }
        const desc = Object.getOwnPropertyDescriptor(proto, key);
        if (!desc || typeof desc.value !== "function") continue;
        let src = "";
        try {
          src = Function.prototype.toString.call(desc.value);
        } catch {
          continue;
        }
        if (
          src.includes(".modeId") &&
          !src.includes(".agentId") &&
          !src.includes(".Nc.next") &&
          (src.includes("startNewConversation") ||
            src.includes("bardModeService") ||
            src.includes(".mode"))
        ) {
          const lockMatch = /\bif\s*\(\s*[a-zA-Z_$][\w$]*\.([a-zA-Z_$][\w$]*)\s*\)/.exec(src);
          const lockedProp =
            lockMatch &&
            lockMatch[1] !== "disabled" &&
            lockMatch[1] !== "modeId" &&
            lockMatch[1] !== "mode"
              ? lockMatch[1]
              : "jBa";
          return { fn: desc.value, lockedProp };
        }
      }
      proto = Object.getPrototypeOf(proto);
    }
    return null;
  }

  function findAngularSelectThinkingMethod(comp) {
    if (!comp || typeof comp !== "object") return null;
    let proto = Object.getPrototypeOf(comp);
    while (proto && proto !== Object.prototype) {
      for (const key of Object.getOwnPropertyNames(proto)) {
        if (key === "constructor") continue;
        const desc = Object.getOwnPropertyDescriptor(proto, key);
        if (!desc || typeof desc.value !== "function") continue;
        let src = "";
        try {
          src = Function.prototype.toString.call(desc.value);
        } catch {
          continue;
        }
        if (
          src.includes("thinkingLevel") &&
          src.includes("routingVariantId") &&
          src.includes("bardModeService")
        ) {
          return desc.value;
        }
      }
      proto = Object.getPrototypeOf(proto);
    }
    if (comp.Zk && typeof comp.Zk === "object") {
      for (const k of Object.keys(comp.Zk)) {
        const fn = comp.Zk[k];
        if (typeof fn === "function" && fn.length === 2) {
          return fn;
        }
      }
    }
    return null;
  }

  function triggerAngularChangeDetection(comp) {
    if (!comp || typeof comp !== "object") return;
    try {
      if (window.ng && typeof window.ng.applyChanges === "function") {
        window.ng.applyChanges(comp);
        return;
      }
    } catch {
      // ignore
    }
    try {
      for (const k of Object.getOwnPropertyNames(comp)) {
        const v = comp[k];
        if (
          v &&
          typeof v === "object" &&
          typeof v.markForCheck === "function" &&
          typeof v.detectChanges === "function"
        ) {
          v.markForCheck();
          v.detectChanges();
          break;
        }
      }
    } catch {
      // ignore
    }
  }

  function isGeminiModeCategory(cat) {
    return typeof cat === "string" && cat.startsWith("MODE_CATEGORY_");
  }

  function isUnlockedModeObject(x) {
    return Boolean(
      x &&
        typeof x === "object" &&
        typeof x.id === "string" &&
        typeof x.title === "string" &&
        isGeminiModeCategory(x.modeCategory)
    );
  }

  function isGroupedMenuModeObject(x) {
    return Boolean(
      x &&
        typeof x === "object" &&
        typeof x.modeId === "string" &&
        typeof x.title === "string" &&
        isGeminiModeCategory(x.modeCategory)
    );
  }

  function readActiveModelBadgeFromAngular(comp) {
    if (!comp || typeof comp !== "object") return "";
    const fullState = readAngularModeState(comp);
    if (fullState && fullState.activeBadge) {
      return fullState.activeBadge;
    }
    let activeObj = null;
    let unlockedModes = null;
    const stringSignals = [];

    if (comp.bardModeService && typeof comp.bardModeService === "object") {
      for (const k of Object.getOwnPropertyNames(comp.bardModeService)) {
        const subVal = comp.bardModeService[k];
        if (!subVal || typeof subVal !== "object" || typeof subVal.subscribe !== "function") {
          continue;
        }
        const { emitted, value } = readObservableSync(subVal);
        if (emitted && !Array.isArray(value) && isUnlockedModeObject(value)) {
          activeObj = value;
          break;
        }
      }
    }

    for (const key of Object.getOwnPropertyNames(comp)) {
      if (!isAngularSignalGetter(comp, key)) continue;
      let val;
      try {
        val = comp[key]();
      } catch {
        continue;
      }
      if (!val) continue;
      if (!activeObj && !Array.isArray(val) && isUnlockedModeObject(val)) {
        activeObj = val;
      } else if (
        Array.isArray(val) &&
        val.length > 0 &&
        val.every((x) => isUnlockedModeObject(x))
      ) {
        unlockedModes = val;
      } else if (typeof val === "string" && val.length > 0 && val.length <= 64) {
        stringSignals.push(val);
      }
    }

    if (activeObj) {
      if (unlockedModes) {
        const matched = unlockedModes.find((m) => m.id === activeObj.id);
        if (matched) {
          const t = cleanAngularModelTitle(matched);
          if (t) return t;
        }
      }
      const directTitle = cleanAngularModelTitle(activeObj);
      if (directTitle) return directTitle;
    }

    if (unlockedModes && stringSignals.length > 0) {
      for (const s of stringSignals) {
        const matched = unlockedModes.find((m) => m.id === s);
        if (matched) {
          const t = cleanAngularModelTitle(matched);
          if (t) return t;
        }
      }
    }

    return "";
  }

  function extractModeItemsFromGroupedArray(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return [];
    if (arr.every((x) => isGroupedMenuModeObject(x))) {
      return arr;
    }
    const flattened = [];
    for (const group of arr) {
      if (!group || typeof group !== "object" || Array.isArray(group)) continue;
      for (const v of Object.values(group)) {
        if (Array.isArray(v) && v.some((x) => isGroupedMenuModeObject(x))) {
          for (const item of v) {
            if (isGroupedMenuModeObject(item)) {
              flattened.push(item);
            }
          }
        }
      }
    }
    return flattened;
  }

  function readAngularModeState(comp) {
    if (!comp || typeof comp !== "object") return null;

    let signalMenuItems = [];
    let unlockedBaseModes = [];
    let activeSignalMode = null;
    let activeThinkingObj = null;
    const thinkingArrays = [];
    const stringSignals = [];

    for (const key of Object.getOwnPropertyNames(comp)) {
      if (!isAngularSignalGetter(comp, key)) continue;
      let val;
      try {
        val = comp[key]();
      } catch {
        continue;
      }
      if (val == null) continue;

      if (Array.isArray(val)) {
        if (val.length === 0) continue;
        const first = val[0];
        if (!first || typeof first !== "object") continue;
        if (val.every((x) => isGroupedMenuModeObject(x))) {
          if (val.length > signalMenuItems.length) {
            signalMenuItems = val;
          }
        } else if (val.every((x) => isUnlockedModeObject(x) && !("modeId" in x))) {
          if (val.length > unlockedBaseModes.length) {
            unlockedBaseModes = val;
          }
        } else if (
          val.every((x) => x && "thinkingLevel" in x && typeof x.title === "string")
        ) {
          thinkingArrays.push(val);
        }
      } else if (typeof val === "object") {
        if (isUnlockedModeObject(val)) {
          activeSignalMode = val;
        } else if ("thinkingLevel" in val && typeof val.title === "string") {
          activeThinkingObj = val;
        }
      } else if (typeof val === "string" && val.length > 0 && val.length <= 64) {
        stringSignals.push(val);
      }
    }

    let activeBmsMode = null;
    let bmsThinkingEnum = undefined;
    let bmsRoutingVariantId = undefined;
    if (comp.bardModeService && typeof comp.bardModeService === "object") {
      for (const k of Object.getOwnPropertyNames(comp.bardModeService)) {
        const subVal = comp.bardModeService[k];
        if (!subVal || typeof subVal !== "object" || typeof subVal.subscribe !== "function") {
          continue;
        }
        const { emitted, value } = readObservableSync(subVal);
        if (!emitted || value == null) continue;
        if (!Array.isArray(value) && isUnlockedModeObject(value)) {
          activeBmsMode = value;
        } else if (
          Array.isArray(value) &&
          unlockedBaseModes.length === 0 &&
          value.length > 0 &&
          value.every((x) => isUnlockedModeObject(x))
        ) {
          unlockedBaseModes = value;
        } else if (typeof value === "string" && value.startsWith("THINKING_LEVEL_")) {
          bmsThinkingEnum = value;
        }
      }
    }

    let groupedMenuItems = signalMenuItems;
    let activeObsModeItem = null;
    if (groupedMenuItems.length === 0) {
      for (const key of Object.getOwnPropertyNames(comp)) {
        let propVal;
        try {
          propVal = comp[key];
        } catch {
          continue;
        }
        if (
          !propVal ||
          typeof propVal !== "object" ||
          typeof propVal.subscribe !== "function"
        ) {
          continue;
        }
        const { emitted, value } = readObservableSync(propVal);
        if (!emitted || !value) continue;
        if (Array.isArray(value)) {
          const extracted = extractModeItemsFromGroupedArray(value);
          if (extracted.length > groupedMenuItems.length) {
            groupedMenuItems = extracted;
          }
        } else if (!Array.isArray(value) && isGroupedMenuModeObject(value)) {
          activeObsModeItem = value;
        }
      }
    }

    const sourceItems =
      groupedMenuItems.length > 0 ? groupedMenuItems : unlockedBaseModes;
    if (sourceItems.length === 0) return null;

    const selectModeMeta = findAngularSelectModeMethod(comp);
    const lockedProp = selectModeMeta ? selectModeMeta.lockedProp : "jBa";
    const unlockedIdSet = new Set(
      unlockedBaseModes.map((m) => String(m.id || "").trim()).filter(Boolean)
    );

    const knownIds = new Set(
      sourceItems.map((x) => String(x.modeId ?? x.id ?? "").trim()).filter(Boolean)
    );

    let activeModeId = "";
    if (activeBmsMode && activeBmsMode.id && knownIds.has(String(activeBmsMode.id))) {
      activeModeId = String(activeBmsMode.id);
    } else if (
      activeSignalMode &&
      activeSignalMode.id &&
      knownIds.has(String(activeSignalMode.id))
    ) {
      activeModeId = String(activeSignalMode.id);
    } else if (
      activeObsModeItem &&
      activeObsModeItem.modeId &&
      knownIds.has(String(activeObsModeItem.modeId))
    ) {
      activeModeId = String(activeObsModeItem.modeId);
    } else {
      for (const s of stringSignals) {
        if (knownIds.has(s)) {
          activeModeId = s;
          break;
        }
      }
    }
    if (!activeModeId && (activeBmsMode?.id || activeSignalMode?.id)) {
      activeModeId = String(activeBmsMode?.id || activeSignalMode?.id);
    }

    const models = [];
    const byKey = new Map();
    const isGroupedSource = groupedMenuItems.length > 0;

    for (const raw of sourceItems) {
      const cleanName = cleanAngularModelTitle(raw);
      if (!cleanName) continue;
      const rawModeId = String(raw.modeId ?? raw.id ?? "").trim();
      const locked = isGroupedSource
        ? Boolean(raw.disabled) ||
          Boolean(lockedProp && raw[lockedProp]) ||
          Boolean(raw.jBa) ||
          Object.values(raw).some((v) => v === "lock") ||
          (unlockedIdSet.size > 0 && rawModeId !== "" && !unlockedIdSet.has(rawModeId))
        : Boolean(raw.disabled);
      const selected = !locked && Boolean(activeModeId && rawModeId === activeModeId);

      const entry = {
        id: cleanName,
        title: cleanName,
        subtitle: "",
        badge: cleanName,
        locked,
        selected,
        _rawModeId: rawModeId,
        _rawItem: raw,
      };

      const dedupKey = cleanName.toLowerCase();
      if (byKey.has(dedupKey)) {
        const prevIdx = byKey.get(dedupKey);
        if (models[prevIdx].locked && !entry.locked) {
          models[prevIdx] = entry;
        }
        continue;
      }
      byKey.set(dedupKey, models.length);
      models.push(entry);
    }

    if (models.length === 0) return null;

    if (!models.some((m) => m.selected)) {
      const activeTitle = cleanAngularModelTitle(activeBmsMode || activeSignalMode);
      if (activeTitle) {
        const matchByTitle = models.find(
          (m) => !m.locked && m.badge.toLowerCase() === activeTitle.toLowerCase()
        );
        if (matchByTitle) matchByTitle.selected = true;
      }
    }

    const selectedModel = models.find((m) => m.selected && !m.locked);
    const activeBadge = selectedModel
      ? selectedModel.badge
      : cleanAngularModelTitle(activeBmsMode || activeSignalMode) || "";

    // Resolve selectable Thinking Levels for the active model (only when >= 2 options exist)
    let chosenThinkingRaw = [];
    const multiThinkingArrays = thinkingArrays.filter((arr) => arr.length >= 2);
    if (multiThinkingArrays.length > 0) {
      chosenThinkingRaw = multiThinkingArrays[multiThinkingArrays.length - 1];
    } else if (selectedModel && Array.isArray(selectedModel._rawItem?.gx) && selectedModel._rawItem.gx.length >= 2) {
      chosenThinkingRaw = selectedModel._rawItem.gx;
    }

    const thinkingLevels = [];
    const seenThinking = new Set();
    for (const rawT of chosenThinkingRaw) {
      if (!rawT || Boolean(rawT.disabled)) continue;
      const tTitle = String(rawT.title || "").trim();
      if (!tTitle) continue;
      const tKey = tTitle.toLowerCase();
      if (seenThinking.has(tKey)) continue;
      seenThinking.add(tKey);

      let isSelected = false;
      if (activeThinkingObj) {
        const sameLevel = rawT.thinkingLevel === activeThinkingObj.thinkingLevel;
        const sameVariant =
          !activeThinkingObj.routingVariantId ||
          !rawT.routingVariantId ||
          rawT.routingVariantId === activeThinkingObj.routingVariantId;
        isSelected = sameLevel && sameVariant;
      } else if (bmsThinkingEnum !== undefined) {
        isSelected =
          rawT.thinkingLevel === bmsThinkingEnum &&
          (!bmsRoutingVariantId || rawT.routingVariantId === bmsRoutingVariantId);
      }

      thinkingLevels.push({
        id: tTitle,
        title: tTitle,
        subtitle: "",
        selected: isSelected,
        _rawThinking: rawT,
      });
    }

    if (thinkingLevels.length < 2) {
      thinkingLevels.length = 0;
    } else if (!thinkingLevels.some((t) => t.selected) && activeThinkingObj?.title) {
      const byTitle = thinkingLevels.find(
        (t) => t.title.toLowerCase() === String(activeThinkingObj.title).trim().toLowerCase()
      );
      if (byTitle) byTitle.selected = true;
    }

    const activeT = thinkingLevels.find((t) => t.selected);
    return {
      models,
      activeModeId,
      activeBadge,
      thinkingLevels,
      activeThinkingLevel: thinkingLevels.length === 0 ? "" : activeT ? activeT.id : "",
      selectModeMeta,
    };
  }

  function stripInternalModelFields(state) {
    return {
      models: state.models.map(({ _rawModeId, _rawItem, ...rest }) => rest),
      activeBadge: state.activeBadge,
      thinkingLevels: state.thinkingLevels.map(({ _rawThinking, ...rest }) => rest),
      activeThinkingLevel: state.activeThinkingLevel,
    };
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
    const comp = findBardModeSwitcherComponent();
    if (comp) {
      const angBadge = readActiveModelBadgeFromAngular(comp);
      if (angBadge) return angBadge;
    }
    const trigger = findModelMenuTrigger();
    if (!trigger) return "";
    const parts = extractLeafParts(trigger);
    return extractPureModelName(parts);
  }

  const MENU_OVERLAY_PANEL_SELECTOR =
    '.cdk-overlay-pane gem-popover, .cdk-overlay-pane gem-menu, .cdk-overlay-pane [role="menu"], .cdk-overlay-pane .mat-mdc-menu-panel, gem-popover, gem-menu';
  const MENU_OVERLAY_ITEM_SELECTOR =
    'gem-menu-item, [data-mode-id], [data-test-id^="bard-mode-option-"], [data-test-id="thinking-level-option"], [data-test-id="thinking-level-header"], .cdk-overlay-pane [role="menu"] [role="menuitem"], .cdk-overlay-pane [role="menu"] [role="menuitemradio"], .cdk-overlay-pane [role="menu"] .mat-mdc-menu-item, .cdk-overlay-pane [role="menu"] button, .cdk-overlay-pane .mat-mdc-menu-panel [role="menuitem"], .cdk-overlay-pane .mat-mdc-menu-panel [role="menuitemradio"], .cdk-overlay-pane .mat-mdc-menu-panel .mat-mdc-menu-item, .cdk-overlay-pane .mat-mdc-menu-panel button';

  function isOverlayPaneVisible(pane) {
    if (!pane) return false;
    if (
      pane.hidden ||
      (typeof pane.getAttribute === "function" && pane.getAttribute("aria-hidden") === "true")
    ) {
      return false;
    }
    return isElementVisible(pane);
  }

  function isPeriodicElementButtonText(txt) {
    return /^\d{1,3}\s+[A-Z][a-z]?(?:\s+[A-Za-z]+)?$/.test(String(txt || "").trim());
  }

  function findPeriodicTableOverlay() {
    const panes = Array.from(document.querySelectorAll(".cdk-overlay-pane")).filter((p) =>
      isOverlayPaneVisible(p)
    );
    for (const pane of panes) {
      const paneText = (pane.textContent || pane.innerText || "").replace(/\s+/g, " ");
      if (/periodic\s+table|元素周期表/i.test(paneText)) {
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
          'button[aria-label*="Close" i], button[aria-label*="关闭"], [mat-dialog-close], [matdialogclose], button.close-button, button.close-btn, button[data-test-id*="close" i]'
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
                  "gem-icon, mat-icon, .mat-icon, .google-symbols, .lumi-symbols, svg, [data-mat-icon-name], [fonticon]"
                )
              )
            : [];
        const iconTokens = iconEls
          .map((n) => {
            const useEl =
              typeof n.querySelector === "function" ? n.querySelector("use") : null;
            const useHref = useEl
              ? `${useEl.getAttribute?.("href") || ""} ${useEl.getAttribute?.("xlink:href") || ""}`
              : "";
            return `${
              (typeof n.getAttribute === "function" && n.getAttribute("data-mat-icon-name")) || ""
            } ${(typeof n.getAttribute === "function" && n.getAttribute("fonticon")) || ""} ${
              (typeof n.getAttribute === "function" && n.getAttribute("icon")) || ""
            } ${(typeof n.getAttribute === "function" && n.getAttribute("name")) || ""} ${useHref} ${
              n.textContent || ""
            }`;
          })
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

      // Safe header close button fallback (explicitly inside header/title container and never an element tile)
      if (!closeBtn && typeof ptPane.querySelector === "function") {
        try {
          const headerBtn = ptPane.querySelector(
            "header button, [mat-dialog-title] button, .dialog-header button, .modal-header button"
          );
          if (headerBtn) {
            const hTxt = (headerBtn.textContent || headerBtn.innerText || "")
              .replace(/\s+/g, " ")
              .trim();
            if (!isPeriodicElementButtonText(hTxt)) {
              closeBtn = headerBtn;
            }
          }
        } catch {
          // ignore
        }
      }
    }

    if (closeBtn) {
      dispatchMenuClick(closeBtn);
    }

    // Also click any visible CDK backdrop to dismiss modal cleanly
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

  function hasOpenMenuOverlay() {
    return getOpenMenuPanelElements(null).length > 0 || hasOpenOverlayMenuItems();
  }

  async function openCleanModelMenu(trigger) {
    if (!trigger) return;
    if (findPeriodicTableOverlay()) {
      await dismissPeriodicTableOverlay();
      await sleep(60);
    }

    if (!hasOpenMenuOverlay()) {
      trigger.click();
      await waitForCondition(() => hasOpenMenuOverlay(), 500, 40);
      await sleep(80);
    }

    if (findPeriodicTableOverlay()) {
      await dismissPeriodicTableOverlay();
      await sleep(80);
      if (!hasOpenMenuOverlay()) {
        trigger.click();
        await waitForCondition(() => hasOpenMenuOverlay(), 500, 40);
        await sleep(80);
      }
    }
  }

  function hasOpenOverlayMenuItems() {
    const els = Array.from(document.querySelectorAll(MENU_OVERLAY_ITEM_SELECTOR));
    return els.some(
      (el) =>
        isElementVisible(el) &&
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
                'gem-popover, gem-menu, gem-menu-item, [data-mode-id], [role="menu"], [role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-panel, .mat-mdc-menu-item'
              )
            : false
        )
    );
  }

  function isModelAlreadyActive(curBadge, targetModel) {
    if (!curBadge || !targetModel) return false;
    const cur = String(curBadge).trim().toLowerCase();
    const norm = String(targetModel).trim().toLowerCase();
    if (!cur || !norm || norm === "gemini") return false;
    return cur === norm || norm.endsWith(" " + cur) || cur.endsWith(" " + norm);
  }

  function resolveActiveBadgeFromModels(models, fallbackBadge) {
    const activeM = models.find((m) => m.selected && !m.locked);
    if (activeM) return activeM.badge;
    const cur = String(fallbackBadge || detectCurrentModelBadge() || "").trim();
    if (!cur) return "";
    const curLower = cur.toLowerCase();
    const bySuffix = models.find(
      (m) =>
        !m.locked &&
        (m.badge.toLowerCase() === curLower ||
          m.badge.toLowerCase().endsWith(" " + curLower) ||
          curLower.endsWith(" " + m.badge.toLowerCase()))
    );
    return bySuffix ? bySuffix.badge : cur;
  }

  const UPSELL_BADGE_RE =
    /\b(unlock|upgrade|try\s+gemini|gemini\s+advanced|google\s+one|plus)\b|解锁|升级/i;

  function inspectMenuItemFlags(el, linesArg) {
    if (!el) return { locked: false, selected: false };
    const rawHtml = (el.innerHTML || "").toLowerCase();
    const rawText = el.textContent || el.innerText || "";
    const cls = (
      typeof el.className === "string"
        ? el.className
        : (typeof el.getAttribute === "function" && el.getAttribute("class")) || ""
    ).toLowerCase();

    const iconNodes =
      typeof el.querySelectorAll === "function"
        ? Array.from(
            el.querySelectorAll(
              "gem-icon, mat-icon, .mat-icon, .google-symbols, .lumi-symbols, svg, [data-mat-icon-name], [fonticon], [fonticonname]"
            )
          ).filter(
            (n) =>
              !n.hidden &&
              !(n.classList && n.classList.contains("hidden")) &&
              isElementVisible(n)
          )
        : [];
    const iconTexts = iconNodes
      .map((n) => {
        const useEl =
          typeof n.querySelector === "function" ? n.querySelector("use") : null;
        const useHref = useEl
          ? `${useEl.getAttribute?.("href") || ""} ${useEl.getAttribute?.("xlink:href") || ""}`
          : "";
        return `${n.getAttribute?.("data-mat-icon-name") || ""} ${
          n.getAttribute?.("fonticon") || ""
        } ${n.getAttribute?.("fonticonname") || ""} ${n.fontIconName || ""} ${
          n.getAttribute?.("icon") || ""
        } ${n.getAttribute?.("name") || ""} ${
          n.getAttribute?.("aria-label") || ""
        } ${useHref} ${n.textContent || ""}`;
      })
      .join(" ")
      .toLowerCase();

    const lines = Array.isArray(linesArg) ? linesArg : extractCleanLines(el);
    const secondaryLinesText = lines.slice(1).join(" ");

    const badgeEls =
      typeof el.querySelectorAll === "function"
        ? Array.from(
            el.querySelectorAll(
              '[class*="badge" i], [class*="pill" i], [class*="chip" i], [class*="tag" i], [class*="upsell" i], [class*="upgrade" i], [class*="lock" i], [data-test-id*="upsell" i], [data-test-id*="upgrade" i], [data-test-id*="lock" i]'
            )
          )
        : [];
    const badgeText = badgeEls.map((b) => b.textContent || b.innerText || "").join(" ");
    const hasLockedChildClass =
      typeof el.querySelector === "function" &&
      Boolean(
        el.querySelector(
          '.locked, .is-locked, .upsell, .upsell-badge, .upgrade-badge, [class*="paywall" i], [aria-disabled="true"]'
        )
      );

    const hasDisabledAttr =
      Boolean(el.disabled) ||
      (typeof el.getAttribute === "function" &&
        (el.getAttribute("aria-disabled") === "true" ||
          (typeof el.hasAttribute === "function" &&
            el.hasAttribute("disabled") &&
            el.getAttribute("disabled") !== "false")));

    const hasLockedClass =
      /\b(locked|is-locked|disabled|is-disabled|mat-mdc-menu-item-disabled|upsell|paywall|upgrade|premium-locked)\b/i.test(
        cls
      ) || hasLockedChildClass;

    const locked =
      hasDisabledAttr ||
      hasLockedClass ||
      iconTexts.includes("lock") ||
      rawHtml.includes('"lock"') ||
      rawText.includes("🔒") ||
      rawText.includes("🔐") ||
      UPSELL_BADGE_RE.test(secondaryLinesText) ||
      UPSELL_BADGE_RE.test(badgeText);

    const rawSelected =
      (typeof el.getAttribute === "function" &&
        (el.getAttribute("aria-checked") === "true" ||
          el.getAttribute("aria-current") === "true" ||
          el.getAttribute("aria-selected") === "true")) ||
      Boolean(el.classList && el.classList.contains("is-selected")) ||
      Boolean(el.classList && el.classList.contains("mdc-list-item--selected")) ||
      /\b(check|done|check_circle)\b/.test(iconTexts);

    return { locked, selected: !locked && rawSelected };
  }

  const SIDENAV_EXCLUSION_SELECTOR =
    "project-sidenav-list, gem-nav-list-item, bard-sidenav-container, bard-sidenav, side-navigation-content, side-navigation-v2, potato-side-nav, mat-sidenav, nav, mat-snack-bar-container";
  const PANEL_QUERY_SELECTOR =
    'gem-popover, gem-menu, [data-test-id="thinking-level-list"], [role="menu"], .mat-mdc-menu-panel';
  const PANEL_ITEM_QUERY_SELECTOR =
    'gem-menu-item[data-mode-id], [data-mode-id], [data-test-id^="bard-mode-option-"], [data-test-id="thinking-level-option"], [data-test-id="thinking-level-header"], [role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-item, button';
  const PANEL_PRIMARY_ITEM_SELECTOR =
    'gem-menu-item, [data-mode-id], [data-test-id^="bard-mode-option-"], [data-test-id="thinking-level-option"], [data-test-id="thinking-level-header"], [role="menuitem"], [role="menuitemradio"], .mat-mdc-menu-item';

  function getOpenMenuPanelElements(ptOverlay) {
    const panels = [];
    const seen = new Set();
    const overlayPanes = Array.from(document.querySelectorAll(".cdk-overlay-pane")).filter((p) =>
      isOverlayPaneVisible(p)
    );

    for (const pane of overlayPanes) {
      if (
        ptOverlay &&
        (ptOverlay === pane ||
          (typeof ptOverlay.contains === "function" && ptOverlay.contains(pane)))
      ) {
        continue;
      }
      if (
        typeof pane.querySelector === "function" &&
        pane.querySelector("mat-snack-bar-container, project-sidenav-list")
      ) {
        continue;
      }
      if (typeof pane.matches === "function" && pane.matches(PANEL_QUERY_SELECTOR)) {
        if (!seen.has(pane)) {
          seen.add(pane);
          panels.push(pane);
        }
      }
      if (typeof pane.querySelectorAll === "function") {
        const subMenus = Array.from(pane.querySelectorAll(PANEL_QUERY_SELECTOR));
        for (const m of subMenus) {
          if (
            typeof m.closest === "function" &&
            m.closest(SIDENAV_EXCLUSION_SELECTOR)
          ) {
            continue;
          }
          if (!seen.has(m) && isOverlayPaneVisible(m)) {
            seen.add(m);
            panels.push(m);
          }
        }
      }
    }

    if (panels.length === 0) {
      const directMenus = Array.from(document.querySelectorAll(PANEL_QUERY_SELECTOR));
      for (const m of directMenus) {
        if (seen.has(m) || !isOverlayPaneVisible(m)) continue;
        if (
          m.tagName &&
          m.tagName.toLowerCase() === "gem-popover" &&
          m.open === false
        ) {
          continue;
        }
        if (
          ptOverlay &&
          (ptOverlay === m ||
            (typeof ptOverlay.contains === "function" && ptOverlay.contains(m)))
        ) {
          continue;
        }
        if (
          typeof m.closest === "function" &&
          m.closest(SIDENAV_EXCLUSION_SELECTOR)
        ) {
          continue;
        }
        if (
          typeof m.querySelector === "function" &&
          m.querySelector("project-sidenav-list")
        ) {
          continue;
        }
        seen.add(m);
        panels.push(m);
      }
    }

    return panels;
  }

  function parseOpenModelPanels() {
    const ptOverlay = findPeriodicTableOverlay();
    const menuPanels = getOpenMenuPanelElements(ptOverlay);

    const rawItems = [];
    const seenEls = new Set();
    for (const menuEl of menuPanels) {
      if (typeof menuEl.querySelectorAll !== "function") continue;
      const candidates = Array.from(menuEl.querySelectorAll(PANEL_ITEM_QUERY_SELECTOR));
      for (const el of candidates) {
        if (seenEls.has(el)) continue;
        seenEls.add(el);
        rawItems.push(el);
      }
    }

    const rawItemSet = new Set(rawItems);
    const items = rawItems.filter((el) => {
      if (!isElementVisible(el)) return false;
      if (
        ptOverlay &&
        (ptOverlay === el ||
          (typeof ptOverlay.contains === "function" && ptOverlay.contains(el)))
      ) {
        return false;
      }
      // Drop nested <button> when an ancestor menuitem / gem-menu-item is already collected
      if (
        el.tagName &&
        el.tagName.toLowerCase() === "button" &&
        !(typeof el.matches === "function" && el.matches(PANEL_PRIMARY_ITEM_SELECTOR)) &&
        typeof el.closest === "function"
      ) {
        const ancItem = el.closest(PANEL_PRIMARY_ITEM_SELECTOR);
        if (ancItem && ancItem !== el && rawItemSet.has(ancItem)) {
          return false;
        }
      }
      return true;
    });

    const models = [];
    const thinkingLevels = [];
    let thinkingTrigger = null;
    const seenModels = new Set();
    const seenThinking = new Set();

    for (const item of items) {
      const lines = extractCleanLines(item);
      if (lines.length === 0) continue;
      const title = lines[0];
      const testId = (typeof item.getAttribute === "function" && item.getAttribute("data-test-id")) || "";

      if (
        testId === "thinking-level-header" ||
        /^(thinking\s*level|思考级别|思考程度|思考深度)/i.test(title)
      ) {
        thinkingTrigger = item;
        continue;
      }

      if (
        testId === "thinking-level-option" ||
        /^(low|medium|high|minimal|低|中|高)$/i.test(title)
      ) {
        const key = title.toLowerCase();
        if (!seenThinking.has(key)) {
          seenThinking.add(key);
          const { selected } = inspectMenuItemFlags(item, lines);
          thinkingLevels.push({
            id: title,
            title,
            subtitle: "",
            selected,
            _el: item,
          });
        }
        continue;
      }

      if (NON_MODEL_LABEL_RE.test(title) && lines.length === 1) {
        continue;
      }

      const pureName = extractPureModelName(lines, item);
      if (!pureName) continue;
      const key = pureName.toLowerCase();
      if (seenModels.has(key)) continue;
      seenModels.add(key);

      const { locked, selected } = inspectMenuItemFlags(item, lines);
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

  async function expandThinkingSubmenuIfPresent(parsed) {
    if (!parsed || !parsed.thinkingTrigger || parsed.thinkingLevels.length > 0) {
      return parsed;
    }
    const trig = parsed.thinkingTrigger;
    const hoverInit = { bubbles: true, cancelable: true, composed: true, view: window };
    try {
      if (typeof PointerEvent === "function" && typeof trig.dispatchEvent === "function") {
        trig.dispatchEvent(new PointerEvent("pointerenter", hoverInit));
        trig.dispatchEvent(new PointerEvent("pointerover", hoverInit));
      }
    } catch {
      // ignore
    }
    try {
      if (typeof MouseEvent === "function" && typeof trig.dispatchEvent === "function") {
        trig.dispatchEvent(new MouseEvent("mouseenter", hoverInit));
        trig.dispatchEvent(new MouseEvent("mouseover", hoverInit));
      }
    } catch {
      // ignore
    }

    let subParsed = await waitForCondition(() => {
      const cur = parseOpenModelPanels();
      return cur.thinkingLevels.length > 0 ? cur : null;
    }, 300, 40);

    if (!subParsed) {
      dispatchMenuClick(trig);
      subParsed = await waitForCondition(() => {
        const cur = parseOpenModelPanels();
        return cur.thinkingLevels.length > 0 ? cur : null;
      }, 360, 45);
    }

    if (subParsed && subParsed.thinkingLevels.length > 0) {
      parsed.thinkingLevels = subParsed.thinkingLevels;
      if (subParsed.models.length > 0 && parsed.models.length === 0) {
        parsed.models = subParsed.models;
      }
    }
    return parsed;
  }

  function matchAngularModelEntry(models, modelTarget) {
    const norm = String(modelTarget || "").trim().toLowerCase();
    if (!norm || norm === "gemini") return null;
    return (
      models.find((m) => {
        const idL = m.id.toLowerCase();
        const titleL = m.title.toLowerCase();
        const badgeL = m.badge.toLowerCase();
        const rawIdL = (m._rawModeId || "").toLowerCase();
        return (
          rawIdL === norm ||
          idL === norm ||
          titleL === norm ||
          badgeL === norm ||
          idL.endsWith(" " + norm) ||
          badgeL.endsWith(" " + norm) ||
          norm.endsWith(" " + idL)
        );
      }) || null
    );
  }

  function invokeClosureModeSwitchHelper(bms, rawModeId) {
    if (!bms || !rawModeId) return false;
    const ns = window.default_BardChatUi;
    if (!ns || typeof ns !== "object") return false;
    for (const k of Object.keys(ns)) {
      let fn;
      try {
        fn = ns[k];
      } catch {
        continue;
      }
      if (typeof fn !== "function" || fn.length !== 2) continue;
      let src = "";
      try {
        src = Function.prototype.toString.call(fn);
      } catch {
        continue;
      }
      if (src.includes(".includes(") && src.includes(".Pna(") && src.includes("Mode ")) {
        try {
          fn(bms, rawModeId);
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  function discoverModelsInternal() {
    if (isNotebookHost) return Promise.resolve();
    return runWithOverlayLock(async () => {
      // Priority 1: Zero-click Direct Angular <bard-mode-switcher> Engine
      const entry = findBardModeSwitcherEntry();
      if (entry && entry.comp) {
        const angState = readAngularModeState(entry.comp);
        if (angState && angState.models.length > 0) {
          hasEmittedModelsOnce = true;
          const payload = stripInternalModelFields(angState);
          emitEvent("gemini-models-state", {
            models: payload.models,
            activeBadge: payload.activeBadge || resolveActiveBadgeFromModels(payload.models),
            thinkingLevels: payload.thinkingLevels,
            activeThinkingLevel: payload.activeThinkingLevel,
          });
          reportStatusInternal(false);
          return;
        }
      }

      // Priority 2: Secondary DOM Menu Fallback (<gem-popover> / <gem-menu> / [role="menu"])
      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        const parsed = await expandThinkingSubmenuIfPresent(parseOpenModelPanels());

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
            activeThinkingLevel: cleanThinking.length === 0 ? "" : activeT ? activeT.id : "",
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
      if (!norm || norm === "gemini") return;

      // Priority 1: Zero-click Direct Angular <bard-mode-switcher> Engine
      const entry = findBardModeSwitcherEntry();
      if (entry && entry.comp) {
        const { comp } = entry;
        const preState = readAngularModeState(comp);
        if (preState && preState.models.length > 0) {
          const match = matchAngularModelEntry(preState.models, modelTarget);
          if (match) {
            if (match.locked) {
              const payload = stripInternalModelFields(preState);
              emitEvent("gemini-models-state", payload);
              return;
            }
            if (!match.selected) {
              const rawObj = match._rawItem || {};
              const modeArg =
                typeof rawObj.modeId === "string"
                  ? rawObj
                  : Object.assign({}, rawObj, {
                      mode: rawObj.mode || 1,
                      modeId: match._rawModeId,
                      disabled: false,
                      jBa: false,
                    });

              let invoked = false;
              if (preState.selectModeMeta && typeof preState.selectModeMeta.fn === "function") {
                try {
                  runInAngularZone(entry, () => {
                    preState.selectModeMeta.fn.call(comp, modeArg);
                  });
                  invoked = true;
                } catch (err) {
                  console.warn("[GeminiBridge] Angular selectMode fn error:", err);
                }
              }

              await sleep(16);
              let checkState = readAngularModeState(comp);
              const didSwitchViaProto = Boolean(
                invoked &&
                  checkState &&
                  ((match._rawModeId && checkState.activeModeId === match._rawModeId) ||
                    isModelAlreadyActive(checkState.activeBadge, match.badge))
              );

              if (!didSwitchViaProto && match._rawModeId) {
                const helperOk = runInAngularZone(entry, () =>
                  invokeClosureModeSwitchHelper(comp.bardModeService, match._rawModeId)
                );
                if (helperOk) {
                  await sleep(16);
                }
              }

              triggerAngularChangeDetection(comp);
            }

            const finalState = readAngularModeState(comp) || preState;
            hasEmittedModelsOnce = true;
            const payload = stripInternalModelFields(finalState);
            emitEvent("gemini-models-state", {
              models: payload.models,
              activeBadge: payload.activeBadge || resolveActiveBadgeFromModels(payload.models),
              thinkingLevels: payload.thinkingLevels,
              activeThinkingLevel: payload.activeThinkingLevel,
            });
            reportStatusInternal(true);
            return;
          }
        }
      }

      // Priority 2: Secondary DOM Menu Fallback
      const cur = detectCurrentModelBadge();
      if (cur && isModelAlreadyActive(cur, modelTarget)) {
        reportStatusInternal(true);
        return;
      }

      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        const parsed = parseOpenModelPanels();
        const { models, thinkingLevels } = parsed;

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
            norm.endsWith(" " + idL)
          );
        });

        const didClick = Boolean(match && !match.locked && match._el);
        if (didClick) {
          dispatchMenuClick(match._el);
          await waitForCondition(() => !hasOpenMenuOverlay(), 450, 40);
          if (hasVisibleOverlayPane() || hasOpenMenuOverlay()) {
            await closeOpenOverlays();
          }
          await sleep(60);
        } else {
          await closeOpenOverlays();
        }

        const actualBadge = detectCurrentModelBadge();
        const switchedToMatch = Boolean(
          didClick &&
            match &&
            (actualBadge ? isModelAlreadyActive(actualBadge, match.badge || match.id) : true)
        );

        const verifiedBadge = switchedToMatch
          ? match.badge
          : resolveActiveBadgeFromModels(models, actualBadge || cur);

        const cleanModels = models.map(({ _el, ...rest }) => ({
          ...rest,
          selected:
            !rest.locked &&
            (switchedToMatch
              ? rest.id === match.id
              : verifiedBadge
              ? isModelAlreadyActive(verifiedBadge, rest.badge || rest.id)
              : Boolean(rest.selected)),
        }));
        const nextThinking = switchedToMatch ? [] : thinkingLevels.map(({ _el, ...r }) => r);

        if (cleanModels.length > 0) {
          hasEmittedModelsOnce = true;
          const activeT = nextThinking.find((t) => t.selected);
          emitEvent("gemini-models-state", {
            models: cleanModels,
            activeBadge: verifiedBadge || resolveActiveBadgeFromModels(cleanModels, actualBadge || cur),
            thinkingLevels: nextThinking,
            activeThinkingLevel:
              nextThinking.length === 0 ? "" : activeT ? activeT.id : "",
          });
        }
        setTimeout(() => reportStatusInternal(true), 120);
      } catch (e) {
        console.warn("[GeminiBridge] switchModel error:", e);
        await closeOpenOverlays();
      }
    });
  }

  function setThinkingLevelInternal(levelTarget) {
    if (!levelTarget || isNotebookHost) return Promise.resolve();
    return runWithOverlayLock(async () => {
      const norm = String(levelTarget).trim().toLowerCase();
      if (!norm) return;

      // Priority 1: Zero-click Direct Angular <bard-mode-switcher> Engine
      const entry = findBardModeSwitcherEntry();
      if (entry && entry.comp) {
        const { comp } = entry;
        const preState = readAngularModeState(comp);
        const selectThinkingFn = findAngularSelectThinkingMethod(comp);
        if (preState && preState.thinkingLevels.length > 0 && selectThinkingFn) {
          const match = preState.thinkingLevels.find(
            (t) => t.title.toLowerCase() === norm || t.id.toLowerCase() === norm
          );
          if (match && match._rawThinking) {
            try {
              runInAngularZone(entry, () => {
                selectThinkingFn.call(
                  comp,
                  match._rawThinking.thinkingLevel,
                  match._rawThinking.routingVariantId
                );
              });
              triggerAngularChangeDetection(comp);
              await sleep(16);
            } catch (err) {
              console.warn("[GeminiBridge] Angular selectThinking fn error:", err);
            }
            const postState = readAngularModeState(comp) || preState;
            const payload = stripInternalModelFields(postState);
            emitEvent("gemini-models-state", {
              models: payload.models,
              activeBadge: payload.activeBadge || resolveActiveBadgeFromModels(payload.models),
              thinkingLevels: payload.thinkingLevels,
              activeThinkingLevel: payload.activeThinkingLevel || match.id,
            });
            reportStatusInternal(false);
            return;
          }
        }
      }

      // Priority 2: Secondary DOM Menu Fallback
      const trigger = findModelMenuTrigger();
      if (!trigger) return;

      try {
        await openCleanModelMenu(trigger);

        const parsed = await expandThinkingSubmenuIfPresent(parseOpenModelPanels());

        const match = parsed.thinkingLevels.find(
          (t) => t.title.toLowerCase() === norm || t.id.toLowerCase() === norm
        );
        const didClick = Boolean(match && match._el);
        if (didClick) {
          dispatchMenuClick(match._el);
          await waitForCondition(() => !hasOpenMenuOverlay(), 450, 40);
          if (hasVisibleOverlayPane() || hasOpenMenuOverlay()) {
            await closeOpenOverlays();
          }
        } else {
          await closeOpenOverlays();
        }

        const cleanModels = parsed.models.map(({ _el, ...r }) => r);
        const cleanThinking = parsed.thinkingLevels.map(({ _el, ...r }) => ({
          ...r,
          selected: didClick ? r.id === match.id : r.selected,
        }));
        if (cleanModels.length > 0) {
          hasEmittedModelsOnce = true;
        }
        if (cleanModels.length > 0 || cleanThinking.length > 0) {
          const activeExisting = cleanThinking.find((t) => t.selected);
          emitEvent("gemini-models-state", {
            models: cleanModels,
            activeBadge: resolveActiveBadgeFromModels(cleanModels),
            thinkingLevels: cleanThinking,
            activeThinkingLevel: didClick
              ? match.id
              : activeExisting
              ? activeExisting.id
              : "",
          });
        }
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

    const cleanPathname = stripGoogleAccountPrefix(location.pathname);

    // Also include standalone Gem cards if currently browsing /gems/view
    if (cleanPathname.startsWith("/gems")) {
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
    if (cleanPathname.startsWith("/gem/")) {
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

      // 1. Full Notebooks Extraction (NgRx `bard-projects` In-Memory Store + Popover + Sidenav DOM)
      const inMemoryNotebooks = [];
      try {
        let ngrxStore = null;
        let projectsSvc = null;
        const switcherEntry = findBardModeSwitcherEntry();
        if (switcherEntry && switcherEntry.comp) {
          for (const k of Object.getOwnPropertyNames(switcherEntry.comp)) {
            const svc = switcherEntry.comp[k];
            if (
              svc &&
              typeof svc === "object" &&
              svc.store &&
              typeof svc.store.select === "function" &&
              typeof svc.store.subscribe === "function"
            ) {
              ngrxStore = svc.store;
              if ("qT" in svc || typeof svc.G2b === "function") {
                projectsSvc = svc;
                break;
              }
            }
          }
        }
        if (!ngrxStore) {
          const lvMap = findAngularLViewMap();
          if (lvMap) {
            for (const lv of lvMap.values()) {
              if (!Array.isArray(lv)) continue;
              for (const cand of [lv[8], Array.isArray(lv[15]) ? lv[15][8] : null]) {
                if (!cand || typeof cand !== "object") continue;
                if (
                  cand.store &&
                  typeof cand.store.select === "function" &&
                  typeof cand.store.subscribe === "function"
                ) {
                  ngrxStore = cand.store;
                  break;
                }
                for (const k of Object.getOwnPropertyNames(cand)) {
                  const sub = cand[k];
                  if (
                    sub &&
                    typeof sub === "object" &&
                    sub.store &&
                    typeof sub.store.select === "function" &&
                    typeof sub.store.subscribe === "function"
                  ) {
                    ngrxStore = sub.store;
                    if ("qT" in sub || typeof sub.G2b === "function") {
                      projectsSvc = sub;
                    }
                    break;
                  }
                }
                if (ngrxStore) break;
              }
              if (ngrxStore) break;
            }
          }
        }

        if (ngrxStore) {
          let snap = readObservableSync(ngrxStore);
          let bp = snap.emitted && snap.value ? snap.value["bard-projects"] : null;
          // Trigger idempotent loadProjects() if `bard-projects` hasn't hydrated yet
          if (projectsSvc && typeof projectsSvc.G2b === "function") {
            const hasList =
              bp &&
              Object.values(bp).some(
                (v) => Array.isArray(v) && v.length > 0 && v[0] && typeof v[0].id === "string"
              );
            if (!hasList) {
              try {
                runInAngularZone(switcherEntry, () => projectsSvc.G2b());
              } catch {
                // ignore
              }
              await waitForCondition(() => {
                const cur = readObservableSync(ngrxStore);
                const curBp = cur.emitted && cur.value ? cur.value["bard-projects"] : null;
                return Boolean(
                  curBp &&
                    Object.values(curBp).some(
                      (v) =>
                        Array.isArray(v) &&
                        v.length > 0 &&
                        v[0] &&
                        typeof v[0].id === "string" &&
                        typeof v[0].title === "string"
                    )
                );
              }, 900, 60);
              snap = readObservableSync(ngrxStore);
              bp = snap.emitted && snap.value ? snap.value["bard-projects"] : null;
            }
          }

          if (bp && typeof bp === "object") {
            let bestProjectArray = [];
            for (const val of Object.values(bp)) {
              if (
                Array.isArray(val) &&
                val.length > bestProjectArray.length &&
                val.every(
                  (x) =>
                    x &&
                    typeof x === "object" &&
                    typeof x.id === "string" &&
                    typeof x.title === "string" &&
                    !isGeminiModeCategory(x.modeCategory)
                )
              ) {
                bestProjectArray = val;
              }
            }
            if (bestProjectArray.length > 0) {
              const sorted = [...bestProjectArray].sort(
                (a, b) => Number(Boolean(b.isPinned || b.OGb)) - Number(Boolean(a.isPinned || a.OGb))
              );
              for (const p of sorted) {
                const rawId = String(p.id || "").trim();
                const cleanTitle = String(p.title || "").trim();
                if (!rawId || !cleanTitle) continue;
                const slug = rawId.replace(/^notebooks\//i, "");
                const href = `https://gemini.google.com${getActiveAccountPrefix()}/notebook/${slug}`;
                inMemoryNotebooks.push({
                  slug,
                  title: cleanTitle,
                  href,
                  pinned: Boolean(p.isPinned || p.OGb),
                });
              }
            }
          }
        }
      } catch (nbErr) {
        console.warn("[GeminiBridge] NgRx bard-projects read warning:", nbErr);
      }

      const nbLinks = Array.from(
        document.querySelectorAll(
          'project-sidenav-list a[href*="/notebook/"], [data-test-id="project-item-button-gem"] a[href*="/notebook/"], a[href^="/notebook/"]'
        )
      );

      // Index visible DOM anchors by normalized URL so in-memory items still reuse DOM click keys when available
      const domAnchorByNormUrl = new Map();
      nbLinks.forEach((aEl, idx) => {
        const href = aEl.href || aEl.getAttribute("href") || "";
        if (!href || href.includes("/notebooks/create")) return;
        const domKey = `gem_nb_${idx}`;
        aEl.setAttribute("data-companion-key", domKey);
        const normUrl = normalizeComparableUrl(href);
        if (normUrl && !domAnchorByNormUrl.has(normUrl)) {
          domAnchorByNormUrl.set(normUrl, { aEl, domKey, href });
        }
      });

      // Emit full in-memory NgRx Notebooks first (covers ALL notebooks beyond the sidebar's 3-5 item cap!)
      inMemoryNotebooks.forEach((memNb, idx) => {
        const normHref = normalizeComparableUrl(memNb.href);
        if (!normHref || seenNbKeys.has(normHref)) return;
        seenNbKeys.add(normHref);
        const domMatch = domAnchorByNormUrl.get(normHref);
        const itemId = domMatch ? domMatch.domKey : `ngrx_nb_${memNb.slug || idx}`;
        const active = normalizeComparableUrl(location.href) === normHref;
        notebooks.push({
          id: itemId,
          domKey: domMatch ? domMatch.domKey : undefined,
          title: memNb.title,
          subtitle: memNb.pinned ? "置顶 Notebook" : "Notebook",
          href: domMatch ? domMatch.href : memNb.href,
          kind: "notebook",
          active,
        });
      });

      // Append any remaining DOM-scraped sidebar or popover Notebook items
      nbLinks.forEach((aEl, idx) => {
        const href = aEl.href || aEl.getAttribute("href") || "";
        if (href.includes("/notebooks/create")) return;

        const titleSpan = aEl.querySelector(".title-text");
        const title =
          (titleSpan && titleSpan.textContent ? titleSpan.textContent.trim() : "") ||
          (aEl.getAttribute("aria-label") || "").trim() ||
          extractLeafParts(aEl)[0] ||
          "";

        if (!title || /^(new notebook|all notebooks|manage|新建笔记本|全部笔记本|管理)$/i.test(title)) {
          return;
        }

        const domKey = aEl.getAttribute("data-companion-key") || `gem_nb_${idx}`;
        aEl.setAttribute("data-companion-key", domKey);
        const normHref = href ? normalizeComparableUrl(href) : "";
        const dedup = normHref || title;
        if (seenNbKeys.has(dedup)) return;
        seenNbKeys.add(dedup);

        const active =
          (normHref && normalizeComparableUrl(location.href) === normHref) ||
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
    // Escape unescaped '|' across the entire table cell (GFM parses cell pipes before inline backticks)
    return String(raw || "").replace(/(\\)?\|/g, (m, slash) => (slash ? m : "\\|"));
  }

  function wrapInlineMarker(raw, marker) {
    if (!raw) return "";
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    const leadMatch = raw.match(/^[ \t]+/);
    const trailMatch = raw.match(/[ \t]+$/);
    const lead = leadMatch ? leadMatch[0] : "";
    const trail = trailMatch ? trailMatch[0] : "";
    return `${lead}${marker}${trimmed}${marker}${trail}`;
  }

  function serializeInlineOrBlock(node, inTable = false, allowAriaHidden = false) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      // Escape non-math currency '$' when followed by a digit so remark-math never misparses prices
      return (node.nodeValue || "").replace(/(\\)?\$(?=\d)/g, (m, slash) => (slash ? m : "\\$"));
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

    const isAlwaysHiddenChrome =
      tag === "button" ||
      tag === "mat-icon" ||
      tag === "gem-icon" ||
      tag === "svg" ||
      tag === "style" ||
      tag === "script" ||
      tag === "model-thoughts" ||
      tag === "sources-carousel" ||
      tag === "grounding-sources" ||
      el.classList.contains("mat-icon") ||
      el.classList.contains("google-symbols") ||
      el.classList.contains("lumi-symbols") ||
      el.classList.contains("cdk-visually-hidden") ||
      el.classList.contains("code-block-decoration") ||
      el.classList.contains("buttons") ||
      el.classList.contains("sources-container");

    if (isAlwaysHiddenChrome || (!allowAriaHidden && el.getAttribute("aria-hidden") === "true")) {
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
          /\r?\n/.test(rawTex) ||
          Boolean(el.parentElement && el.parentElement.classList.contains("math-block"));
        if (isBlock && !inTable) {
          return `\n\n$$\n${rawTex}\n$$\n\n`;
        }
        return `$${rawTex.replace(/\s*\r?\n\s*/g, " ")}$`;
      }
      return "";
    }

    if (el.classList.contains("katex-display") || el.classList.contains("math-block")) {
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const rawTex = ann ? ann.textContent.trim() : (el.getAttribute("data-math") || "").trim();
      if (rawTex) {
        return inTable
          ? `$${rawTex.replace(/\s*\r?\n\s*/g, " ")}$`
          : `\n\n$$\n${rawTex}\n$$\n\n`;
      }
      const katexHtml = el.querySelector(".katex-html");
      return katexHtml ? katexHtml.textContent || "" : "";
    }

    if (el.classList.contains("katex") || el.classList.contains("math-inline")) {
      const ann = el.querySelector('annotation[encoding="application/x-tex"]');
      const rawTex = ann ? ann.textContent.trim() : (el.getAttribute("data-math") || "").trim();
      if (rawTex) {
        if (!inTable && /\r?\n/.test(rawTex)) {
          return `\n\n$$\n${rawTex}\n$$\n\n`;
        }
        return `$${rawTex.replace(/\s*\r?\n\s*/g, " ")}$`;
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
      const codeEl = el.querySelector("pre code, code, pre") || el;
      if (!lang && codeEl.className && typeof codeEl.className === "string") {
        const m = codeEl.className.match(/language-([a-zA-Z0-9+#_-]+)/);
        if (m) lang = m[1];
      }
      const codeText = (codeEl.textContent || "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
      const backtickRuns = codeText.match(/`+/g);
      const maxRun = backtickRuns ? Math.max(...backtickRuns.map((s) => s.length)) : 0;

      if (inTable) {
        const inlineLines = codeText
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean)
          .join(" ");
        if (!inlineLines) return "";
        const inlineDelim = "`".repeat(Math.max(1, maxRun + 1));
        const pad = inlineLines.startsWith("`") || inlineLines.endsWith("`") ? " " : "";
        return ` ${inlineDelim}${pad}${inlineLines}${pad}${inlineDelim} `;
      }

      const fence = "`".repeat(Math.max(3, maxRun + 1));
      return `\n\n${fence}${lang}\n${codeText}\n${fence}\n\n`;
    }

    if (tag === "code") {
      const txt = (el.textContent || "").replace(/\r?\n/g, " ").trim();
      if (!txt) return "";
      const runs = txt.match(/`+/g);
      const maxRun = runs ? Math.max(...runs.map((s) => s.length)) : 0;
      if (maxRun > 0) {
        const delim = "`".repeat(maxRun + 1);
        const pad = txt.startsWith("`") || txt.endsWith("`") ? " " : "";
        return `${delim}${pad}${txt}${pad}${delim}`;
      }
      return `\`${txt}\``;
    }

    if (tag === "table") {
      const rows = Array.from(el.querySelectorAll("tr"));
      if (rows.length === 0) return "";
      const matrix = rows.map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((cell) =>
          escapeTableCellMarkdown(
            serializeChildren(cell, true, allowAriaHidden)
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
      const content = serializeChildren(el, inTable, allowAriaHidden).trim();
      return content ? `\n\n${"#".repeat(level)} ${content}\n\n` : "";
    }

    if (tag === "br") return inTable ? " " : "\n";
    if (tag === "hr") return "\n\n---\n\n";
    if (tag === "p") {
      const content = serializeChildren(el, inTable, allowAriaHidden).trim();
      return content ? (inTable ? `${content} ` : `\n\n${content}\n\n`) : "";
    }

    if (tag === "strong" || tag === "b") {
      return wrapInlineMarker(serializeChildren(el, inTable, allowAriaHidden), "**");
    }
    if (tag === "em" || tag === "i") {
      return wrapInlineMarker(serializeChildren(el, inTable, allowAriaHidden), "*");
    }
    if (tag === "del" || tag === "s") {
      return wrapInlineMarker(serializeChildren(el, inTable, allowAriaHidden), "~~");
    }
    if (tag === "a") {
      const rawLabel = serializeChildren(el, inTable, allowAriaHidden);
      const c = rawLabel.trim();
      const rawHref = (el.getAttribute("href") || "").trim();
      if (rawHref) {
        let fullHref = rawHref;
        if (rawHref.startsWith("/")) {
          fullHref = `${location.origin}${rawHref}`;
        }
        if (/^https?:\/\/|^mailto:/i.test(fullHref)) {
          const safeHref = fullHref
            .replace(/\(/g, "%28")
            .replace(/\)/g, "%29")
            .replace(/ /g, "%20");
          const lead = (rawLabel.match(/^[ \t]+/) || [""])[0];
          const trail = (rawLabel.match(/[ \t]+$/) || [""])[0];
          return `${lead}[${c || fullHref}](${safeHref})${trail}`;
        }
      }
      return rawLabel;
    }

    if (tag === "ul" || tag === "ol") {
      const isOrdered = tag === "ol";
      const startAttr = isOrdered ? parseInt(el.getAttribute("start") || "1", 10) || 1 : 1;
      const items = Array.from(el.children).filter((ch) => ch.tagName.toLowerCase() === "li");
      const lines = items.map((li, idx) => {
        const prefix = isOrdered ? `${startAttr + idx}. ` : "- ";
        const indent = " ".repeat(prefix.length);
        const body = serializeChildren(li, inTable, allowAriaHidden)
          .trim()
          .replace(/\n{3,}/g, "\n\n")
          .split("\n")
          .map((line, lIdx) => (lIdx === 0 ? line : line ? `${indent}${line}` : ""))
          .join("\n");
        return `${prefix}${body}`;
      });
      const isNestedInLi = Boolean(
        el.parentElement &&
          el.parentElement.tagName &&
          el.parentElement.tagName.toLowerCase() === "li"
      );
      return isNestedInLi ? `\n${lines.join("\n")}` : `\n\n${lines.join("\n")}\n\n`;
    }

    if (tag === "blockquote") {
      const c = serializeChildren(el, inTable, allowAriaHidden).trim();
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

    return serializeChildren(el, inTable, allowAriaHidden);
  }

  function serializeChildren(parent, inTable = false, allowAriaHidden = false) {
    let out = "";
    for (const child of parent.childNodes) {
      out += serializeInlineOrBlock(child, inTable, allowAriaHidden);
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
        if (!imgEl.complete && imgEl.loading !== "lazy") {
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
    const results = await Promise.all(
      mediaNodes.map(async (el) => {
        const tag = el.tagName.toLowerCase();
        if (tag === "canvas") {
          const w = el.width || el.clientWidth || 0;
          const h = el.height || el.clientHeight || 0;
          if (w >= 64 && h >= 64) {
            try {
              return rasterizeDrawableToWebp(el, w, h);
            } catch {
              return null;
            }
          }
          return null;
        }
        return convertImgElementToDataUrl(el);
      })
    );
    for (const converted of results) {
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
      const idxCarrier =
        aEl.hasAttribute("data-citation-index")
          ? aEl
          : typeof aEl.closest === "function"
          ? aEl.closest("[data-citation-index]")
          : null;
      const explicitIdx = idxCarrier
        ? parseInt(idxCarrier.getAttribute("data-citation-index") || "", 10)
        : NaN;
      citations.push({
        index: Number.isFinite(explicitIdx) && explicitIdx > 0 ? explicitIdx : citations.length + 1,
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
    if (!panel || (panel.clientWidth === 0 && !isElementVisible(panel))) {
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

    // 1a. Read full non-virtualized Monaco model text first (prevents >40-line viewport truncation!)
    const monacoEl = panel.querySelector(".monaco-editor");
    if (
      window.monaco &&
      window.monaco.editor &&
      (monacoEl || panel.tagName.toLowerCase().includes("code"))
    ) {
      try {
        let model = null;
        if (typeof window.monaco.editor.getEditors === "function") {
          const editors = window.monaco.editor.getEditors() || [];
          const matchedEd = editors.find((ed) => {
            const dom = ed && typeof ed.getDomNode === "function" ? ed.getDomNode() : null;
            return (
              dom &&
              (panel === dom ||
                (typeof panel.contains === "function" && panel.contains(dom)))
            );
          });
          if (matchedEd && typeof matchedEd.getModel === "function") {
            model = matchedEd.getModel();
          }
        }
        if (!model && typeof window.monaco.editor.getModels === "function") {
          const models = window.monaco.editor.getModels() || [];
          for (let i = models.length - 1; i >= 0; i--) {
            const candidate = models[i];
            if (candidate && typeof candidate.getValue === "function") {
              const v = candidate.getValue();
              if (typeof v === "string" && v.trim()) {
                model = candidate;
                break;
              }
            }
          }
        }
        if (model && typeof model.getValue === "function") {
          const fullCode = String(model.getValue() || "")
            .replace(/\r\n/g, "\n")
            .trimEnd();
          if (fullCode.trim()) {
            const modelLang =
              typeof model.getLanguageId === "function" ? model.getLanguageId() : "";
            return {
              title,
              content: fullCode,
              language:
                (modelLang && modelLang !== "plaintext" ? modelLang : "") ||
                inferCanvasLanguageFromTitle(title, "") ||
                "code",
            };
          }
        }
      } catch {
        // fall through to DOM line scraping
      }
    }

    // 1b. Fallback: Monaco Editor DOM lines (sorted visually top -> bottom)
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

    // 2a. Read full non-virtualized CodeMirror 6 state doc via cmView first
    const cmContentEl = panel.querySelector(".cm-editor .cm-content, .cm-content");
    const cmEditorEl = panel.querySelector(".cm-editor");
    if (cmContentEl || cmEditorEl) {
      try {
        const cmViewRef =
          (cmContentEl && cmContentEl.cmView && (cmContentEl.cmView.view || cmContentEl.cmView)) ||
          (cmEditorEl && cmEditorEl.cmView && (cmEditorEl.cmView.view || cmEditorEl.cmView)) ||
          (cmEditorEl && cmEditorEl.view);
        const docObj = cmViewRef && cmViewRef.state ? cmViewRef.state.doc : null;
        if (docObj && typeof docObj.toString === "function") {
          const fullCmCode = String(docObj.toString() || "")
            .replace(/\r\n/g, "\n")
            .trimEnd();
          if (fullCmCode.trim()) {
            const langAttr = cmContentEl ? cmContentEl.getAttribute("data-language") || "" : "";
            return {
              title,
              content: fullCmCode,
              language: langAttr || inferCanvasLanguageFromTitle(title, "") || "code",
            };
          }
        }
      } catch {
        // fall through to .cm-line DOM scraping
      }
    }

    // 2b. Fallback: CodeMirror 6 DOM lines
    const cmLines = Array.from(panel.querySelectorAll(".cm-editor .cm-content .cm-line"));
    if (cmLines.length > 0) {
      const code = cmLines
        .map((lineEl) => (lineEl.textContent || "").replace(/\u00a0/g, " "))
        .join("\n")
        .trimEnd();
      if (code.trim()) {
        const langAttr = cmContentEl ? cmContentEl.getAttribute("data-language") || "" : "";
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
      // Allow aria-hidden="true" descendants inside <model-thoughts> so collapsed thoughts extract cleanly
      thinking = leafThoughtEls
        .map((el) =>
          serializeChildren(el, false, true)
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

  const EXT_TO_MIME = {
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    xml: "application/xml",
    html: "text/html",
    htm: "text/html",
    css: "text/css",
    js: "text/javascript",
    ts: "text/plain",
    tsx: "text/plain",
    jsx: "text/plain",
    py: "text/x-python",
    rs: "text/plain",
    go: "text/plain",
    java: "text/plain",
    c: "text/plain",
    cpp: "text/plain",
    zip: "application/zip",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    mp4: "video/mp4",
  };

  function extractPreservedUserText(rootEl) {
    if (!rootEl) return "";
    const BLOCK_TAGS = new Set([
      "p",
      "div",
      "pre",
      "li",
      "tr",
      "blockquote",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "section",
      "article",
    ]);

    const walk = (n) => {
      if (!n) return "";
      if (n.nodeType === Node.TEXT_NODE) {
        const val = (n.nodeValue || "").replace(/\u00a0/g, " ");
        const trimmedLower = val.trim().toLowerCase();
        if (trimmedLower && ICON_LIGATURES.has(trimmedLower)) return "";
        return val;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return "";
      const tag = n.tagName.toLowerCase();
      if (tag === "br") return "\n";
      if (
        tag === "button" ||
        tag === "mat-icon" ||
        tag === "gem-icon" ||
        tag === "svg" ||
        tag === "style" ||
        tag === "script" ||
        tag === "user-query-file-preview" ||
        tag === "uploader-file-preview" ||
        (n.classList &&
          (n.classList.contains("file-preview") ||
            n.classList.contains("mat-icon") ||
            n.classList.contains("google-symbols") ||
            n.classList.contains("lumi-symbols") ||
            n.classList.contains("cdk-visually-hidden")))
      ) {
        return "";
      }
      let inner = "";
      if (n.childNodes && n.childNodes.length > 0) {
        for (const ch of n.childNodes) {
          inner += walk(ch);
        }
      } else {
        inner = (n.innerText || n.textContent || "").replace(/\u00a0/g, " ");
      }
      if (BLOCK_TAGS.has(tag)) {
        return `${inner}\n`;
      }
      return inner;
    };

    const raw = walk(rootEl)
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/^\n+|\n+$/g, "");
    if (!raw.includes("\n")) {
      return raw.trim();
    }
    return raw;
  }

  function scrapeUserQueryFiles(userNode, turnIdx) {
    if (!userNode || typeof userNode.querySelectorAll !== "function") return [];
    const rawChips = Array.from(
      userNode.querySelectorAll(
        'user-query-file-preview, uploader-file-preview, .file-preview, [data-test-id*="file-preview" i]'
      )
    );
    const chips = rawChips.filter(
      (el) =>
        !rawChips.some(
          (other) => other !== el && typeof other.contains === "function" && other.contains(el)
        )
    );
    const files = [];
    const seenNames = new Set();

    chips.forEach((chip, fIdx) => {
      const nameEl =
        typeof chip.querySelector === "function"
          ? chip.querySelector(
              '.file-name, .title, .filename, [data-test-id*="file-name" i], [data-test-id*="filename" i]'
            )
          : null;
      const parts = extractLeafParts(chip);
      const rawName =
        (nameEl && nameEl.textContent ? nameEl.textContent.trim() : "") ||
        (typeof chip.getAttribute === "function" &&
          (chip.getAttribute("aria-label") || chip.getAttribute("title") || "").trim()) ||
        parts[0] ||
        "";
      const cleanName = rawName.replace(/^(remove|删除|打开|open)\s+/i, "").trim();
      if (!cleanName) {
        // Skip pure image thumbnails that have no filename metadata
        if (typeof chip.querySelector === "function" && chip.querySelector("img[src]")) {
          return;
        }
        return;
      }
      if (seenNames.has(cleanName)) return;
      seenNames.add(cleanName);

      const extMatch = cleanName.match(/\.([a-zA-Z0-9]{1,8})$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : "";
      const typeHint = (parts[1] || "").trim().toLowerCase();
      const mimeType =
        EXT_TO_MIME[ext] ||
        EXT_TO_MIME[typeHint] ||
        (typeHint === "pdf" ? "application/pdf" : "application/octet-stream");

      files.push({
        id: `web_file_${turnIdx}_${fIdx}_${Date.now()}`,
        name: cleanName,
        mimeType,
        dataUrl: "",
      });
    });

    return files;
  }

  async function scrapeFullThreadMessages() {
    const messages = [];
    if (isNotebookHost) {
      const rawTurns = Array.from(
        document.querySelectorAll(".from-user-container, .to-user-container, chat-message")
      );
      const turns = rawTurns.filter(
        (el) =>
          !rawTurns.some(
            (other) => other !== el && typeof other.contains === "function" && other.contains(el)
          )
      );
      for (let idx = 0; idx < turns.length; idx++) {
        const node = turns[idx];
        const isUser =
          node.classList.contains("from-user-container") ||
          node.classList.contains("user-message") ||
          node.getAttribute("data-message-author") === "user" ||
          Boolean(
            typeof node.querySelector === "function" &&
              node.querySelector(
                ".from-user-container, .user-message, [data-message-author='user']"
              )
          );
        if (isUser) {
          const txt = extractPreservedUserText(node) || extractCleanLines(node).join("\n").trim();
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
        const txt = extractPreservedUserText(qEl);
        const scrapedFiles = scrapeUserQueryFiles(node, idx);
        const rawImgEls = Array.from(node.querySelectorAll("img[src]")).filter(
          (im) => !isLikelyDecorativeOrAvatarImg(im)
        );
        const convertedImgs = await Promise.all(
          rawImgEls.map((im) => convertImgElementToDataUrl(im))
        );
        const imgs = [];
        for (const converted of convertedImgs) {
          if (converted && !imgs.includes(converted)) imgs.push(converted);
        }
        if (txt || imgs.length > 0 || scrapedFiles.length > 0) {
          messages.push({
            id: `web_u_${idx}_${Date.now()}`,
            role: "user",
            content: txt,
            images: imgs.length > 0 ? imgs : undefined,
            files: scrapedFiles.length > 0 ? scrapedFiles : undefined,
            createdAt: Date.now(),
          });
        }
      } else {
        const includeCanvas =
          isLastTurn &&
          Boolean(
            typeof node.querySelector === "function" &&
              node.querySelector('immersive-entry-chip, [data-test-id*="immersive-chip" i]')
          );
        const { markdown, thinking, citations, canvas } = extractResponsePayload(
          node,
          includeCanvas
        );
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

  // ---- Cross-Page Navigation Stash via Rust Host (`gemini-stash-pending-nav` / `resumePendingNav`) ----
  const PENDING_NAV_STORAGE_KEY = "__COMPANION_PENDING_NAV__";
  const resumedNavKeys = new Set();
  let activePendingNavPromise = null;

  function clearSessionStoragePendingNav() {
    try {
      sessionStorage.removeItem(PENDING_NAV_STORAGE_KEY);
      sessionStorage.removeItem("__COMPANION_PENDING_PROMPT__");
      sessionStorage.removeItem("__COMPANION_PENDING_THREAD__");
      sessionStorage.removeItem("__COMPANION_AUTO_SYNC_NB__");
    } catch {
      // ignore storage errors
    }
  }

  function computeNavDedupKey(envelope) {
    if (!envelope || typeof envelope !== "object") return "";
    if (envelope.navId) return String(envelope.navId);
    const p = envelope.payload;
    if (envelope.kind === "prompt" && p && p.requestId) {
      return `prompt:${p.requestId}`;
    }
    if (envelope.kind === "thread" && p) {
      return `thread:${p.kind || ""}:${p.title || ""}:${normalizeComparableUrl(location.href)}`;
    }
    if (envelope.kind === "auto_sync_nb") {
      return `auto_sync_nb:${normalizeComparableUrl(location.href)}`;
    }
    return `${envelope.kind || "unknown"}:${JSON.stringify(p || {}).slice(0, 120)}`;
  }

  function stashPendingNavigation(kind, payload, targetHref) {
    const navId = `nav_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const envelope = {
      kind,
      payload,
      navId,
      createdAt: Date.now(),
    };
    emitEvent("gemini-stash-pending-nav", envelope);

    // Keep tiny (< 64KB) same-origin sessionStorage fallback only
    try {
      clearSessionStoragePendingNav();
      const targetOrigin = targetHref
        ? new URL(targetHref, location.origin).origin
        : location.origin;
      if (targetOrigin === location.origin) {
        const serialized = JSON.stringify(envelope);
        if (serialized.length < 65536) {
          sessionStorage.setItem(PENDING_NAV_STORAGE_KEY, serialized);
        }
      }
    } catch {
      // ignore QuotaExceededError or cross-origin storage errors
    }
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

    if (!isAllowedCompanionHost(parsedTarget.hostname)) {
      return { navigatedFullPage: false };
    }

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
        // If target is fresh /app home (including /u/<n>/app), click New Chat button for instant SPA reset
        const targetCleanPath = stripGoogleAccountPrefix(parsedTarget.pathname);
        if (!spaAnchor && isGeminiHost && /^\/app\/?$/.test(targetCleanPath)) {
          const newBtn = document.querySelector(
            '[data-test-id="new-chat-button"] button, a[aria-label*="New chat" i], button[aria-label*="New chat" i], a[aria-label*="发起新对话"], button[aria-label*="新对话"]'
          );
          if (newBtn) {
            newBtn.click();
            await waitForCondition(
              () =>
                /^\/app\/?$/.test(stripGoogleAccountPrefix(location.pathname)) && findComposer(),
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
            const isNb =
              stripGoogleAccountPrefix(location.pathname).startsWith("/notebook/") ||
              isNotebookHost;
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

      // Fallback: Full-page navigation via Rust host stash + location.href
      if (pendingPromptPayload) {
        stashPendingNavigation(
          "prompt",
          { ...pendingPromptPayload, _resumedFromNav: true },
          parsedTarget.href
        );
      } else if (emitThreadLoaded) {
        const isNb =
          stripGoogleAccountPrefix(parsedTarget.pathname).startsWith("/notebook/") ||
          parsedTarget.hostname.includes("notebook");
        stashPendingNavigation(
          "thread",
          { kind: isNb ? "notebook" : "chat", title: "" },
          parsedTarget.href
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
      const acctPrefix = getActiveAccountPrefix();
      const relPath =
        gem.href.startsWith("/") && acctPrefix && !/^\/u\/\d+(?=\/|$)/.test(gem.href)
          ? `${acctPrefix}${gem.href}`
          : gem.href;
      const fullHref = relPath.startsWith("/")
        ? `https://gemini.google.com${relPath}`
        : relPath;
      stashPendingNavigation("thread", { kind: "chat", title: gem.title || "Gem" }, fullHref);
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
      const nbHubUrl = `https://notebook.google.com${getActiveAccountPrefix()}/`;
      stashPendingNavigation("auto_sync_nb", { sync: true }, nbHubUrl);
      location.href = nbHubUrl;
      return;
    }
    if (item.action === "goto_gemini_home") {
      lastActiveNotebook = null;
      location.href = getGeminiAppHomeUrl();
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
        stashPendingNavigation(
          "thread",
          {
            kind: "notebook",
            title: item.title || "Notebook 对话",
            notebookTitle: item.notebookTitle,
          },
          item.href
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
      const onNotebookRoute = stripGoogleAccountPrefix(location.pathname).startsWith("/notebook/");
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
          await waitForCondition(
            () => stripGoogleAccountPrefix(location.pathname).startsWith("/notebook/"),
            1200,
            90
          );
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
        // Try Angular Router SPA navigation first so opening non-shortlisted Notebooks requires 0 full-page reload
        let navigatedViaRouter = false;
        try {
          const parsedUrl = new URL(item.href, location.origin);
          if (parsedUrl.origin === location.origin) {
            const switcherEntry = findBardModeSwitcherEntry();
            const comp = switcherEntry && switcherEntry.comp;
            if (comp) {
              for (const k of Object.getOwnPropertyNames(comp)) {
                const candidateRouter = comp[k];
                if (
                  candidateRouter &&
                  typeof candidateRouter === "object" &&
                  typeof candidateRouter.navigateByUrl === "function"
                ) {
                  const routerPath =
                    stripGoogleAccountPrefix(parsedUrl.pathname) +
                    parsedUrl.search +
                    parsedUrl.hash;
                  await runInAngularZone(switcherEntry, () =>
                    candidateRouter.navigateByUrl(routerPath)
                  );
                  navigatedViaRouter = true;
                  clicked = true;
                  break;
                }
              }
            }
          }
        } catch {
          navigatedViaRouter = false;
        }

        if (!navigatedViaRouter) {
          stashPendingNavigation(
            "thread",
            {
              kind: item.kind,
              title: item.title,
              notebookTitle: item.kind === "notebook" ? item.title : undefined,
            },
            item.href
          );
          location.href = item.href;
          return;
        }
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
      'a[href*="accounts.google.com/ServiceLogin"], a[aria-label^="Sign in" i], a[aria-label^="登录"], button[aria-label^="Sign in" i], button[aria-label^="登录"]'
    );
    const hasVisibleSignIn = Boolean(signInBtn && isElementVisible(signInBtn));

    const accountLink = document.querySelector(
      'a[aria-label*="Google Account" i], button[aria-label*="Google Account" i], a[aria-label*="Google 账号"], button[aria-label*="Google 账号"]'
    );
    const avatarImg = Array.from(
      document.querySelectorAll('img[src*="googleusercontent.com"]')
    ).find((img) =>
      /googleusercontent\.com\/(a|ogw)\//i.test(img.getAttribute("src") || img.src || "")
    );
    const avatar = accountLink || avatarImg || null;

    const onNotebookDashboard =
      isNotebookHost &&
      !stripGoogleAccountPrefix(location.pathname).includes("/notebook/") &&
      Boolean(avatar || !hasVisibleSignIn);

    const loggedIn =
      (Boolean(composer) && (Boolean(avatar) || !hasVisibleSignIn)) || onNotebookDashboard;
    const hasGuestComposer = Boolean(composer) && hasVisibleSignIn && !avatar;

    return {
      ready: Boolean(composer) || onNotebookDashboard,
      loggedIn,
      hasGuestComposer,
      currentModel: detectCurrentModelBadge(),
      isNotebookMode: isNotebookHost,
      isTemporaryChat: detectTemporaryChatActive(),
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

  async function dataUrlToFile(dataUrl, index, customName, customMime) {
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

    const resolveFinalName = (effectiveMime) => {
      const trimmed = (customName || "").trim();
      if (trimmed) return trimmed;
      const ext =
        MIME_EXT_MAP[effectiveMime.toLowerCase()] ||
        (effectiveMime.startsWith("image/")
          ? effectiveMime.split("/")[1].replace(/[^a-z0-9]/gi, "")
          : "bin");
      return `companion_upload_${Date.now()}_${index}.${ext || "bin"}`;
    };

    // Fast non-blocking native decode via fetch(dataUrl).blob()
    if (dataUrl.startsWith("data:") && typeof fetch === "function") {
      try {
        const res = await fetch(dataUrl);
        if (res.ok) {
          const blob = await res.blob();
          const finalMime = customMime || blob.type || mime || "application/octet-stream";
          return new File([blob], resolveFinalName(finalMime), {
            type: finalMime,
            lastModified: Date.now(),
          });
        }
      } catch {
        // fall back to atob decoding below
      }
    }

    if (!mime) mime = "application/octet-stream";
    const bstr = atob(base64Body);
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8[i] = bstr.charCodeAt(i);
    }

    return new File([u8], resolveFinalName(mime), {
      type: mime,
      lastModified: Date.now(),
    });
  }

  function countAttachmentPreviews() {
    return document.querySelectorAll(
      "uploader-file-preview, user-query-file-preview, .file-preview, .attachment-preview, .uploaded-file, rich-textarea img:not(.avatar), .xap-filednd-preview, query-box .attachment-chip, [data-test-id*='file-preview' i]"
    ).length;
  }

  function isUploadingAttachmentsNow() {
    const spinners = document.querySelectorAll(
      'uploader-file-preview [role="progressbar"], uploader-file-preview mat-progress-spinner, uploader-file-preview mat-spinner, .file-preview [role="progressbar"], .file-preview mat-progress-spinner, uploader mat-progress-spinner, .file-upload-spinner, [aria-label*="Uploading" i], [aria-label*="正在上传"]'
    );
    for (const spinner of spinners) {
      if (isElementVisible(spinner)) return true;
    }
    return false;
  }

  function tryAssignFileInput(dt, hasNonImageFiles) {
    const scopedInputs = Array.from(
      document.querySelectorAll(
        'rich-textarea input[type="file"], uploader input[type="file"], .input-area-container input[type="file"], query-box input[type="file"], chat-panel input[type="file"]'
      )
    );
    const allInputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const ordered = [...scopedInputs];
    for (const inp of allInputs) {
      if (!ordered.includes(inp)) ordered.push(inp);
    }

    for (const input of ordered) {
      const accept = (input.getAttribute("accept") || "").toLowerCase();
      if (hasNonImageFiles && accept && accept.includes("image/") && !accept.includes("pdf") && !accept.includes("*/*")) {
        continue;
      }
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

    // 2. For PDFs / code / documents (or if paste didn't attach), try composer/uploader <input type="file">
    if (!attached) {
      if (tryAssignFileInput(dt, !allImages)) {
        const detectedInput = await waitForCondition(
          () => countAttachmentPreviews() > baselinePreviews || isUploadingAttachmentsNow(),
          650,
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
        700,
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
      const detectedFallbackPaste = await waitForCondition(
        () => countAttachmentPreviews() > baselinePreviews || isUploadingAttachmentsNow(),
        600,
        80
      );
      if (detectedFallbackPaste) attached = true;
    }

    // Wait dynamically while upload spinners run and verify preview chip mounted (up to 20s for large PDFs)
    await sleep(220);
    let settledChecks = 0;
    const waitStart = Date.now();
    while (Date.now() - waitStart < 20000) {
      const uploading = isUploadingAttachmentsNow();
      const hasPreview = countAttachmentPreviews() > baselinePreviews;
      if (!uploading && (hasPreview || Date.now() - waitStart > 1400)) {
        settledChecks += 1;
        if (settledChecks >= 2) break;
      } else {
        settledChecks = 0;
      }
      await sleep(140);
    }

    if (countAttachmentPreviews() <= baselinePreviews) {
      const bannerErr = detectWebErrorBanner();
      throw new Error(
        bannerErr ||
          (isNotebookHost
            ? "NotebookLM 对话框暂不支持直接上传附件，请在网页端左侧添加知识源后提问。"
            : "未能将附件上传至输入框，请打开网页会话窗检查文件格式或大小限制。")
      );
    }
    await sleep(100);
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

    if (
      isNotebookHost &&
      !stripGoogleAccountPrefix(location.pathname).includes("/notebook/") &&
      !sessionWebUrl
    ) {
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

      if (model && model.trim().toLowerCase() !== "gemini" && !isNotebookHost) {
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

      // Assemble all image + arbitrary file attachments asynchronously
      const allFileObjs = [];
      if (Array.isArray(images)) {
        for (let idx = 0; idx < images.length; idx++) {
          try {
            allFileObjs.push(await dataUrlToFile(images[idx], idx));
          } catch (e) {
            console.warn("[GeminiBridge] Failed converting image:", e);
          }
        }
      }
      if (Array.isArray(files)) {
        for (let idx = 0; idx < files.length; idx++) {
          const fileSpec = files[idx];
          if (!fileSpec || !fileSpec.dataUrl) continue;
          try {
            allFileObjs.push(
              await dataUrlToFile(
                fileSpec.dataUrl,
                (Array.isArray(images) ? images.length : 0) + idx,
                fileSpec.name,
                fileSpec.mimeType
              )
            );
          } catch (e) {
            console.warn("[GeminiBridge] Failed converting file:", e);
          }
        }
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
      let sawDeepResearchInTurn = isDeepResearchActiveNow();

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
          const generatingNowCheck = isGeneratingNow();
          if (isDeepResearchActiveNow()) {
            sawDeepResearchInTurn = true;
          }
          const maxStreamDurationMs =
            generatingNowCheck ||
            sawDeepResearchInTurn ||
            lastInspectAt - lastGeneratingSeenAt < 10000
              ? 480000
              : 240000;
          if (lastInspectAt - streamStart > maxStreamDurationMs) {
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

          const generating = generatingNowCheck;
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
              const hasCompletionActions = hasResponseCompletionActions(targetResp);

              // Require turn completion action bar (thumb_up/content_copy/refresh) for fast 1150ms exit;
              // otherwise require >= 5200ms quiet so multi-step tool/Canvas/Deep-Research pauses never truncate!
              const requiredQuietMs = hasMainBody
                ? hasCompletionActions
                  ? 1150
                  : 5200
                : hasCompletionActions
                ? 3300
                : 5500;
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
          document.querySelector("chat-app, main") || document.body;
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
            "aria-hidden",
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
    } finally {
      if (activeStreamAbort === streamToken) {
        activeStreamAbort = null;
      }
    }
  }

  function stopGenerationInternal() {
    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
      if (typeof activeStreamAbort.cleanup === "function") {
        activeStreamAbort.cleanup();
      }
      activeStreamAbort = null;
    }
    const stopSelectors = [
      'button[aria-label*="Stop" i]',
      'button[aria-label*="停止"]',
      "button.stop-button",
      "button.send-button.stop",
      '[data-test-id*="stop" i] button',
      'button[data-test-id*="stop" i]',
      'button gem-icon[fonticon="stop"]',
      'button gem-icon[data-mat-icon-name="stop"]',
      'button mat-icon[fonticon="stop"]',
      'button mat-icon[data-mat-icon-name="stop"]',
    ];
    for (const sel of stopSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const btn = (typeof el.closest === "function" && el.closest("button")) || el;
      if (
        btn &&
        !(typeof btn.closest === "function" && btn.closest("tts-control")) &&
        isElementVisible(btn)
      ) {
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
      activeStreamAbort = null;
    }
    lastActiveNotebook = null;
    if (isNotebookHost) {
      location.href = getGeminiAppHomeUrl();
      return;
    }
    const newChatBtn = document.querySelector(
      '[data-test-id="new-chat-button"] button, a[aria-label*="New chat" i], button[aria-label*="New chat" i], a[aria-label*="发起新对话"], button[aria-label*="新对话"]'
    );
    if (newChatBtn) {
      newChatBtn.click();
    } else {
      location.href = getGeminiAppHomeUrl();
    }
    setTimeout(() => reportStatusInternal(true), 120);
  }

  let cachedTempChatHolder = null;
  function findTempChatSignalHolder() {
    if (cachedTempChatHolder && typeof cachedTempChatHolder.isTemporaryChat === "function") {
      try {
        const v = cachedTempChatHolder.isTemporaryChat();
        if (typeof v === "boolean") return cachedTempChatHolder;
      } catch {
        cachedTempChatHolder = null;
      }
    }
    const lvMap = findAngularLViewMap();
    if (!lvMap) return null;
    const walk = (lv, d) => {
      if (!Array.isArray(lv) || d > 4) return null;
      for (let i = 10; i < Math.min(lv.length, 90); i++) {
        const s = lv[i];
        if (!s || typeof s !== "object") continue;
        if (Array.isArray(s)) {
          if (s.length >= 15 && typeof s[1] === "object") {
            const sub = walk(s, d + 1);
            if (sub) return sub;
          }
          continue;
        }
        if ("isTemporaryChat" in s && typeof s.isTemporaryChat === "function") {
          try {
            if (typeof s.isTemporaryChat() === "boolean") {
              cachedTempChatHolder = s;
              return s;
            }
          } catch {
            // ignore
          }
        }
      }
      return null;
    };
    for (const [, lv] of lvMap.entries()) {
      const hit = walk(lv, 0);
      if (hit) return hit;
    }
    return null;
  }

  function findConversationServiceInstance() {
    const lvMap = findAngularLViewMap();
    if (!lvMap) return null;
    for (const [, lv] of lvMap.entries()) {
      if (!Array.isArray(lv)) continue;
      for (let i = 10; i < Math.min(lv.length, 90); i++) {
        const s = lv[i];
        if (
          s &&
          typeof s === "object" &&
          !Array.isArray(s) &&
          s.bardModeService &&
          typeof s.startNewConversation === "function" &&
          typeof s.togglePopover !== "function"
        ) {
          let src = "";
          try {
            src = Function.prototype.toString.call(s.startNewConversation);
          } catch {
            src = "";
          }
          if (src.includes("isTemporaryChat")) {
            return { svc: s, lView: lv };
          }
        }
      }
    }
    return null;
  }

  function detectTemporaryChatActive() {
    if (isNotebookHost) return false;
    const holder = findTempChatSignalHolder();
    if (holder) {
      try {
        return Boolean(holder.isTemporaryChat());
      } catch {
        // fall through to DOM
      }
    }
    const btn = document.querySelector(
      'temp-chat-button button, [data-test-id="temp-chat-button-container"] button'
    );
    if (btn) {
      const aria = (btn.getAttribute("aria-label") || "").toLowerCase();
      if (
        aria.includes("turn off") ||
        aria.includes("关闭临时") ||
        aria.includes("退出临时") ||
        btn.getAttribute("aria-pressed") === "true"
      ) {
        return true;
      }
    }
    return false;
  }

  async function setTemporaryChatInternal(targetEnabled) {
    if (isNotebookHost) return;
    const cur = detectTemporaryChatActive();
    const want = typeof targetEnabled === "boolean" ? targetEnabled : !cur;
    if (cur === want) {
      reportStatusInternal(true);
      return;
    }
    if (activeStreamAbort) {
      activeStreamAbort.aborted = true;
      if (typeof activeStreamAbort.cleanup === "function") {
        activeStreamAbort.cleanup();
      }
      activeStreamAbort = null;
    }

    const tempBtn = document.querySelector(
      'temp-chat-button button, [data-test-id="temp-chat-button-container"] button'
    );
    if (tempBtn) {
      tempBtn.click();
      await waitForCondition(() => detectTemporaryChatActive() === want, 450, 35);
    }

    if (detectTemporaryChatActive() !== want) {
      const convEntry = findConversationServiceInstance();
      if (convEntry && convEntry.svc) {
        try {
          runInAngularZone({ comp: convEntry.svc, lView: convEntry.lView }, () => {
            convEntry.svc.startNewConversation({ isTemporaryChat: want });
          });
          await waitForCondition(() => detectTemporaryChatActive() === want, 450, 35);
        } catch (err) {
          console.warn("[GeminiBridge] startNewConversation(isTemporaryChat) error:", err);
        }
      }
    }

    reportStatusInternal(true);
  }

  // ---- Native Gemini Listen / Web Speech TTS Integration (P2-4) ----
  let activeNativeTtsButton = null;
  let ttsMonitorTimer = null;
  let ttsSessionSeq = 0;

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

  function stripMarkdownForSpeech(md) {
    return String(md || "")
      .replace(/`{3,}[\s\S]*?`{3,}/g, " ")
      .replace(/\\\$/g, "§§DOLLAR§§")
      .replace(/\$\$[\s\S]*?\$\$/g, " ")
      .replace(/\$[^$\n]+\$/g, " ")
      .replace(/§§DOLLAR§§/g, "$")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]+)\]\((?:[^()\s]+|\([^)]*\))*\)/g, "$1")
      .replace(/\[\d{1,3}\]/g, "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/[*_~`>|]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function findNativeListenButtonForText(targetText) {
    const responses = getResponseElements();
    if (responses.length === 0) return null;

    const cleanPlain = stripMarkdownForSpeech(targetText);
    if (!cleanPlain) return null;
    const cleanSnippet = cleanPlain.slice(0, 48).trim();

    let matchedResp = null;
    for (let i = responses.length - 1; i >= 0; i--) {
      const respTxt = (responses[i].textContent || "").replace(/\s+/g, " ").trim();
      if (cleanSnippet.length >= 4) {
        if (respTxt.includes(cleanSnippet)) {
          matchedResp = responses[i];
          break;
        }
      } else if (respTxt === cleanPlain) {
        matchedResp = responses[i];
        break;
      }
    }

    // Never fall back to responses[responses.length - 1] when no response matches!
    if (!matchedResp) {
      return null;
    }

    // Reveal hover-only action buttons and wait 60ms for DOM visibility update
    try {
      if (typeof PointerEvent === "function" && typeof matchedResp.dispatchEvent === "function") {
        matchedResp.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
      }
      if (typeof MouseEvent === "function" && typeof matchedResp.dispatchEvent === "function") {
        matchedResp.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        matchedResp.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      }
    } catch {
      // ignore
    }
    await sleep(60);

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
      if (btn && isElementVisible(btn) && isButtonEnabled(btn)) {
        return btn;
      }
    }

    // Icon ligature fallback (volume_up / text_to_speech)
    const actionBtns = Array.from(matchedResp.querySelectorAll("button"));
    for (const btn of actionBtns) {
      if (!isElementVisible(btn) || !isButtonEnabled(btn)) continue;
      const iconEl = btn.querySelector(
        "gem-icon, mat-icon, .mat-icon, .google-symbols, .lumi-symbols"
      );
      const iconName = `${iconEl?.getAttribute?.("data-mat-icon-name") || ""} ${
        iconEl?.getAttribute?.("fonticon") || ""
      } ${iconEl?.textContent || ""}`.toLowerCase();
      if (iconName.includes("volume_up") || iconName.includes("text_to_speech")) {
        return btn;
      }
    }

    return null;
  }

  function chunkTextForSpeech(cleanText, maxLen = 220) {
    const text = String(cleanText || "").replace(/\s+/g, " ").trim();
    if (!text) return [];
    if (text.length <= maxLen) return [text];

    const rawSentences = text.match(/[^。！？!?；;\n]+(?:[。！？!?；;\n]+|$)/g) || [text];
    const atomicPieces = [];

    for (const s of rawSentences) {
      const trimmed = s.trim();
      if (!trimmed) continue;
      if (trimmed.length <= maxLen) {
        atomicPieces.push(trimmed);
        continue;
      }
      const dotParts = trimmed.split(/(?<=\.)\s+/);
      for (const dp of dotParts) {
        const dTrim = dp.trim();
        if (!dTrim) continue;
        if (dTrim.length <= maxLen) {
          atomicPieces.push(dTrim);
          continue;
        }
        const clauseParts = dTrim.match(/[^，,、：:\s]+[，,、：:\s]*/g) || [dTrim];
        let sub = "";
        for (const cp of clauseParts) {
          if (cp.length > maxLen) {
            if (sub.trim()) {
              atomicPieces.push(sub.trim());
              sub = "";
            }
            for (let i = 0; i < cp.length; i += maxLen) {
              const slice = cp.slice(i, i + maxLen).trim();
              if (slice) atomicPieces.push(slice);
            }
          } else if ((sub + cp).trim().length <= maxLen) {
            sub += cp;
          } else {
            if (sub.trim()) atomicPieces.push(sub.trim());
            sub = cp;
          }
        }
        if (sub.trim()) atomicPieces.push(sub.trim());
      }
    }

    const chunks = [];
    let current = "";
    for (const piece of atomicPieces) {
      const candidate = current ? `${current} ${piece}` : piece;
      if (candidate.length <= maxLen) {
        current = candidate;
      } else {
        if (current) chunks.push(current);
        current = piece.slice(0, maxLen);
      }
    }
    if (current) chunks.push(current);
    return chunks;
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

    const mySeq = ++ttsSessionSeq;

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

    // Priority 1: Native Gemini Web Listen / 朗读 button (only when a web response actually matches!)
    const nativeBtn = await findNativeListenButtonForText(text);
    if (mySeq !== ttsSessionSeq) return;

    if (nativeBtn) {
      activeNativeTtsButton = nativeBtn;
      triggerRealisticClick(nativeBtn);
      emitEvent("gemini-tts-state", { speaking: true });

      let ticks = 0;
      let sawActiveState = false;
      ttsMonitorTimer = setInterval(() => {
        if (mySeq !== ttsSessionSeq) {
          clearTtsMonitor(false);
          return;
        }
        ticks += 1;
        const playingNow = isNativeTtsButtonPlaying(activeNativeTtsButton);
        if (playingNow) {
          sawActiveState = true;
        }
        // Give Gemini up to ~3.2s to synthesize audio and flip button state to playing/stop
        if ((sawActiveState && !playingNow) || (!sawActiveState && ticks >= 9) || ticks > 750) {
          const shouldFallback = !sawActiveState && ticks >= 9;
          clearTtsMonitor(!shouldFallback);
          if (shouldFallback && text.trim()) {
            void speakViaWebSpeechFallback(text, mySeq);
          }
        }
      }, 400);
      return;
    }

    // Priority 2: Web Speech API (`window.speechSynthesis`)
    await speakViaWebSpeechFallback(text, mySeq);
  }

  async function speakViaWebSpeechFallback(rawText, seqToken) {
    const mySeq = typeof seqToken === "number" ? seqToken : ttsSessionSeq;
    const clean = stripMarkdownForSpeech(rawText);
    if (!clean || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      if (mySeq === ttsSessionSeq) {
        emitEvent("gemini-tts-state", { speaking: false });
      }
      return;
    }

    // Wait 60ms after speechSynthesis.cancel() so Chromium on Windows never drops the new utterance
    await sleep(60);
    if (mySeq !== ttsSessionSeq) return;

    let voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
      if (
        voices.length === 0 &&
        typeof window.speechSynthesis.addEventListener === "function"
      ) {
        await new Promise((resolve) => {
          let settled = false;
          const onVoices = () => {
            if (settled) return;
            settled = true;
            try {
              window.speechSynthesis.removeEventListener("voiceschanged", onVoices);
            } catch {
              // ignore
            }
            resolve();
          };
          try {
            window.speechSynthesis.addEventListener("voiceschanged", onVoices, { once: true });
          } catch {
            resolve();
            return;
          }
          setTimeout(onVoices, 450);
        });
        if (mySeq !== ttsSessionSeq) return;
        voices = window.speechSynthesis.getVoices() || [];
      }
    } catch {
      voices = [];
    }

    const chunks = chunkTextForSpeech(clean, 220);
    if (chunks.length === 0) {
      emitEvent("gemini-tts-state", { speaking: false });
      return;
    }

    const cjkMatches = clean.match(/[\u4e00-\u9fff]/g);
    const isChinese = Boolean(cjkMatches && cjkMatches.length >= Math.min(4, clean.length * 0.12));
    const targetLang = isChinese ? "zh-CN" : navigator.language || "en-US";
    const langPrefix = isChinese ? "zh" : targetLang.slice(0, 2).toLowerCase();
    const preferredVoice =
      voices.find(
        (v) =>
          v.lang &&
          v.lang.toLowerCase().startsWith(langPrefix) &&
          /natural|online|neural|google|xiaoxiao|yunxi/i.test(v.name || "")
      ) || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(langPrefix));

    let chunkIdx = 0;
    let finishedAll = false;

    const speakNextChunk = () => {
      if (mySeq !== ttsSessionSeq || finishedAll) return;
      if (chunkIdx >= chunks.length) {
        finishedAll = true;
        clearTtsMonitor(true);
        return;
      }
      const part = chunks[chunkIdx++];
      const utter = new SpeechSynthesisUtterance(part);
      utter.lang = targetLang;
      if (preferredVoice) utter.voice = preferredVoice;
      utter.onstart = () => {
        if (mySeq === ttsSessionSeq) {
          emitEvent("gemini-tts-state", { speaking: true });
        }
      };
      utter.onend = () => {
        if (mySeq !== ttsSessionSeq) return;
        speakNextChunk();
      };
      utter.onerror = (ev) => {
        if (mySeq !== ttsSessionSeq) return;
        if (ev && (ev.error === "canceled" || ev.error === "interrupted")) {
          finishedAll = true;
          clearTtsMonitor(true);
          return;
        }
        speakNextChunk();
      };
      try {
        window.speechSynthesis.speak(utter);
      } catch {
        finishedAll = true;
        clearTtsMonitor(true);
      }
    };

    emitEvent("gemini-tts-state", { speaking: true });
    speakNextChunk();

    let idleChecks = 0;
    ttsMonitorTimer = setInterval(() => {
      if (mySeq !== ttsSessionSeq || finishedAll) {
        clearTtsMonitor(false);
        return;
      }
      if (!window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
        idleChecks += 1;
        if (idleChecks >= 3) {
          finishedAll = true;
          clearTtsMonitor(true);
        }
      } else {
        idleChecks = 0;
      }
    }, 500);
  }

  function resumePendingNavInternal(rawInput) {
    let envelope = rawInput;
    if (typeof envelope === "string") {
      try {
        envelope = JSON.parse(envelope);
      } catch {
        return Promise.resolve(false);
      }
    }
    if (!envelope || typeof envelope !== "object" || !envelope.kind) {
      return Promise.resolve(false);
    }

    const dedupKey = computeNavDedupKey(envelope);
    if (dedupKey && resumedNavKeys.has(dedupKey)) {
      return activePendingNavPromise || Promise.resolve(false);
    }
    if (dedupKey) {
      resumedNavKeys.add(dedupKey);
      if (resumedNavKeys.size > 64) {
        const oldest = resumedNavKeys.values().next().value;
        if (oldest) resumedNavKeys.delete(oldest);
      }
    }
    clearSessionStoragePendingNav();

    const job = (async () => {
      try {
        const { kind, payload } = envelope;
        if (kind === "prompt" && payload && typeof payload === "object") {
          await waitForCondition(() => findComposer(), 4500, 100);
          await sendPromptInternal({ ...payload, _resumedFromNav: true });
          return true;
        }

        if (kind === "thread") {
          const meta = payload && typeof payload === "object" ? payload : {};
          await waitForCondition(
            () => getResponseElements().length > 0 || findComposer(),
            3200,
            120
          );
          await sleep(250);
          const messages = await scrapeFullThreadMessages();
          const resolvedKind = meta.kind || (isNotebookHost ? "notebook" : "chat");
          const pastChats = resolvedKind === "notebook" ? scrapeNotebookPastChats() : [];
          emitEvent("gemini-thread-loaded", {
            kind: resolvedKind,
            notebookTitle:
              meta.notebookTitle || (resolvedKind === "notebook" ? meta.title : undefined),
            title:
              meta.title ||
              document.title.replace(/\s*-\s*(Gemini|NotebookLM).*$/i, "").trim() ||
              "会话",
            url: location.href,
            messages,
            pastChats,
          });
          reportStatusInternal(true);
          return true;
        }

        if (kind === "auto_sync_nb") {
          await waitForCondition(
            () => document.querySelector('project-button, a[href*="/notebook/"]'),
            3000,
            140
          );
          await syncSidebarInternal();
          return true;
        }
      } catch (err) {
        console.warn("[GeminiBridge] resumePendingNav error:", err);
      }
      return false;
    })();

    const tracked = activePendingNavPromise
      ? activePendingNavPromise.then(
          () => job,
          () => job
        )
      : job;
    activePendingNavPromise = tracked.finally(() => {
      if (activePendingNavPromise === tracked) {
        activePendingNavPromise = null;
      }
    });
    return tracked;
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

  try {
    window.addEventListener("popstate", () => reportStatusInternal(false));
    window.addEventListener("hashchange", () => reportStatusInternal(false));
  } catch {
    // ignore
  }

  window.__GEMINI_COMPANION_BRIDGE__ = {
    sendPrompt: sendPromptInternal,
    stopGeneration: stopGenerationInternal,
    newChat: newChatInternal,
    setTemporaryChat: setTemporaryChatInternal,
    switchModel: switchModelInternal,
    setThinkingLevel: setThinkingLevelInternal,
    discoverModels: discoverModelsInternal,
    syncSidebar: syncSidebarInternal,
    openWorkspaceItem: openWorkspaceItemInternal,
    openUrl: openUrlInternal,
    openGem: openGemInternal,
    speakText: speakTextInternal,
    resumePendingNav: resumePendingNavInternal,
    reportStatus: () => reportStatusInternal(true),
  };

  setInterval(() => reportStatusInternal(false), 2000);
  setTimeout(async () => {
    reportStatusInternal(true);
    emitEvent("gemini-bridge-ready", { url: location.href });

    // Give Rust host a brief beat to invoke resumePendingNav(...) upon receiving gemini-bridge-ready
    await sleep(180);

    // Tiny (< 64KB) same-origin sessionStorage fallback if Rust did not already resume
    if (!activePendingNavPromise) {
      try {
        const fallbackRaw = sessionStorage.getItem(PENDING_NAV_STORAGE_KEY);
        if (fallbackRaw) {
          clearSessionStoragePendingNav();
          const parsed = JSON.parse(fallbackRaw);
          if (parsed && (!parsed.createdAt || Date.now() - Number(parsed.createdAt) < 60000)) {
            await resumePendingNavInternal(parsed);
          }
        }
      } catch {
        clearSessionStoragePendingNav();
      }
    }

    // Wait until any resumed prompt / thread load finishes BEFORE running background sidebar & model sync!
    if (activePendingNavPromise) {
      await activePendingNavPromise;
    }
    if (activeStreamAbort && !activeStreamAbort.aborted) {
      await waitForCondition(() => !activeStreamAbort || activeStreamAbort.aborted, 60000, 250);
    }

    // Background pre-sync models (instant via Angular engine) & sidebar once idle
    if (isGeminiHost) {
      if (findBardModeSwitcherComponent()) {
        await discoverModelsInternal();
      }
      await syncSidebarInternal();
      for (let attempt = 0; attempt < 5; attempt++) {
        if (hasEmittedModelsOnce) break;
        if (activeStreamAbort && !activeStreamAbort.aborted) break;
        if (findBardModeSwitcherComponent() || findModelMenuTrigger()) {
          if (!hasEmittedModelsOnce) {
            await discoverModelsInternal();
          }
          break;
        }
        await sleep(700);
      }
    }
  }, 350);
})();
