export type View = "priorities" | "bucket" | "due-date" | "meal-planning" | "invites";

/** Each view's name: on its nav button, as its page heading and in the tab title. A bucket uses its own name. */
export const VIEW_LABELS: Record<Exclude<View, "bucket">, string> = {
  priorities: "Priorities",
  "due-date": "Due date",
  "meal-planning": "Meal planning",
  invites: "Invites",
};
