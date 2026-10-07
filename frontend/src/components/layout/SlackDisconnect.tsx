import { useState } from 'react';
import { useDisconnectSlack } from '../../hooks/useSlack';
import { cn } from '../../lib/cn';
import { ApiError } from '../../services/api';
import { Dialog, dialogButton } from '../ui/Dialog';
import { messageOf } from '../ui/ErrorState';
import { useToast } from '../ui/Toast';
import { slackAction, type SlackConnected } from './SlackConnection';

/**
 * "Disconnect", and the question it asks first. Disconnecting stops alerts
 * and cannot be undone from here (connecting again means Slack's screen
 * again), so it is confirmed.
 *
 * If the request fails the dialog stays, with the reason: the connection is
 * still there, and closing would look like success.
 */
export function SlackDisconnect({
  slack,
  onDisconnected,
}: {
  slack: SlackConnected;
  /** Called once the server has confirmed, before the section redraws without this button. */
  onDisconnected: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const disconnect = useDisconnectSlack();
  const toast = useToast();
  const { error, isPending } = disconnect;

  const close = () => {
    setAsking(false);
    disconnect.reset();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setAsking(true)}
        className={cn(slackAction, 'text-ink-soft')}
      >
        Disconnect
      </button>

      <Dialog
        alert
        open={asking}
        // Not while the request is on its way: its answer would have nowhere to be shown.
        onOpenChange={(open) => {
          if (!open && !isPending) close();
        }}
        title="Disconnect Slack?"
        description={
          <>
            Alerts will stop going to {slack.channelName} in {slack.teamName}. Emails are sent as
            before. You can connect again at any time.
          </>
        }
        footer={
          <>
            <button
              type="button"
              className={dialogButton.quiet}
              disabled={isPending}
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="button"
              className={cn(dialogButton.danger, 'disabled:cursor-progress disabled:opacity-60')}
              disabled={isPending}
              aria-busy={isPending}
              onClick={() =>
                disconnect.mutate(undefined, {
                  onSuccess: () => {
                    setAsking(false);
                    onDisconnected();
                    toast({ title: 'Slack disconnected' });
                  },
                })
              }
            >
              {isPending ? 'Disconnecting…' : error ? 'Try again' : 'Disconnect'}
            </button>
          </>
        }
      >
        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-lg bg-danger-tint px-3.5 py-3 text-sm text-danger"
          >
            <strong className="font-semibold">Not disconnected.</strong> {messageOf(error)}
            {error instanceof ApiError && error.requestId ? (
              <span className="mt-1 block text-xs">Request ID: {error.requestId}</span>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
