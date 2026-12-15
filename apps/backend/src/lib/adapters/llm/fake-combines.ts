/**
 * The fake model's suggested combines (Phase 6 T7): items whose keys come to
 * the same words once a small table has had its say. Receipt abbreviations
 * are spelled out ("chix" is chicken, "bnls" goes), an invented brand left in
 * a name is dropped ("Example Farms"), every word is made singular, and word
 * order doesn't count. In each group the item kept is the first whose own key
 * needs none of that, else the most bought; the rest fold into it. A pair the
 * request says isn't the same is left out, as the prompt asks.
 */
import type { LlmRequest } from "./client";

/** Receipt abbreviations, and words a plain name leaves out (null). */
const FAKE_ABBREVIATIONS: Readonly<Record<string, string | null>> = {
  chix: "chicken",
  chkn: "chicken",
  brst: "breast",
  bnl: null,
  bnls: null,
  boneless: null,
  skinless: null,
  grnd: "ground",
  grn: "green",
  pnut: "peanut",
  org: null,
};

/** Invented brands, as the fake receipt's "Example Farms". */
const FAKE_BRANDS = ["example farms", "example"];

function singular(word: string): string {
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("oes")) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** A key as plain sorted words, before and after the table. */
function fakeWords(key: string): { own: string; plain: string } {
  let text = key.toLowerCase();
  const own = text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(singular)
    .sort()
    .join(" ");
  const brand = FAKE_BRANDS.find((name) => text.startsWith(`${name} `));
  if (brand) text = text.slice(brand.length + 1);
  const plain = text
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((word) => {
      const spelled = Object.hasOwn(FAKE_ABBREVIATIONS, word) ? FAKE_ABBREVIATIONS[word] : word;
      return spelled === null ? [] : [singular(spelled)];
    })
    .sort()
    .join(" ");
  return { own, plain };
}

type PromptItem = { key: string };

/** The items and the pairs marked Not the same, from the prompt's two lines of JSON. */
function readPrompt(request: LlmRequest<unknown>): { items: PromptItem[]; notSame: [string, string][] } {
  const text = request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const lists = text
    .split("\n")
    .filter((line) => line.startsWith("["))
    .map((line) => JSON.parse(line) as unknown[]);
  return { items: (lists[0] ?? []) as PromptItem[], notSame: (lists[1] ?? []) as [string, string][] };
}

export function fakeCombines(request: LlmRequest<unknown>): { pairs: { from: string; into: string }[] } {
  const { items, notSame } = readPrompt(request);
  const marked = new Set(notSame.flatMap(([a, b]) => [`${a}\n${b}`, `${b}\n${a}`]));
  const groups = new Map<string, { key: string; own: string }[]>();
  for (const { key } of items) {
    const { own, plain } = fakeWords(key);
    if (!plain) continue;
    groups.set(plain, [...(groups.get(plain) ?? []), { key, own }]);
  }
  const pairs: { from: string; into: string }[] = [];
  for (const [plain, group] of groups) {
    if (group.length < 2) continue;
    const into = (group.find((item) => item.own === plain) ?? group[0]).key;
    for (const { key } of group) {
      if (key !== into && !marked.has(`${key}\n${into}`)) pairs.push({ from: key, into });
    }
  }
  return { pairs };
}
