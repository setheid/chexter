/**
 * Following the user's item merges (`itemSettings.mergeInto`, Phase 4 T7).
 * The server counts purchases under the key this walk ends at, and the
 * client saves an item's store under it (T13), so both run this one walk.
 *
 * Plain functions, in the package index: the entry chunk keeps only what a
 * screen calls.
 */

type MergeSetting = { mergeInto?: string | null } | null | undefined;

/** How far a walk follows a chain of merges. Saves keep them one hop; this bounds a chain left behind. */
export const MAX_MERGE_HOPS = 4;

/** The item a setting merges into, or null when it merges into none. */
export function mergeTargetOf(setting: MergeSetting): string | null {
  const target = setting?.mergeInto;
  return typeof target === "string" && target !== "" ? target : null;
}

/**
 * The walk from `itemKey` to the item its purchases count under: yields each
 * key whose setting it needs, is sent that setting (or nothing), and returns
 * the key it ends at. Saves keep merges one hop, but two saves at once, or one
 * that didn't finish, can leave a chain: it is followed up to MAX_MERGE_HOPS,
 * and stops before an item it has seen, so a cycle resolves to the same item
 * every time. A generator, so the server can look each setting up in the
 * database and the client in memory.
 */
export function* walkMerges(itemKey: string): Generator<string, string, MergeSetting> {
  const seen = new Set([itemKey]);
  let key = itemKey;
  for (let hop = 0; hop < MAX_MERGE_HOPS; hop += 1) {
    const target = mergeTargetOf(yield key);
    if (!target || seen.has(target)) break;
    seen.add(target);
    key = target;
  }
  return key;
}

/** `walkMerges` over settings already in memory. */
export function followMerges(itemKey: string, settingOf: (key: string) => MergeSetting): string {
  const walk = walkMerges(itemKey);
  let step = walk.next();
  while (!step.done) step = walk.next(settingOf(step.value));
  return step.value;
}
