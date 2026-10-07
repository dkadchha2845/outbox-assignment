/**
 * The times the "Send Later" popover offers, and the conversions its
 * date-time field needs. Everything here is in the user's own time zone:
 * "Tomorrow, 10:00 AM" means ten o'clock where they are.
 */
export interface SendLaterPreset {
  label: string;
  at: Date;
}

function tomorrow(now: Date): Date {
  const date = new Date(now);
  // Through the calendar, not by adding 24 hours: a day is 23 or 25 hours long twice a year.
  date.setDate(date.getDate() + 1);
  return date;
}

function tomorrowAt(now: Date, hours: number): Date {
  const date = tomorrow(now);
  date.setHours(hours, 0, 0, 0);
  return date;
}

/** The Figma's four presets. "Tomorrow" on its own is this time tomorrow, to the minute. */
export function sendLaterPresets(now: Date): SendLaterPreset[] {
  const sameTime = tomorrow(now);
  sameTime.setSeconds(0, 0);

  return [
    { label: 'Tomorrow', at: sameTime },
    { label: 'Tomorrow, 10:00 AM', at: tomorrowAt(now, 10) },
    { label: 'Tomorrow, 11:00 AM', at: tomorrowAt(now, 11) },
    { label: 'Tomorrow, 3:00 PM', at: tomorrowAt(now, 15) },
  ];
}

const two = (value: number): string => String(value).padStart(2, '0');

/** A date as an `<input type="datetime-local">` holds it: `2026-10-08T10:00`, local time. */
export function toLocalInputValue(date: Date): string {
  return (
    `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}` +
    `T${two(date.getHours())}:${two(date.getMinutes())}`
  );
}

/** The other way. Null for an empty or half-filled field. */
export function fromLocalInputValue(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const [year, month, day, hours, minutes] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(year, month - 1, day, hours, minutes, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}
