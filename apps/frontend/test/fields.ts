import { screen } from "@testing-library/react";
import { expect } from "vitest";

/**
 * Every form control on the page has an accessible name: each textbox,
 * combobox, checkbox and spinbutton, plus the controls with no role at all
 * (a date or password input). A placeholder isn't a name, and Testing
 * Library, like a screen reader, doesn't count it as one.
 */
export function expectEveryFieldNamed(): void {
  const byRole = ["textbox", "combobox", "checkbox", "spinbutton"].flatMap((role) => screen.queryAllByRole(role));
  const controls = new Set([...byRole, ...document.body.querySelectorAll("input, select, textarea")]);
  expect(controls.size).toBeGreaterThan(0);
  for (const control of controls) {
    expect(control, control.outerHTML).toHaveAccessibleName();
  }
}
