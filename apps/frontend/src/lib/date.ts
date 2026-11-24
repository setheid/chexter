import { localDay, mondayOf } from "@todo-app/shared";

/** Local-time Monday of the week containing `date`, as a YYYY-MM-DD string. */
export function startOfWeekIso(date = new Date()): string {
  return mondayOf(localDay(date));
}
