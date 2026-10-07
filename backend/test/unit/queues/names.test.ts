import { describe, expect, it } from 'vitest';
import {
  EMAIL_QUEUE,
  emailJobId,
  indexCampaignJobId,
  NOTIFICATIONS_QUEUE,
  rateLimitAlertJobId,
  SEARCH_INDEX_QUEUE,
} from '../../../src/queues/names.js';

const EMAIL = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';
const SENDER = '0192a1b2-0000-7000-8000-0000000000aa';
const WINDOW = 1_791_367_200_000;

describe('job IDs', () => {
  it('are the documented formats', () => {
    // docs/QUEUE_DESIGN.md and the CHECK constraint on emails.bull_job_id.
    expect(emailJobId(EMAIL)).toBe(`email-${EMAIL}`);
    expect(indexCampaignJobId(EMAIL)).toBe(`index-campaign-${EMAIL}`);
    expect(rateLimitAlertJobId(SENDER, WINDOW)).toBe(`rl-alert-${SENDER}-${WINDOW}`);
  });

  it('are the same every time for the same thing, which is what makes a second add a no-op', () => {
    expect(emailJobId(EMAIL)).toBe(emailJobId(EMAIL));
    expect(rateLimitAlertJobId(SENDER, WINDOW)).toBe(rateLimitAlertJobId(SENDER, WINDOW));
  });

  it('differ for different emails, senders, and windows', () => {
    const other = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5c';

    expect(emailJobId(other)).not.toBe(emailJobId(EMAIL));
    expect(rateLimitAlertJobId(other, WINDOW)).not.toBe(rateLimitAlertJobId(SENDER, WINDOW));
    expect(rateLimitAlertJobId(SENDER, WINDOW + 3_600_000)).not.toBe(
      rateLimitAlertJobId(SENDER, WINDOW),
    );
  });

  it('never contain a colon, which BullMQ refuses in a custom job ID', () => {
    for (const id of [
      emailJobId(EMAIL),
      indexCampaignJobId(EMAIL),
      rateLimitAlertJobId(SENDER, WINDOW),
    ]) {
      expect(id).not.toContain(':');
    }
  });

  it('cannot be taken for one another', () => {
    // An email's job and its campaign's index job share an ID space per queue,
    // not across queues; the prefixes keep a reader of Redis from confusing them.
    expect(emailJobId(EMAIL).startsWith('email-')).toBe(true);
    expect(indexCampaignJobId(EMAIL).startsWith('index-campaign-')).toBe(true);
    expect(rateLimitAlertJobId(SENDER, WINDOW).startsWith('rl-alert-')).toBe(true);
  });
});

describe('queue names', () => {
  it('are distinct and colon-free', () => {
    const names = [EMAIL_QUEUE, SEARCH_INDEX_QUEUE, NOTIFICATIONS_QUEUE];

    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).not.toContain(':');
  });
});
