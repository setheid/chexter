import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { KNOWN_VIOLATIONS } from "./known-violations";

/** WCAG 2.0, 2.1 and 2.2 at A and AA, plus axe's best practices. */
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];

type AxeViolation = Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"][number];

/** axe's selector for a node: one entry per frame/shadow root, joined. */
function nodeTarget(node: AxeViolation["nodes"][number]): string {
  return node.target.map((part) => (Array.isArray(part) ? part.join(" ") : part)).join(" ");
}

/** One line for a failing element: rule, impact, selector, and axe's message. */
function describe(violation: AxeViolation, node: AxeViolation["nodes"][number]): string {
  const messages = [...node.any, ...node.all, ...node.none].map((check) => check.message);
  const detail = messages.length > 0 ? messages.join("; ") : violation.help;
  return `${violation.id} (${violation.impact ?? "n/a"}) ${nodeTarget(node)}: ${detail}`;
}

/** Everything a pointer can activate. */
const TARGETS = "button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=checkbox]";

/** SC 2.5.8 Target Size (Minimum), in CSS pixels. */
export const MIN_TARGET = 24;

/**
 * Fails on any rendered control smaller than 24×24 (SC 2.5.8). axe's
 * `target-size` rule only flags a small target that also lacks spacing; this
 * holds every control to the size itself. Exempt, as the SC allows: a link
 * inline in a sentence, and an input whose wrapping <label> is the target
 * (clicking the label activates it). Visually hidden elements (1×1) are
 * skipped.
 */
export async function expectTargetSizes(page: Page, state: string): Promise<void> {
  const undersized = await page.locator(TARGETS).evaluateAll((elements, min) => {
    const found: string[] = [];
    for (const element of elements) {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") continue;
      // A link inside a sentence: inline, with text of its own beside it.
      if (
        element.tagName === "A" &&
        style.display === "inline" &&
        [...(element.parentElement?.childNodes ?? [])].some(
          (node) => node !== element && node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        )
      ) {
        continue;
      }

      const target = element.tagName === "INPUT" ? (element.closest("label") ?? element) : element;
      const { width, height } = target.getBoundingClientRect();
      // Not rendered, or visually hidden (.sr-only).
      if (width <= 1 && height <= 1) continue;
      if (width + 0.01 >= min && height + 0.01 >= min) continue;

      const name =
        element.getAttribute("aria-label") ||
        element.textContent?.trim().slice(0, 40) ||
        element.getAttribute("placeholder") ||
        "";
      found.push(`<${element.tagName.toLowerCase()} class="${element.className}"> "${name}": ${width}×${height}`);
    }
    return found;
  }, MIN_TARGET);

  expect.soft(undersized, `Targets under ${MIN_TARGET}×${MIN_TARGET}px on "${state}"`).toEqual([]);
}

/**
 * Runs axe over the whole page in its current state and fails on any
 * violation that isn't in the known-violations list. An entry covers only the
 * failing elements inside its `within` container, so a listed rule doesn't
 * hide the same rule failing elsewhere on the page. Also fails on an entry
 * that no longer matches anything, so the list can only shrink: delete the
 * entry when its task fixes it.
 *
 * `state` names what's on screen ("priorities populated", "recipe editor");
 * known-violations.ts is keyed by it. The assertions are soft, so one run
 * reports every state's findings rather than stopping at the first.
 */
export async function expectNoA11yViolations(page: Page, state: string): Promise<void> {
  const testInfo = test.info();
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();

  const known = KNOWN_VIOLATIONS.filter(
    (entry) => entry.state === state && (entry.project === undefined || entry.project === testInfo.project.name),
  );
  const failing = results.violations.flatMap((violation) =>
    violation.nodes.map((node) => ({ violation, node, rule: violation.id, target: nodeTarget(node) })),
  );
  // For each failing element, the indexes of the known entries that cover it.
  const coveredBy = await page.evaluate(
    ({ elements, entries }) =>
      elements.map(({ rule, target }) => {
        const element = document.querySelector(target);
        return entries.flatMap((entry, i) => (entry.rule === rule && element?.closest(entry.within) ? [i] : []));
      }),
    {
      elements: failing.map(({ rule, target }) => ({ rule, target })),
      entries: known.map(({ rule, within }) => ({ rule, within })),
    },
  );

  const unexpected = failing.filter((_, i) => coveredBy[i]!.length === 0);
  const used = new Set(coveredBy.flat());
  const fixed = known.filter((_, i) => !used.has(i));

  if (unexpected.length > 0 || fixed.length > 0) {
    await testInfo.attach(`axe-${state}.json`, {
      body: JSON.stringify(results.violations, null, 2),
      contentType: "application/json",
    });
  }

  expect
    .soft(
      unexpected.map(({ violation, node }) => describe(violation, node)),
      `New accessibility violations on "${state}"`,
    )
    .toEqual([]);
  expect
    .soft(
      fixed.map((entry) => `${entry.rule} within ${entry.within} (${entry.task})`),
      `Listed in known-violations.ts for "${state}" but no longer found: delete these entries`,
    )
    .toEqual([]);
}
