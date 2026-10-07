import type { ReactNode } from 'react';
import { useSendSlackTest } from '../../hooks/useSlack';
import { formatFullDateTime, formatMessageDate } from '../../lib/date';
import type { SlackStatus } from '../../types/api';
import { messageOf } from '../ui/ErrorState';

export type SlackConnected = Extract<SlackStatus, { connected: true }>;

/** A line under the Slack row, starting where the row's label starts. */
export function SlackNote({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'danger';
}) {
  return (
    <p className={`mt-0.5 pr-5 pl-11 text-xs ${tone === 'danger' ? 'text-danger' : 'text-muted'}`}>
      {children}
    </p>
  );
}

/** An action under the row, written as text: the section has no room for buttons. */
export const slackAction =
  'rounded-sm text-xs font-medium text-primary-strong underline-offset-2 hover:underline disabled:cursor-progress disabled:text-muted disabled:no-underline';

/**
 * What is under the Slack row once a channel is connected: where alerts go,
 * when Slack last took a message, and a way to send one now.
 *
 * A connection that Slack has stopped accepting (`revoked`) cannot send
 * anything, so it says so and offers nothing but the way out, which is the
 * "Reconnect" link in the row.
 */
export function SlackConnection({
  slack,
  children,
}: {
  slack: SlackConnected;
  children?: ReactNode;
}) {
  const test = useSendSlackTest();
  const usable = slack.status === 'active';
  const destination = `${slack.channelName} in ${slack.teamName}`;

  return (
    <>
      <SlackNote>
        <span className="block truncate" title={`${slack.teamName} · ${slack.channelName}`}>
          {slack.teamName} · {slack.channelName}
        </span>
      </SlackNote>

      {usable ? (
        <SlackNote>
          {slack.lastNotifiedAt ? (
            <>
              Last message{' '}
              <time
                dateTime={slack.lastNotifiedAt}
                title={formatFullDateTime(slack.lastNotifiedAt)}
              >
                {formatMessageDate(slack.lastNotifiedAt)}
              </time>
            </>
          ) : (
            'No message sent yet'
          )}
        </SlackNote>
      ) : (
        <SlackNote tone="danger">
          Slack no longer accepts messages for {destination}.{' '}
          {slack.configured
            ? 'Reconnect to get alerts again.'
            : 'Slack is not set up on this server, so it cannot be reconnected.'}
        </SlackNote>
      )}

      {usable && slack.lastError ? (
        // Slack's own short code for what went wrong, as the server recorded it.
        <SlackNote tone="danger">The last message was not delivered ({slack.lastError}).</SlackNote>
      ) : null}

      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 pr-2 pl-11">
        {usable ? (
          <button
            type="button"
            onClick={test.send}
            disabled={test.isPending}
            className={slackAction}
          >
            {test.isPending ? 'Sending…' : 'Send test message'}
          </button>
        ) : null}
        {children}
      </div>

      {usable && test.isSuccess ? (
        <p role="status" className="mt-1 pr-5 pl-11 text-xs text-ink-soft">
          Test message sent to {slack.channelName}.
        </p>
      ) : null}
      {usable && test.error ? (
        <p role="alert" className="mt-1 pr-5 pl-11 text-xs text-danger">
          {messageOf(test.error)}
        </p>
      ) : null}
    </>
  );
}
