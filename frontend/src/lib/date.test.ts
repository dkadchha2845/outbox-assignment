import { describe, expect, it } from 'vitest';
import {
  formatDayTime,
  formatFullDateTime,
  formatMessageDate,
  formatRowTime,
  timeZoneLabel,
  withPlainSpaces,
} from './date';

// Tuesday, 6 October 2026, 09:00 in New York (UTC-4 on that date).
const now = new Date('2026-10-06T13:00:00.000Z');
const NY = { timeZone: 'America/New_York', now };

describe('formatRowTime', () => {
  it('writes a time within the week as the Figma does: weekday, time, seconds', () => {
    expect(formatRowTime('2026-10-06T13:15:12.000Z', NY)).toBe('Tue 9:15:12 AM');
    expect(formatRowTime('2026-10-09T00:15:12.000Z', NY)).toBe('Thu 8:15:12 PM');
  });

  it('does the same for a time a few days in the past', () => {
    expect(formatRowTime('2026-10-03T13:15:12.000Z', NY)).toBe('Sat 9:15:12 AM');
  });

  it('writes the date once a weekday would no longer say which day', () => {
    expect(formatRowTime('2026-10-12T13:00:00.000Z', NY)).toBe('Oct 12, 9:00:00 AM');
    expect(formatRowTime('2026-09-29T13:00:00.000Z', NY)).toBe('Sep 29, 9:00:00 AM');
  });

  it('adds the year when it is not this year', () => {
    expect(formatRowTime('2027-01-04T15:30:00.000Z', NY)).toBe('Jan 4, 2027, 10:30:00 AM');
  });

  it('shows the time in the zone asked for, not in UTC', () => {
    const at = '2026-10-06T20:30:05.000Z';

    expect(formatRowTime(at, { timeZone: 'Asia/Kolkata', now })).toBe('Wed 2:00:05 AM');
    expect(formatRowTime(at, { timeZone: 'UTC', now })).toBe('Tue 8:30:05 PM');
  });

  it('separates the time from AM and PM with an ordinary space, whatever the engine uses', () => {
    // Which space an engine writes depends on its version, so the conversion is tested directly.
    expect(withPlainSpaces('9:15:12\u202fAM')).toBe('9:15:12 AM');
    expect(formatRowTime('2026-10-06T13:15:12.000Z', NY)).not.toMatch(/\u202f/);
  });

  it('does not show "Invalid Date" for a value that is not a date', () => {
    expect(formatRowTime('soon', NY)).toBe('Unknown time');
  });
});

describe('formatFullDateTime', () => {
  it('says everything: weekday, date, year, seconds, and the zone', () => {
    expect(formatFullDateTime('2026-10-06T13:15:12.000Z', NY)).toBe(
      'Tue, Oct 6, 2026, 9:15:12 AM EDT',
    );
  });

  it('does not show "Invalid Date"', () => {
    expect(formatFullDateTime('', NY)).toBe('Unknown time');
  });
});

describe('formatMessageDate', () => {
  it('writes this year as the Figma does', () => {
    expect(formatMessageDate('2026-11-03T15:23:00.000Z', NY)).toBe('Nov 3, 10:23 AM');
  });

  it('adds the year when it is not this year', () => {
    expect(formatMessageDate('2025-11-03T15:23:00.000Z', NY)).toBe('Nov 3, 2025, 10:23 AM');
  });

  it('does not show "Invalid Date"', () => {
    expect(formatMessageDate('x', NY)).toBe('Unknown time');
  });
});

describe('timeZoneLabel', () => {
  it('names the zone and its offset on that date', () => {
    expect(timeZoneLabel({ timeZone: 'Asia/Kolkata', now })).toBe('Asia/Kolkata (GMT+5:30)');
    expect(timeZoneLabel({ timeZone: 'America/New_York', now })).toBe('America/New_York (GMT-4)');
  });

  it("uses the browser's zone when none is given", () => {
    expect(timeZoneLabel({ now })).toContain(new Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('formatDayTime', () => {
  it('writes the day and the time of a chosen moment', () => {
    expect(formatDayTime('2026-10-08T14:00:00.000Z', NY)).toBe('Thu, Oct 8, 10:00 AM');
  });

  it('adds the year when it is not this year', () => {
    expect(formatDayTime('2027-01-04T15:30:00.000Z', NY)).toBe('Mon, Jan 4, 2027, 10:30 AM');
  });

  it('does not show "Invalid Date"', () => {
    expect(formatDayTime('x', NY)).toBe('Unknown time');
  });
});
