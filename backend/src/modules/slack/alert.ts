import type { SlackMessage } from './client.js';

/**
 * The messages this application posts to Slack. Pure functions: what goes in
 * decides what comes out, and nothing here talks to Slack.
 */

export interface RateLimitAlert {
  senderEmail: string;
  /** The limit that was reached. */
  limit: number;
  windowStart: Date;
  windowEnd: Date;
  /** Emails of this sender planned for this window and still waiting. */
  deferredCount: number;
}

/** In Slack's markup `&`, `<` and `>` are control characters. */
const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A time of day in UTC: `10:00`. Seconds are shown only when the window is not
 * a whole number of minutes, which happens only with the short windows used
 * in tests and demos.
 */
function timeOfDay(at: Date, window: { start: Date; end: Date }): string {
  const wholeMinutes = (window.end.getTime() - window.start.getTime()) % 60_000 === 0;
  return at.toISOString().slice(11, wholeMinutes ? 16 : 19);
}

/** `10:00–11:00 UTC`. */
export function describeWindow(start: Date, end: Date): string {
  const window = { start, end };
  return `${timeOfDay(start, window)}–${timeOfDay(end, window)} UTC`;
}

/**
 * "A sender has reached its hourly limit." Says what happened, to which
 * mailbox, how many emails are waiting because of it, and when sending
 * resumes, and that nothing was dropped.
 */
export function rateLimitAlertMessage(alert: RateLimitAlert): SlackMessage {
  const window = describeWindow(alert.windowStart, alert.windowEnd);
  const resumes = timeOfDay(alert.windowEnd, { start: alert.windowStart, end: alert.windowEnd });
  const title = 'ReachInbox alert: hourly sending limit reached';
  const closing = `Sending resumes automatically at ${resumes} UTC. No emails were dropped.`;

  const lines = [
    `Sender:          ${alert.senderEmail}`,
    `Hourly limit:    ${alert.limit}`,
    `Window:          ${window}`,
    `Emails deferred: ${alert.deferredCount}`,
  ];

  return {
    // Shown in notifications, and by clients that do not render blocks.
    text: [title, '', ...lines, '', closing].join('\n'),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: title } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Sender*\n${escape(alert.senderEmail)}` },
          { type: 'mrkdwn', text: `*Hourly limit*\n${alert.limit}` },
          { type: 'mrkdwn', text: `*Window*\n${window}` },
          { type: 'mrkdwn', text: `*Emails deferred*\n${alert.deferredCount}` },
        ],
      },
      { type: 'context', elements: [{ type: 'mrkdwn', text: closing }] },
    ],
  };
}

/** Posted by "Send test message": proves the connection works, and says it is only a test. */
export function testMessage(): SlackMessage {
  const text =
    'ReachInbox is connected to this channel. Alerts will appear here when a sender ' +
    'reaches its hourly limit. This is a test message.';
  return { text, blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }] };
}
