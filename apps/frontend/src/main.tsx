// First: configures Zod before @todo-app/shared builds its schemas.
import "./zodConfig";

import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App";
import { takeInviteTokenFromLocation } from "./lib/inviteToken";
import "./styles.css";

// Before the first render: see takeInviteTokenFromLocation.
const inviteToken = takeInviteTokenFromLocation();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App inviteToken={inviteToken} />
  </React.StrictMode>,
);
