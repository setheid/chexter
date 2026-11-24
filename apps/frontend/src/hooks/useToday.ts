import { useEffect, useState } from "react";

import { localDay, type Day } from "@todo-app/shared";

/** Milliseconds from `now` until the next local midnight. */
export function msUntilLocalMidnight(now: Date): number {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return midnight.getTime() - now.getTime();
}

/**
 * Today's local calendar date, which changes when local midnight passes while
 * the app is open. A backgrounded page's timers can be held past midnight, so
 * it also checks again whenever the page comes back into view.
 */
export function useToday(): Day {
  const [today, setToday] = useState(() => localDay());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    function check() {
      clearTimeout(timer);
      const now = new Date();
      setToday(localDay(now));
      // A second past midnight, so a timer that fires a little early still lands on the new day.
      timer = setTimeout(check, msUntilLocalMidnight(now) + 1000);
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        check();
      }
    }

    check();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return today;
}
