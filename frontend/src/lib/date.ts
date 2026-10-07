/**
 * Every date the application shows is formatted here. The API sends ISO 8601
 * in UTC; the user reads their own time zone.
 *
 * `timeZone` and `now` are parameters so that tests do not depend on the
 * machine they run on or on the day they are run.
 */
export interface DateOptions {
  /** IANA name, for example `Asia/Kolkata`. Defaults to the browser's. */
  timeZone?: string | undefined;
  now?: Date | undefined;
}

const LOCALE = 'en-US';
const DAY_MS = 24 * 60 * 60 * 1000;
const TIME = { hour: 'numeric', minute: '2-digit', second: '2-digit' } as const;

/**
 * Newer engines put a narrow no-break space before AM and PM, older ones a
 * plain space. A plain space reads the same and is the same in every browser.
 */
export const withPlainSpaces = (text: string): string => text.replace(/\u202f/g, ' ');

function format(date: Date, options: Intl.DateTimeFormatOptions, timeZone?: string): string {
  return withPlainSpaces(
    new Intl.DateTimeFormat(LOCALE, { ...options, ...(timeZone ? { timeZone } : {}) }).format(date),
  );
}

const parse = (iso: string): Date | null => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

const yearOf = (date: Date, timeZone?: string): string =>
  format(date, { year: 'numeric' }, timeZone);

/**
 * The time on a row's pill, as the Figma writes it: "Tue 9:15:12 AM". Seconds
 * are shown because emails of one campaign are seconds apart.
 *
 * A weekday says which day only within a week, so anything further away is
 * written with its date ("Oct 20, 9:15:12 AM"), and with its year when that
 * is not this year.
 */
export function formatRowTime(iso: string, { timeZone, now = new Date() }: DateOptions = {}) {
  const date = parse(iso);
  if (!date) return 'Unknown time';

  if (Math.abs(date.getTime() - now.getTime()) < 6 * DAY_MS) {
    return format(date, { weekday: 'short', ...TIME }, timeZone);
  }
  const sameYear = yearOf(date, timeZone) === yearOf(now, timeZone);
  return format(
    date,
    { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }), ...TIME },
    timeZone,
  );
}

/** Everything about a moment, for tooltips and the detail view: "Tue, Oct 6, 2026, 9:15:12 AM GMT+5:30". */
export function formatFullDateTime(iso: string, { timeZone }: DateOptions = {}): string {
  const date = parse(iso);
  if (!date) return 'Unknown time';
  return format(
    date,
    {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      ...TIME,
      timeZoneName: 'short',
    },
    timeZone,
  );
}

/** The date beside a message, as the Figma's detail view writes it: "Nov 3, 10:23 AM". */
export function formatMessageDate(iso: string, { timeZone, now = new Date() }: DateOptions = {}) {
  const date = parse(iso);
  if (!date) return 'Unknown time';
  const sameYear = yearOf(date, timeZone) === yearOf(now, timeZone);
  return format(
    date,
    {
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: 'numeric',
      minute: '2-digit',
    },
    timeZone,
  );
}

/** A day and a time, for a moment that has been chosen: "Thu, Oct 8, 10:00 AM". */
export function formatDayTime(iso: string, { timeZone, now = new Date() }: DateOptions = {}) {
  const date = parse(iso);
  if (!date) return 'Unknown time';
  const sameYear = yearOf(date, timeZone) === yearOf(now, timeZone);
  return format(
    date,
    {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: 'numeric',
      minute: '2-digit',
    },
    timeZone,
  );
}

/** The zone times are shown in, named: "Asia/Kolkata (GMT+5:30)". */
export function timeZoneLabel({ timeZone, now = new Date() }: DateOptions = {}): string {
  const zone = timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const offset =
    new Intl.DateTimeFormat(LOCALE, { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(now)
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  return offset ? `${zone} (${offset})` : zone;
}
