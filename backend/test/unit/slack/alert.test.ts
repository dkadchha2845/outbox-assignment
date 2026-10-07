import { describe, expect, it } from 'vitest';
import {
  describeWindow,
  rateLimitAlertMessage,
  testMessage,
} from '../../../src/modules/slack/alert.js';

const alert = {
  senderEmail: 'maud.kessler@ethereal.email',
  limit: 200,
  windowStart: new Date('2026-10-07T10:00:00.000Z'),
  windowEnd: new Date('2026-10-07T11:00:00.000Z'),
  deferredCount: 57,
};

describe('rateLimitAlertMessage', () => {
  it('reads, as plain text, exactly as documented', () => {
    expect(rateLimitAlertMessage(alert).text).toBe(
      [
        'ReachInbox alert: hourly sending limit reached',
        '',
        'Sender:          maud.kessler@ethereal.email',
        'Hourly limit:    200',
        'Window:          10:00–11:00 UTC',
        'Emails deferred: 57',
        '',
        'Sending resumes automatically at 11:00 UTC. No emails were dropped.',
      ].join('\n'),
    );
  });

  it('carries the same facts as blocks, for clients that show them', () => {
    const blocks = JSON.stringify(rateLimitAlertMessage(alert).blocks);

    expect(blocks).toContain('hourly sending limit reached');
    expect(blocks).toContain('maud.kessler@ethereal.email');
    expect(blocks).toContain('*Hourly limit*\\n200');
    expect(blocks).toContain('*Window*\\n10:00–11:00 UTC');
    expect(blocks).toContain('*Emails deferred*\\n57');
    expect(blocks).toContain('Sending resumes automatically at 11:00 UTC');
  });

  it('is a header, a section of four fields, and a closing line', () => {
    const blocks = rateLimitAlertMessage(alert).blocks as { type: string; fields?: unknown[] }[];

    expect(blocks.map((block) => block.type)).toEqual(['header', 'section', 'context']);
    expect(blocks[1]?.fields).toHaveLength(4);
  });

  it("does not let a sender's address act as Slack markup", () => {
    const message = rateLimitAlertMessage({
      ...alert,
      senderEmail: '<!channel>&<https://evil.example|click>@x.test',
    });

    const blocks = JSON.stringify(message.blocks);
    expect(blocks).not.toContain('<!channel>');
    expect(blocks).not.toContain('<https://evil.example');
    expect(blocks).toContain('&lt;!channel&gt;&amp;&lt;https://evil.example|click&gt;@x.test');
  });

  it('says zero when nothing is waiting', () => {
    expect(rateLimitAlertMessage({ ...alert, deferredCount: 0 }).text).toContain(
      'Emails deferred: 0',
    );
  });
});

describe('describeWindow', () => {
  it('shows hours and minutes for an hour', () => {
    expect(describeWindow(alert.windowStart, alert.windowEnd)).toBe('10:00–11:00 UTC');
  });

  it('shows seconds when the window is shorter than a minute, as in tests and demos', () => {
    expect(
      describeWindow(new Date('2026-10-07T10:00:02.000Z'), new Date('2026-10-07T10:00:04.000Z')),
    ).toBe('10:00:02–10:00:04 UTC');
  });

  it("uses UTC whatever the server's time zone", () => {
    expect(
      describeWindow(new Date('2026-10-07T23:00:00+05:30'), new Date('2026-10-08T00:00:00+05:30')),
    ).toBe('17:30–18:30 UTC');
  });
});

describe('testMessage', () => {
  it('says what it is', () => {
    const message = testMessage();

    expect(message.text).toMatch(/connected to this channel/);
    expect(message.text).toMatch(/test message/);
    expect(message.blocks).toHaveLength(1);
  });
});
