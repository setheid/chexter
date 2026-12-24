import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  emptyProfile,
  PRODUCT_TYPE_RULES_MAX,
  type Profile,
  type ProductTypeRule,
  type UpdateProfileRequest,
} from "@todo-app/shared/profile";

import { LiveAnnouncer } from "../src/components/LiveAnnouncer";
import PreferencesView from "../src/components/PreferencesView";
import * as profileApi from "../src/lib/profileApi";
import { expectEveryFieldNamed } from "./fields";
import { goOffline, goOnline } from "./offline";

vi.mock("../src/lib/profileApi", () => ({ getProfile: vi.fn(), updateProfile: vi.fn() }));
const mocked = vi.mocked(profileApi);

const pasta: ProductTypeRule = {
  productTypeKey: "pasta",
  require: ["glutenFree"],
  preferTags: [],
  preferBrands: [],
  avoidTags: [],
  avoidBrands: ["Kraft"],
  qualityTier: null,
};

function profileWith(fields: Partial<Profile> = {}): Profile {
  return { ...emptyProfile(), ...fields };
}

async function renderView(profile: Profile = profileWith()) {
  mocked.getProfile.mockResolvedValue(profile);
  // The server answers with what it was sent, as the real one does for valid input.
  mocked.updateProfile.mockImplementation((changes) => Promise.resolve({ ...profile, ...changes } as Profile));
  const onError = vi.fn();
  const user = userEvent.setup();
  render(
    <LiveAnnouncer>
      <PreferencesView
        onError={onError}
        krogerEnabled={false}
        krogerCartEnabled={false}
        llmEnabled={false}
        krogerOptOut={null}
        onKrogerOptOutChange={vi.fn()}
      />
    </LiveAnnouncer>,
  );
  await screen.findByRole("heading", { name: "Shopping defaults" });
  return { user, onError };
}

async function expectAnnounced(text: string) {
  await waitFor(() => expect(screen.getByTestId("announcer")).toHaveTextContent(text));
}

beforeEach(() => {
  vi.clearAllMocks();
});

const rule = (productTypeKey: string, fields: Partial<ProductTypeRule> = {}): ProductTypeRule => ({
  ...pasta,
  productTypeKey,
  require: ["organic"],
  avoidBrands: [],
  ...fields,
});

/**
 * A slow server: each save waits for `answer()`, then saves what it was sent
 * over what it has, as the real one does. Returns the calls in order.
 */
function slowServer(start: Profile) {
  let stored = start;
  const waiting: Array<() => void> = [];
  mocked.updateProfile.mockImplementation(
    (changes: UpdateProfileRequest) =>
      new Promise<Profile>((resolve) => {
        waiting.push(() => {
          stored = { ...stored, ...changes } as Profile;
          resolve(stored);
        });
      }),
  );
  return {
    /** Answers the oldest save still waiting. */
    answer: async () => {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      waiting.shift()!();
    },
    sent: () =>
      mocked.updateProfile.mock.calls.map(([changes]) => changes.productTypeRules?.map((r) => r.productTypeKey)),
  };
}

describe("PreferencesView", () => {
  it("shows each rule in plain language, with its own Edit and Remove", async () => {
    await renderView(profileWith({ productTypeRules: [pasta] }));

    const item = screen.getByRole("listitem");
    expect(item).toHaveTextContent("Pasta: always gluten-free · never auto-pick Kraft");
    expect(within(item).getByRole("button", { name: "Edit the rule for Pasta" })).toBeEnabled();
    expect(within(item).getByRole("button", { name: "Remove the rule for Pasta" })).toBeEnabled();
  });

  it("says when there are no rules", async () => {
    await renderView();

    expect(screen.getByText(/No rules yet/)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("saves the shopping defaults and announces it", async () => {
    const { user } = await renderView(profileWith({ servingsDefault: 2 }));
    expect(screen.getByRole("spinbutton", { name: "Default servings" })).toHaveValue(2);
    expect(screen.getByRole("radio", { name: "No preference" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Store brand" }));
    await user.type(screen.getByRole("spinbutton", { name: "Weeknight time budget (minutes)" }), "45");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(mocked.updateProfile).toHaveBeenCalledWith({
      defaultQualityTier: "storeBrand",
      servingsDefault: 2,
      weeknightTimeBudgetMinutes: 45,
    });
    await expectAnnounced("Preferences saved");
  });

  it("says what's wrong with a default, on its field", async () => {
    const { user } = await renderView();
    const servings = screen.getByRole("spinbutton", { name: "Default servings" });
    await user.type(servings, "40");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(servings).toHaveFocus();
    expect(servings).toHaveAccessibleDescription("Enter a whole number from 1 to 20");
    expect(mocked.updateProfile).not.toHaveBeenCalled();
  });

  it("adds a rule, sending the whole list, and shows it in plain language", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add a rule" });
    expectEveryFieldNamed();

    await user.type(within(dialog).getByRole("combobox", { name: "Product type" }), "Pastas");
    await user.click(
      within(within(dialog).getByRole("group", { name: "Always" })).getByRole("checkbox", { name: "gluten-free" }),
    );
    await user.type(within(dialog).getByRole("textbox", { name: "Brands to avoid" }), "Kraft, kraft");
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));

    expect(mocked.updateProfile).toHaveBeenCalledWith({
      productTypeRules: [
        {
          productTypeKey: "Pastas",
          require: ["glutenFree"],
          preferTags: [],
          preferBrands: [],
          avoidTags: [],
          avoidBrands: ["Kraft", "kraft"],
          qualityTier: null,
        },
      ],
    });
    await expectAnnounced("Rule for Pasta saved");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("asks a rule to do something, and to name a type", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add a rule" });
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));

    const type = within(dialog).getByRole("combobox", { name: "Product type" });
    expect(type).toHaveFocus();
    expect(type).toHaveAccessibleDescription(/Name a product type/);
    expect(within(dialog).getByText("Choose at least one thing for this rule to do")).toBeInTheDocument();
    expect(mocked.updateProfile).not.toHaveBeenCalled();
  });

  it("puts a conflict on the field it names", async () => {
    const { user } = await renderView();
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add a rule" });
    await user.type(within(dialog).getByRole("combobox", { name: "Product type" }), "Cheese");
    await user.click(
      within(within(dialog).getByRole("group", { name: "Always" })).getByRole("checkbox", { name: "organic" }),
    );
    const avoid = within(dialog).getByRole("group", { name: "Avoid" });
    await user.click(within(avoid).getByRole("checkbox", { name: "organic" }));
    await user.type(within(dialog).getByRole("textbox", { name: "Brands to prefer" }), "Kraft");
    await user.type(within(dialog).getByRole("textbox", { name: "Brands to avoid" }), "KRAFT");
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));

    expect(avoid).toHaveFocus();
    expect(avoid).toHaveAccessibleDescription("Organic can't be both wanted and avoided");
    expect(within(dialog).getByRole("textbox", { name: "Brands to avoid" })).toHaveAccessibleDescription(
      /KRAFT can't be both preferred and avoided/,
    );
  });

  it("refuses a second rule for a type, and hides the quality tier for all products", async () => {
    const { user } = await renderView(profileWith({ productTypeRules: [pasta] }));
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add a rule" });
    const type = within(dialog).getByRole("combobox", { name: "Product type" });
    expect(within(dialog).getByRole("combobox", { name: "Quality tier for this type" })).toBeInTheDocument();
    await user.type(type, "pasta");
    await user.click(
      within(within(dialog).getByRole("group", { name: "Prefer" })).getByRole("checkbox", { name: "organic" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    expect(type).toHaveAccessibleDescription(/There's already a rule for this product type/);

    await user.clear(type);
    await user.type(type, "All products");
    expect(within(dialog).queryByRole("combobox", { name: "Quality tier for this type" })).not.toBeInTheDocument();
  });

  it("edits a rule in place, and removes one", async () => {
    const { user } = await renderView(profileWith({ productTypeRules: [pasta] }));
    await user.click(screen.getByRole("button", { name: "Edit the rule for Pasta" }));
    const dialog = screen.getByRole("dialog", { name: "Edit a rule" });
    expect(within(dialog).getByRole("combobox", { name: "Product type" })).toHaveValue("Pasta");
    expect(within(dialog).getByRole("textbox", { name: "Brands to avoid" })).toHaveValue("Kraft");
    await user.selectOptions(
      within(dialog).getByRole("combobox", { name: "Quality tier for this type" }),
      "Name brand",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));

    expect(mocked.updateProfile).toHaveBeenLastCalledWith({
      productTypeRules: [expect.objectContaining({ productTypeKey: "Pasta", qualityTier: "nameBrand" })],
    });

    await user.click(screen.getByRole("button", { name: "Remove the rule for Pasta" }));
    expect(mocked.updateProfile).toHaveBeenLastCalledWith({ productTypeRules: [] });
    await expectAnnounced("Rule for Pasta removed");
    expect(screen.getByRole("button", { name: "Add a rule" })).toHaveFocus();
  });

  it("shows the profile offline with every control off", async () => {
    await renderView(profileWith({ productTypeRules: [pasta] }));
    goOffline();

    const controls = [
      ...screen.getAllByRole("button"),
      ...screen.getAllByRole("radio"),
      ...screen.getAllByRole("spinbutton"),
    ];
    for (const control of controls) {
      expect(control, control.outerHTML.slice(0, 80)).toBeDisabled();
    }
    expect(screen.getByRole("listitem")).toHaveTextContent("Pasta: always gluten-free");
  });

  it("reports a profile that can't load", async () => {
    mocked.getProfile.mockRejectedValue(new Error("Server is down"));
    const onError = vi.fn();
    render(
      <LiveAnnouncer>
        <PreferencesView
          onError={onError}
          krogerEnabled={false}
          krogerCartEnabled={false}
          llmEnabled={false}
          krogerOptOut={null}
          onKrogerOptOutChange={vi.fn()}
        />
      </LiveAnnouncer>,
    );

    expect(await screen.findByText("Your preferences couldn't load.")).toBeInTheDocument();
    expect(onError).toHaveBeenCalledWith("Server is down");
  });

  it("builds each save on the last one, so two quick removes both stick", async () => {
    const start = profileWith({ productTypeRules: [rule("bread"), rule("rice"), rule("milk")] });
    const { user } = await renderView(start);
    const server = slowServer(start);

    await user.click(screen.getByRole("button", { name: "Remove the rule for Bread" }));
    await user.click(screen.getByRole("button", { name: "Remove the rule for Rice" }));
    await server.answer();
    await server.answer();

    expect(server.sent()).toEqual([["rice", "milk"], ["milk"]]);
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1));
    expect(screen.getByRole("listitem")).toHaveTextContent("Milk");
  });

  it("finds the edited rule by its type, not its place, when a remove lands first", async () => {
    const start = profileWith({ productTypeRules: [rule("bread"), rule("rice"), rule("milk")] });
    const { user } = await renderView(start);
    const server = slowServer(start);

    await user.click(screen.getByRole("button", { name: "Remove the rule for Bread" }));
    await user.click(screen.getByRole("button", { name: "Edit the rule for Rice" }));
    const dialog = screen.getByRole("dialog", { name: "Edit a rule" });
    await user.click(
      within(within(dialog).getByRole("group", { name: "Always" })).getByRole("checkbox", { name: "gluten-free" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));
    await server.answer();
    await server.answer();

    expect(server.sent()).toEqual([
      ["rice", "milk"],
      ["Rice", "milk"],
    ]);
    expect(mocked.updateProfile).toHaveBeenLastCalledWith({
      productTypeRules: [expect.objectContaining({ require: ["organic", "glutenFree"] }), rule("milk")],
    });
  });

  it("keeps a later opening open when an earlier one's save lands", async () => {
    const start = profileWith({ productTypeRules: [rule("bread"), rule("rice")] });
    const { user } = await renderView(start);
    const server = slowServer(start);

    await user.click(screen.getByRole("button", { name: "Edit the rule for Bread" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Edit the rule for Rice" }));
    const rice = screen.getByRole("dialog", { name: "Edit a rule" });
    expect(within(rice).getByRole("combobox", { name: "Product type" })).toHaveValue("Rice");
    // Each opening is its own: this one isn't saving.
    expect(within(rice).getByRole("button", { name: "Save rule" })).toBeEnabled();

    await server.answer();
    await expectAnnounced("Rule for Bread saved");
    expect(screen.getByRole("dialog", { name: "Edit a rule" })).toBe(rice);
  });

  it("says so when the list is full, instead of doing nothing", async () => {
    const full = Array.from({ length: PRODUCT_TYPE_RULES_MAX }, (_, index) => rule(`type ${index}`));
    const { user } = await renderView(profileWith({ productTypeRules: full }));
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    const dialog = screen.getByRole("dialog", { name: "Add a rule" });
    await user.type(within(dialog).getByRole("combobox", { name: "Product type" }), "Bread");
    await user.click(
      within(within(dialog).getByRole("group", { name: "Always" })).getByRole("checkbox", { name: "organic" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save rule" }));

    const message = within(dialog).getByText("You can have up to 100 rules. Remove one to add another.");
    expect(message).toHaveFocus();
    expect(mocked.updateProfile).not.toHaveBeenCalled();
  });

  it("puts a type clash on this rule's type even when the other rule comes later", async () => {
    const { user } = await renderView(profileWith({ productTypeRules: [rule("rice"), rule("bread")] }));
    await user.click(screen.getByRole("button", { name: "Edit the rule for Rice" }));
    const type = screen.getByRole("combobox", { name: "Product type" });
    await user.clear(type);
    await user.type(type, "Bread");
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    expect(type).toHaveFocus();
    expect(type).toHaveAccessibleDescription(/There's already a rule for this product type/);
  });

  it("names the other rule when it's that one that can't be saved", async () => {
    const broken = rule("rice", { require: ["organic"], avoidTags: ["organic"] });
    const { user } = await renderView(profileWith({ productTypeRules: [broken, rule("bread")] }));
    await user.click(screen.getByRole("button", { name: "Edit the rule for Bread" }));
    await user.click(screen.getByRole("button", { name: "Save rule" }));

    expect(screen.getByText(/^The rule for Rice needs fixing first: /)).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "Product type" })).not.toHaveAccessibleDescription(/already/);
    expect(mocked.updateProfile).not.toHaveBeenCalled();
  });

  it("refuses text a number field can't read, instead of clearing the setting", async () => {
    const { user } = await renderView(profileWith({ servingsDefault: 4 }));
    const servings = screen.getByRole("spinbutton", { name: "Default servings" });
    // What a browser does with "4a": the value reads empty, and validity says why.
    await user.clear(servings);
    Object.defineProperty(servings, "validity", { configurable: true, value: { badInput: true } });
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(servings).toHaveFocus();
    expect(servings).toHaveAccessibleDescription("Enter a whole number from 1 to 20");
    expect(mocked.updateProfile).not.toHaveBeenCalled();
  });

  it("loads again when the connection comes back, or on Try again", async () => {
    mocked.getProfile.mockRejectedValue(new Error("You're offline"));
    const onError = vi.fn();
    const user = userEvent.setup();
    render(
      <LiveAnnouncer>
        <PreferencesView
          onError={onError}
          krogerEnabled={false}
          krogerCartEnabled={false}
          llmEnabled={false}
          krogerOptOut={null}
          onKrogerOptOutChange={vi.fn()}
        />
      </LiveAnnouncer>,
    );
    expect(await screen.findByText("Your preferences couldn't load.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Your preferences couldn't load.")).toBeInTheDocument();
    expect(mocked.getProfile).toHaveBeenCalledTimes(2);

    mocked.getProfile.mockResolvedValue(profileWith({ productTypeRules: [pasta] }));
    goOffline();
    goOnline();
    expect(await screen.findByRole("heading", { name: "Shopping defaults" })).toBeInTheDocument();
    expect(onError).toHaveBeenLastCalledWith(null);
  });
});
