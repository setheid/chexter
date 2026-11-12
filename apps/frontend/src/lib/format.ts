export function formatDueLabel(value: string | null): string {
  if (!value) {
    return "No due date";
  }

  return new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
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
