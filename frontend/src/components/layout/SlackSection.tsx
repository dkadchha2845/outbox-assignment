import { Hash, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useSlackStatus } from '../../hooks/useSlack';
import { SLACK_CONNECT_URL } from '../../services/slack';
import { SlackConnection, SlackNote as Note } from './SlackConnection';
import { SlackDisconnect } from './SlackDisconnect';
import { useSlackOutcomeContext } from './slack-outcome-context';

/** The small outlined pill that starts the Slack flow: "Compose", at the size of a count. */
const actionPill =
  'inline-flex h-(--size-pill) shrink-0 items-center rounded-full border border-primary px-2.5 text-xs font-medium text-primary-strong transition-colors hover:bg-primary-tint';

/**
 * The "INTEGRATIONS" section of the sidebar: Slack, where a message goes when
 * a sender reaches its hourly limit.
 *
 * The Figma has no such section (PRD, section 8). It is built from what the
 * Figma does draw: the "CORE" label, a row of the same height and inset with
 * a 16 px icon, and a pill at the row's end where a count would be.
 *
 * "Connect" is a link, not a button with a click handler: connecting is the
 * browser going to the API, which sends it to Slack and, afterwards, back,
 * with the outcome in the address. The shell reads it (useSlackOutcome) and
 * hands a failure here to be shown.
 */
export function SlackSection() {
  const status = useSlackStatus();
  const slack = status.data;
  const outcome = useSlackOutcomeContext();

  // After a disconnect, the button that had the focus is gone. The focus goes
  // to what took its place, "Connect", and not to the top of the page.
  const connect = useRef<HTMLAnchorElement>(null);
  const [disconnected, setDisconnected] = useState(false);
  const canConnect = slack !== undefined && slack.configured && !slack.connected;
  useEffect(() => {
    if (!disconnected || !canConnect) return;
    connect.current?.focus();
    setDisconnected(false);
  }, [disconnected, canConnect]);

  return (
    <section aria-labelledby="integrations-title" className="mt-6">
      <h2
        id="integrations-title"
        className="px-4 text-label font-medium tracking-wide text-faint uppercase"
      >
        Integrations
      </h2>

      <div className="mt-1 flex h-(--size-control) items-center gap-3 pr-5 pl-4 text-sm text-ink-soft">
        <Hash className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Slack</span>
        {canConnect ? (
          <a
            ref={connect}
            href={SLACK_CONNECT_URL}
            aria-label="Connect Slack"
            className={actionPill}
          >
            Connect
          </a>
        ) : null}
        {slack?.connected && slack.status === 'active' ? (
          <span className="inline-flex h-(--size-pill) shrink-0 items-center rounded-full border border-sent-line bg-sent-tint px-2 text-xs font-medium text-ink-soft">
            Connected
          </span>
        ) : null}
        {/* A connection Slack has stopped accepting: the way out is where "Connect" was. */}
        {slack?.connected && slack.status !== 'active' && slack.configured ? (
          <a href={SLACK_CONNECT_URL} aria-label="Reconnect Slack" className={actionPill}>
            Reconnect
          </a>
        ) : null}
      </div>

      {outcome.error ? (
        // Why the last attempt to connect did not end in a connection. It
        // stays, beside the control that tries again, until it is dismissed.
        <div
          role="alert"
          className="mt-1 mr-2 mb-1.5 ml-4 flex items-start gap-1 rounded-lg bg-danger-tint py-2 pr-1 pl-3 text-xs text-danger"
        >
          <p className="min-w-0 flex-1">{outcome.error}</p>
          <button
            type="button"
            onClick={outcome.dismiss}
            aria-label="Dismiss"
            className="flex size-5 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-canvas"
          >
            <X className="size-3" aria-hidden />
          </button>
        </div>
      ) : null}

      {slack === undefined ? (
        status.isError ? (
          <Note>
            Could not check the Slack connection.{' '}
            <button
              type="button"
              onClick={() => void status.refetch()}
              // The list beside it may have a "Retry" of its own.
              aria-label="Retry checking Slack"
              className="rounded-sm font-semibold text-ink-soft underline"
            >
              Retry
            </button>
          </Note>
        ) : (
          <p role="status" className="sr-only">
            Checking the Slack connection…
          </p>
        )
      ) : !slack.connected ? (
        <Note>
          {slack.configured
            ? 'Get a message when a sender reaches its hourly limit.'
            : 'Slack is not set up on this server, so it cannot be connected.'}
        </Note>
      ) : (
        <SlackConnection slack={slack}>
          <SlackDisconnect slack={slack} onDisconnected={() => setDisconnected(true)} />
        </SlackConnection>
      )}
    </section>
  );
}
