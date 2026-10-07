import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { getSlackStatus, sendSlackTest } from '../services/slack';

export const slackKeys = {
  status: ['slack', 'status'] as const,
};

/**
 * The user's Slack connection. It changes when the user connects or
 * disconnects, which this application hears about, and when Slack revokes
 * the webhook, which it does not: so it is asked again when the window
 * regains focus, like everything else.
 */
export function useSlackStatus() {
  return useQuery({
    queryKey: slackKeys.status,
    queryFn: ({ signal }) => getSlackStatus(signal),
  });
}

/**
 * Sends a test message to the connected channel. Sent or refused, the server
 * records what happened on the connection (the time, or Slack's error, or
 * that Slack has revoked it), so the status is fetched again either way.
 *
 * The ref is for a second click that arrives before React has disabled the
 * button: one press is one message in the channel.
 */
export function useSendSlackTest() {
  const queryClient = useQueryClient();
  const inFlight = useRef(false);

  const mutation = useMutation({
    mutationFn: sendSlackTest,
    onSettled: () => {
      inFlight.current = false;
      void queryClient.invalidateQueries({ queryKey: slackKeys.status });
    },
  });

  return {
    error: mutation.error,
    isPending: mutation.isPending,
    isSuccess: mutation.isSuccess,
    send: () => {
      if (inFlight.current) return;
      inFlight.current = true;
      mutation.mutate();
    },
  };
}
