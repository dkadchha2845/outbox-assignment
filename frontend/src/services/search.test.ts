import { describe, expect, it } from 'vitest';
import { instantOn } from './search';

// The test environment's time zone is UTC (vite.config.ts).
describe('a day from the filter, as an instant', () => {
  it('is the first millisecond of that day for the start of a range', () => {
    expect(instantOn('2026-10-07', '00:00:00')).toBe('2026-10-07T00:00:00.000Z');
  });

  it('is the last millisecond of that day for the end of a range, so that the day is included', () => {
    expect(instantOn('2026-10-07', '23:59:59.999')).toBe('2026-10-07T23:59:59.999Z');
  });

  it('is in the form the API requires: ISO 8601 with a zone', () => {
    expect(instantOn('2026-02-28', '00:00:00')).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
    );
  });

  it.each([
    undefined,
    '',
    'tomorrow',
    '2026-10-07T10:00:00Z',
    '07/10/2026',
    '2026-13-45',
    '2026-1-7',
  ])('is nothing for %j, which is then not sent, not sent as it is', (value) => {
    expect(instantOn(value, '00:00:00')).toBeUndefined();
    expect(instantOn(value, '23:59:59.999')).toBeUndefined();
  });
});
