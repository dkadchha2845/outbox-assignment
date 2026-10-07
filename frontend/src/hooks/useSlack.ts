import { useQuery } from '@tanstack/react-query';
import { getSlackStatus } from '../services/slack';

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
