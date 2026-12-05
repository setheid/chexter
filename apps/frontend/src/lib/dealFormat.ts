/** How a deal's money and days read (Phase 5 T7). Formatting only. */
import { dayToIso, type Day } from "@todo-app/shared";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** "$3.99". */
export function formatMoney(amount: number): string {
  return money.format(amount);
}

/**
 * "Tue, Dec 8". `day` is the sale's last day in the store's zone, as the
 * server sent it; read at UTC midnight and formatted in UTC, as
 * formatDueLabel does, it shows as that day in any zone.
 */
export function formatSaleEnd(day: Day): string {
  return new Date(dayToIso(day)).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** "10:42 AM", in the user's zone: when Kroger was asked, not when the screen asked. */
export function formatCheckedAt(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
