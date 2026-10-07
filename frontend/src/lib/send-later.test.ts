import { describe, expect, it } from 'vitest';
import { fromLocalInputValue, sendLaterPresets, toLocalInputValue } from './send-later';

// The tests run in UTC (vite.config.ts), so local time is UTC here.
const at = (iso: string) => new Date(iso);
const presetsAt = (now: string) =>
  Object.fromEntries(
    sendLaterPresets(at(now)).map((preset) => [preset.label, preset.at.toISOString()]),
  );

describe('sendLaterPresets', () => {
  it('are the Figma’s four, in its order', () => {
    expect(sendLaterPresets(at('2026-10-07T14:37:42.500Z')).map((preset) => preset.label)).toEqual([
      'Tomorrow',
      'Tomorrow, 10:00 AM',
      'Tomorrow, 11:00 AM',
      'Tomorrow, 3:00 PM',
    ]);
  });

  it('are tomorrow at this time, to the minute, and at ten, eleven, and three', () => {
    expect(presetsAt('2026-10-07T14:37:42.500Z')).toEqual({
      Tomorrow: '2026-10-08T14:37:00.000Z',
      'Tomorrow, 10:00 AM': '2026-10-08T10:00:00.000Z',
      'Tomorrow, 11:00 AM': '2026-10-08T11:00:00.000Z',
      'Tomorrow, 3:00 PM': '2026-10-08T15:00:00.000Z',
    });
  });

  it('cross the end of a month and of a year', () => {
    expect(presetsAt('2026-10-31T23:59:59.000Z')['Tomorrow, 10:00 AM']).toBe(
      '2026-11-01T10:00:00.000Z',
    );
    expect(presetsAt('2026-12-31T08:00:00.000Z').Tomorrow).toBe('2027-01-01T08:00:00.000Z');
    expect(presetsAt('2028-02-28T08:00:00.000Z').Tomorrow).toBe('2028-02-29T08:00:00.000Z');
  });

  it('do not change the date they are given', () => {
    const now = at('2026-10-07T14:37:42.500Z');

    sendLaterPresets(now);

    expect(now.toISOString()).toBe('2026-10-07T14:37:42.500Z');
  });
});

describe('the date-time field’s value', () => {
  it('is written as the field holds it, in local time, with two digits each', () => {
    expect(toLocalInputValue(at('2026-01-05T03:07:59.000Z'))).toBe('2026-01-05T03:07');
    expect(toLocalInputValue(at('2026-12-31T23:59:00.000Z'))).toBe('2026-12-31T23:59');
  });

  it('is read back as the same moment', () => {
    expect(fromLocalInputValue('2026-10-08T10:00')?.toISOString()).toBe('2026-10-08T10:00:00.000Z');
    // Some browsers add seconds.
    expect(fromLocalInputValue('2026-10-08T10:00:30')?.toISOString()).toBe(
      '2026-10-08T10:00:00.000Z',
    );
  });

  it.each(['', '2026-10-08', 'tomorrow', 'T10:00'])('is nothing for %j', (value) => {
    expect(fromLocalInputValue(value)).toBeNull();
  });
});
