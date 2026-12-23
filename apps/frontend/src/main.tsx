// First: configures Zod before @todo-app/shared builds its schemas.
import "./zodConfig";

import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App";
import { listenForInstallPrompt } from "./lib/installPrompt";
import { takeInviteTokenFromLocation } from "./lib/inviteToken";
import { takeKrogerReturnFromLocation } from "./lib/krogerReturn";
import { registerServiceWorker } from "./lib/serviceWorker";
// Self-hosted, so the page loads nothing from another origin (the CSP allows
// only 'self'). Every subset (Latin, Latin Extended, and Vietnamese for
// Bricolage), each behind a unicode-range, so a name with "ł" or "ă" stays in
// the font, and the browser only downloads a subset the page uses.
import "@fontsource/bricolage-grotesque/400.css";
import "@fontsource/bricolage-grotesque/600.css";
import "@fontsource/bricolage-grotesque/700.css";
import "@fontsource/bricolage-grotesque/800.css";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/700.css";
import "./styles.css";

// Before the first render: see takeInviteTokenFromLocation.
const inviteToken = takeInviteTokenFromLocation();
const krogerReturn = takeKrogerReturnFromLocation();

// Production builds only: see serviceWorker.ts.
registerServiceWorker();

// Before the first render: Chromium can offer to install before anyone signs
// in, while the sidebar's Install app button isn't on the page.
listenForInstallPrompt();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App inviteToken={inviteToken} krogerReturn={krogerReturn} />
  </React.StrictMode>,
);
