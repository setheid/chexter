import { useEffect } from "react";

const APP_NAME = "Todo App";

/**
 * SC 2.4.2: the tab names the page. A null name leaves the title alone, for a
 * moment with no page yet (the session check) or when a child component names
 * its own screens.
 */
export function usePageTitle(name: string | null) {
  useEffect(() => {
    if (name !== null) {
      document.title = `${name} · ${APP_NAME}`;
    }
  }, [name]);
}
