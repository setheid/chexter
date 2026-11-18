import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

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
 * violation. On failure the full axe report is attached to the test.
 *
 * `state` names what's on screen ("priorities populated", "recipe editor") in
 * the failure message and the attachment's name. The assertion is soft, so
 * one run reports every state's findings rather than stopping at the first.
 */
export async function expectNoA11yViolations(page: Page, state: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();

  if (violations.length > 0) {
    await test.info().attach(`axe-${state}.json`, {
      body: JSON.stringify(violations, null, 2),
      contentType: "application/json",
    });
  }

  expect
    .soft(
      violations.flatMap((violation) => violation.nodes.map((node) => describe(violation, node))),
      `Accessibility violations on "${state}"`,
    )
    .toEqual([]);
}
