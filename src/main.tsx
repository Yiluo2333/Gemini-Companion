import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import "./styles/material-you.css";
import "./styles/overlays.css";
import { CompanionApp } from "./windows/CompanionApp";
import { CaptureApp } from "./windows/CaptureApp";
import { SelectionPopoverApp } from "./windows/SelectionPopoverApp";
import { PinImageApp } from "./windows/PinImageApp";

const RootRouter: React.FC = () => {
  const [hash, setHash] = useState(() => window.location.hash);

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  if (hash === "#capture" || hash.startsWith("#capture?")) {
    return <CaptureApp />;
  }

  if (hash === "#selection-popover" || hash.startsWith("#selection-popover?")) {
    return <SelectionPopoverApp />;
  }

  if (hash.startsWith("#pin")) {
    return <PinImageApp />;
  }

  return <CompanionApp />;
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
