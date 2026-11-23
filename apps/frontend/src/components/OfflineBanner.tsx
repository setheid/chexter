import { useConnectivity } from "../hooks/useConnectivity";

/**
 * When the lists on screen came from: the time alone for today, with the
 * weekday for an earlier day (the cache keeps responses up to 24 hours).
 */
export function formatCachedAt(cachedAt: string, now = new Date()): string {
  const date = new Date(cachedAt);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === now.toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { weekday: "long" })} ${time}`;
}

/** The banner's text: with the time the lists are from when it's known. */
export function offlineBannerText(cachedAt: string | null, now = new Date()): string {
  const asOf = cachedAt ? ` Showing your lists as of ${formatCachedAt(cachedAt, now)}.` : "";
  return `You're offline.${asOf} Changes are off until you reconnect.`;
}

/**
 * The offline banner (Phase 3 T6), across the top of the signed-in app while
 * offline: a landmark of its own, between the skip link and the sidebar. Not
 * a live region: `ConnectivityProvider` announces going offline and coming
 * back once each, so nothing is read twice. `inert` while the narrow
 * layout's drawer is open over it.
 */
export function OfflineBanner({ inert = false }: { inert?: boolean }) {
  const { online, cachedAt } = useConnectivity();
  if (online) {
    return null;
  }
  return (
    // A named region, since it sits outside the sidebar and main.
    <section className="offline-banner" aria-label="Offline" inert={inert}>
      <p>{offlineBannerText(cachedAt)}</p>
    </section>
  );
}
