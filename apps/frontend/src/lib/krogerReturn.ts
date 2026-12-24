/**
 * Coming back from Kroger's sign-in (Phase 7 T7). The server's callback
 * redirects to `/?kroger=<outcome>&return=<where>`.
 *
 * In the entry chunk, so the names are written out here rather than taken
 * from `@todo-app/shared/kroger-connection`, which would bring its schemas
 * along; krogerReturn.test.ts checks the two agree.
 */

export type KrogerReturn = {
  /** The screen the sign-in was started from. */
  view: "cart" | "preferences";
  message: string;
  /** It didn't work, though the user meant it to: said in the error banner, not only announced. */
  failed: boolean;
};

/**
 * The sign-in the page was opened by, once: the parameters are taken off the
 * address, so a reload or a bookmark doesn't say it again. Null on any other
 * load. Call it before React renders, as `takeInviteTokenFromLocation` is.
 */
export function takeKrogerReturnFromLocation(): KrogerReturn | null {
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams(search);
  const outcome = params.get("kroger");
  if (outcome === null) return null;
  const view = params.get("return") === "cart" ? "cart" : "preferences";
  params.delete("kroger");
  params.delete("return");
  const rest = params.toString();
  window.history.replaceState(window.history.state, "", `${pathname}${rest ? `?${rest}` : ""}${hash}`);
  if (outcome === "linked") return { view, message: "Kroger connected.", failed: false };
  if (outcome === "declined") return { view, message: "You didn't connect Kroger.", failed: false };
  return { view, message: "Kroger couldn't be connected. Try again.", failed: true };
}
