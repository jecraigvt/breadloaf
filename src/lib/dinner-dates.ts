import { parseStayDate, propertyToday } from "./stay-dates";

export function dinnerCutoffDate(now = new Date()): Date {
  return parseStayDate(propertyToday(now));
}

export function normalizeDinnerDate(value: unknown): Date {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Valid dinner date required");
  }
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    parseStayDate(trimmed);
    return new Date(`${trimmed}T18:00:00.000Z`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("Valid dinner date required");
  }
  const key = parsed.toISOString().slice(0, 10);
  return new Date(`${key}T18:00:00.000Z`);
}
