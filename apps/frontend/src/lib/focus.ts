/** What can take focus: enabled form controls, links, and anything with a tabindex (a page title's -1 included). */
const FOCUSABLE = "button, input, select, textarea, a[href], [tabindex]";

function canTakeFocus(element: Element, skip: Element | undefined): element is HTMLElement {
  return (
    element instanceof HTMLElement &&
    element.matches(FOCUSABLE) &&
    !element.matches(":disabled") &&
    !(skip && skip.contains(element)) &&
    // Not shown, so focus() would do nothing.
    element.closest("dialog:not([open]), [hidden], [inert]") === null
  );
}

/**
 * Focuses `target` if it can take focus. If it can't (disabled, say), focuses
 * the first element that can in its nearest container that has one: the same
 * card, form or dialog if possible, else the same sidebar or page, ending
 * with the page title. A keyboard user stays about where they were rather
 * than being dropped on <body>. Nothing inside `skip` gets it (an element on
 * its way out). Returns whether something took focus.
 */
export function focusNearest(target: Element, skip?: Element): boolean {
  for (let container: Element | null = target; container; container = container.parentElement) {
    for (const candidate of [...container.querySelectorAll(FOCUSABLE), container]) {
      if (canTakeFocus(candidate, skip)) {
        candidate.focus();
        if (document.activeElement === candidate) {
          return true;
        }
      }
    }
  }
  return false;
}
