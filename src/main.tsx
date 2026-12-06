import React, { Suspense, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles/material-you.css";
import "./styles/overlays.css";

const STORAGE_SETTINGS_KEY = "gemini_companion_settings_v2";

function applyBootstrapTheme(): void {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    const parsed = raw
      ? (JSON.parse(raw) as {
          theme?: string;
          state?: { settings?: { theme?: string } };
        })
      : null;
    const pref = parsed?.theme || parsed?.state?.settings?.theme;
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved =
      pref === "dark" || pref === "light"
        ? pref
        : prefersDark
          ? "dark"
          : "light";
    document.documentElement.setAttribute("data-theme", resolved);
  } catch {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute(
      "data-theme",
      prefersDark ? "dark" : "light"
    );
  }
}

// Synchronously bootstrap theme BEFORE first React paint (CSP-safe, zero light-flash)
applyBootstrapTheme();

const CompanionApp = React.lazy(() =>
  import("./windows/CompanionApp").then((m) => ({ default: m.CompanionApp }))
);
const CaptureApp = React.lazy(() =>
  import("./windows/CaptureApp").then((m) => ({ default: m.CaptureApp }))
);
const SelectionPopoverApp = React.lazy(() =>
  import("./windows/SelectionPopoverApp").then((m) => ({
    default: m.SelectionPopoverApp,
  }))
);
const PinImageApp = React.lazy(() =>
  import("./windows/PinImageApp").then((m) => ({ default: m.PinImageApp }))
);

const RootRouter: React.FC = () => {
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  let view: React.ReactNode;
  if (hash === "#capture" || hash.startsWith("#capture?")) {
    view = <CaptureApp />;
  } else if (
    hash === "#selection-popover" ||
    hash.startsWith("#selection-popover?")
  ) {
    view = <SelectionPopoverApp />;
  } else if (hash.startsWith("#pin")) {
    view = <PinImageApp />;
  } else {
    view = <CompanionApp />;
  }

  return <Suspense fallback={null}>{view}</Suspense>;
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
