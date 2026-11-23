import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The narrow layout: at this width and under, the sidebar is a drawer behind
 * the top bar's Menu button, and main fills the screen. styles.css repeats it
 * in its `@media (max-width: 1100px)` blocks.
 */
export const NARROW_LAYOUT_QUERY = "(max-width: 1100px)";

/**
 * The sidebar drawer of the narrow layout. While it's open App makes the rest
 * of the page inert, so focus and a screen reader stay in the drawer. It
 * closes on its Close button, the backdrop, Esc, picking a view or a bucket
 * (App), when the window grows past the breakpoint, where the sidebar is
 * always shown, and when the app shell goes (`shellShown` false: signed out,
 * the session ended, the signup page), so the next shell starts closed.
 *
 * Focus: the drawer's Close button takes it on open (Sidebar). A close that
 * leaves the same page on screen returns it to the Menu button (`returnFocus`);
 * one that opens another page leaves it to App's useFocusOnChange, which moves
 * it to the new page's title. Past the breakpoint the Menu button is hidden
 * and the Close button goes, so focus that was on it moves to the sidebar's
 * current page (`drawerRef`).
 */
export function useNavMenu(shellShown: boolean) {
  const [isOpen, setIsOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const focusAfterClose = useRef<"menu" | "drawer" | null>(null);

  // During render, not in an effect, so the next shell never paints with it open.
  if (!shellShown && isOpen) {
    setIsOpen(false);
  }

  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback((returnFocus: boolean) => {
    focusAfterClose.current = returnFocus ? "menu" : null;
    setIsOpen(false);
  }, []);

  // After the commit that takes `inert` off the top bar: an inert button can't take focus.
  useEffect(() => {
    if (isOpen) {
      return;
    }
    const target = focusAfterClose.current;
    focusAfterClose.current = null;
    if (target === "menu") {
      menuButtonRef.current?.focus();
    } else if (target === "drawer" && (!document.activeElement || document.activeElement === document.body)) {
      const drawer = drawerRef.current;
      (
        drawer?.querySelector<HTMLElement>("[aria-current]") ?? drawer?.querySelector<HTMLElement>("button:enabled")
      )?.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    function closeOnEscape(event: KeyboardEvent) {
      // A dialog over the drawer (Install app's steps) closes on its own Esc,
      // and a form that handles Esc itself (the new bucket) prevents the default.
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      if (event.target instanceof Element && event.target.closest("dialog")) {
        return;
      }
      close(true);
    }
    const narrow = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_LAYOUT_QUERY) : null;
    function closeWhenWide() {
      if (narrow && !narrow.matches) {
        const focusInDrawer = drawerRef.current?.contains(document.activeElement) ?? false;
        close(false);
        if (focusInDrawer) {
          focusAfterClose.current = "drawer";
        }
      }
    }
    document.addEventListener("keydown", closeOnEscape);
    narrow?.addEventListener("change", closeWhenWide);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      narrow?.removeEventListener("change", closeWhenWide);
    };
  }, [isOpen, close]);

  return { isOpen, open, close, menuButtonRef, drawerRef };
}
