import "@testing-library/jest-dom/vitest";

import { afterEach } from "vitest";
import { cleanup } from "@testing-library/react";

import { setBrowserOnline } from "./offline";

afterEach(() => {
  cleanup();
  // Back online, with no cached response showing, once nothing is mounted to hear it.
  setBrowserOnline(true);
});

/*
 * jsdom 29 has <dialog> but none of its behavior. This stub covers what
 * Dialog.tsx relies on, so unit tests exercise its wiring: showModal() and
 * close() toggle `open` (close() fires `close` a task later, as browsers
 * do), and Escape fires a
 * cancelable `cancel` on the open modal, then closes it unless the event was
 * canceled. The focus trap, the inert page and focus return are the
 * browser's, covered by e2e/a11y/dialogs.spec.ts.
 */
const openModals: HTMLDialogElement[] = [];

HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
  openModals.push(this);
};

HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) {
  if (!this.hasAttribute("open")) {
    return;
  }
  this.removeAttribute("open");
  // A dialog opened with the `open` attribute or show() isn't a modal.
  const index = openModals.indexOf(this);
  if (index !== -1) {
    openModals.splice(index, 1);
  }
  // Browsers queue `close` as a task rather than firing it inside close().
  setTimeout(() => this.dispatchEvent(new Event("close")));
};

document.addEventListener("keydown", (event) => {
  const top = openModals.at(-1);
  if (event.key !== "Escape" || !top) {
    return;
  }
  if (top.dispatchEvent(new Event("cancel", { cancelable: true }))) {
    top.close();
  }
});

afterEach(() => {
  openModals.length = 0;
});
