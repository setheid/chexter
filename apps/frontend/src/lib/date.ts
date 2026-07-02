/** Local-time Monday of the week containing `date`, as a YYYY-MM-DD string. */
export function startOfWeekIso(date = new Date()): string {
  const local = new Date(date);
  const distanceFromMonday = (local.getDay() + 6) % 7;
  local.setDate(local.getDate() - distanceFromMonday);
  const year = local.getFullYear();
  const month = String(local.getMonth() + 1).padStart(2, "0");
  const day = String(local.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
