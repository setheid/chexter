/**
 * Every string the app takes from Kroger's own vocabulary, in one file
 * (Phase 5 open question 7): taxonomy strings only, never products, prices or
 * stores. To back out of committing them, move this file out of the repo and
 * point `kroger-vocabulary.test.ts` at invented tables.
 *
 * Tests and the fake catalog use invented strings; only the test of this
 * file's own tables reads these.
 */

/**
 * The chain codes the Locations API returns (`chain`), as T1's survey found
 * them on 2026-12-02, with the banners their store names start with
 * ("<Banner> - <store>"). `krogerCart: false` marks a chain whose stores
 * can't use a Kroger cart, so they're never offered (open question 8).
 *
 * Used only to decide which stores can be chosen (`isChoosableKrogerChain` in
 * stores.ts) and to check `KROGER_STORE_NAMES`. Store names are always shown
 * as Kroger returns them, never through this table. A chain not listed here
 * can be chosen: a banner Kroger adds later shouldn't lock its shoppers out.
 */
export const KROGER_CHAINS: Readonly<Record<string, { banners: readonly string[]; krogerCart: boolean }>> = {
  KROGER: { banners: ["Kroger"], krogerCart: true },
  HART: { banners: ["Harris Teeter"], krogerCart: false },
  QFC: { banners: ["Quality Food Center"], krogerCart: true },
  DILLONS: { banners: ["Dillons", "Dillons Marketplace"], krogerCart: true },
  FRYS: { banners: ["Fry's Food And Drug", "Fry's Mercado"], krogerCart: true },
  KINGSOOPERS: { banners: ["King Soopers"], krogerCart: true },
  MARIANOS: { banners: ["Marianos"], krogerCart: true },
  SMITHS: { banners: ["Smith's", "Smith's Express", "Smith's Marketplace"], krogerCart: true },
  BAKERS: { banners: ["Baker's"], krogerCart: true },
  FRED: { banners: ["Fred Meyer"], krogerCart: true },
  "PICK N SAVE": { banners: ["Pick n Save"], krogerCart: true },
  FOOD4LESS: { banners: ["Food 4 Less"], krogerCart: true },
  CITYMARKET: { banners: ["City Market"], krogerCart: true },
  RALPHS: { banners: ["Ralphs", "Ralphs Fresh Fare"], krogerCart: true },
  "METRO MARKET": { banners: ["Metro Market"], krogerCart: true },
  GERBES: { banners: ["Gerbes"], krogerCart: true },
};
