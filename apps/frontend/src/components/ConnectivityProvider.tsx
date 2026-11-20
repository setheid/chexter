import { useEffect, useRef, type ReactNode } from "react";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useConnectivity } from "../hooks/useConnectivity";
import { getSession } from "../lib/api";
import { getConnectivity, listenForConnectivity, subscribeToConnectivity } from "../lib/connectivity";
import { focusNearest } from "../lib/focus";

/**
 * While offline only because a response came from the cache (the browser
 * says it's online), how often to ask the network again. No `online` event
 * will come to end that spell, and the app makes no requests of its own while
 * the lists are only being read.
 */
export const PROBE_INTERVAL_MS = 30 * 1000;

/**
 * The first checks come sooner, each after the one before: one slow answer
 * (a backend starting up, say) shouldn't keep the app read-only for half a
 * minute. Then every `PROBE_INTERVAL_MS`.
 */
export const FIRST_PROBE_DELAYS_MS = [5 * 1000, 10 * 1000, 20 * 1000];

/**
 * The offline mode's one listener (Phase 3 T6): follows the browser's
 * `online` and `offline` events, says "You're offline" and "Back online" once
 * each time the state changes (not for the state the page opened in), and,
 * while a working-looking connection is answering from the cache, checks the
 * session over the network now and then until one gets through. Going
 * offline disables the write controls; if one had focus, focus moves to the
 * nearest control that's still enabled. Render it once, inside
 * `LiveAnnouncer`, around the whole app. Components read the state with
 * `useConnectivity`.
 */
export function ConnectivityProvider({ children }: { children: ReactNode }) {
  const { online } = useConnectivity();
  const { announce } = useAnnouncer();
  const announced = useRef(online);
  // What had focus as the app went offline, read before React disables anything.
  const focusedAtSwitch = useRef<Element | null>(null);

  useEffect(() => listenForConnectivity(), []);

  useEffect(() => {
    // Listeners hear a change before React renders it, so the control is
    // still enabled and focused here, in every browser.
    let wasOnline = getConnectivity().online;
    return subscribeToConnectivity(() => {
      const now = getConnectivity().online;
      if (wasOnline && !now) {
        focusedAtSwitch.current = document.activeElement;
      }
      wasOnline = now;
    });
  }, []);

  useEffect(() => {
    if (online !== announced.current) {
      announced.current = online;
      announce(online ? "Back online" : "You're offline");
    }
  }, [online, announce]);

  // After the render that disabled the write controls. Depending on the
  // browser, a focused control that's disabled drops focus to <body> or keeps
  // it, unusable; either way it moves on from there.
  useEffect(() => {
    const lost = focusedAtSwitch.current;
    focusedAtSwitch.current = null;
    if (online || !lost || lost === document.body) {
      return;
    }
    const focused = document.activeElement;
    if (focused !== lost && focused !== null && focused !== document.body) {
      return;
    }
    if (!lost.isConnected) {
      // Taken out (Invites, say): start from the page instead.
      const main = document.querySelector("main");
      if (main) {
        focusNearest(main);
      }
    } else if (lost.matches(":disabled")) {
      focusNearest(lost);
    }
  }, [online]);

  useEffect(() => {
    if (online) {
      return;
    }
    // Any response reports where it came from (api.ts), so the check needs
    // no answer of its own: one from the network ends the offline spell.
    const probe = () => {
      if (navigator.onLine && document.visibilityState === "visible") {
        getSession().catch(() => {});
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        probe();
      }
    };
    let checks = 0;
    let timer: number;
    const scheduleNext = () => {
      timer = window.setTimeout(() => {
        probe();
        scheduleNext();
      }, FIRST_PROBE_DELAYS_MS[checks++] ?? PROBE_INTERVAL_MS);
    };
    scheduleNext();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [online]);

  return children;
}
