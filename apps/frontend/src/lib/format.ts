import { dayToIso, dueDay } from "@todo-app/shared";

export function formatDueLabel(value: string | null): string {
  if (!value) {
    return "No due date";
  }

  // The label is the due day, read the way deriveDueGroup reads it: dueDay of
  // the stored value. Formatted in UTC, that day's UTC midnight shows as that
  // day in any zone; read in local time, it would show the day before west of UTC.
  return new Date(dayToIso(dueDay(value))).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export function formatHeaderDate(now = new Date()): string {
  const weekday = now.toLocaleDateString(undefined, { weekday: "long" }).toUpperCase();
  const month = now.toLocaleDateString(undefined, { month: "long" }).toUpperCase();
  return `${weekday} · ${month} ${now.getDate()}`;
}

export function formatDateTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
