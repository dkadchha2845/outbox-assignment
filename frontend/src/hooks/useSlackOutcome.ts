import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useToast } from '../components/ui/Toast';
import { mentionsSlackOutcome, readSlackOutcome, withoutSlackOutcome } from '../lib/slack-outcome';
import { slackKeys, useSlackStatus } from './useSlack';

/**
 * Reads how connecting Slack ended from the address, once, says so, and takes
 * it out of the address, so that a reload or a bookmark does not say it again.
 *
 * Success is a toast, and only once the server has confirmed it: the address
 * says "connected", and an address can be written by anyone, so the status is
 * asked for again and the toast names the channel the server reports. A
 * failure is not a toast. It is returned to be shown where it happened,
 * beside the control that tries again, until the user dismisses it.
 */
export function useSlackOutcome(): { error: string | null; dismiss: () => void } {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const status = useSlackStatus();
  const [error, setError] = useState<string | null>(null);
  /**
   * When the address said "connected", until the server has been heard on it.
   * It is state, and cleared by the announcement, so that one arrival is one
   * toast even in development, where React runs every effect twice.
   */
  const [claimedAt, setClaimedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!mentionsSlackOutcome(location.search)) return;

    const outcome = readSlackOutcome(location.search);
    if (outcome?.kind === 'error') setError(outcome.message);
    if (outcome?.kind === 'connected') {
      setError(null);
      setClaimedAt(Date.now());
      void queryClient.invalidateQueries({ queryKey: slackKeys.status });
    }

    void navigate(
      { pathname: location.pathname, search: withoutSlackOutcome(location.search) },
      { replace: true, state: location.state as unknown },
    );
  }, [location, navigate, queryClient]);

  const { data, dataUpdatedAt, errorUpdatedAt } = status;
  useEffect(() => {
    // Nothing is claimed, or the server has not answered since it was: the
    // answer already held says nothing about a connection made a moment ago.
    if (claimedAt === null || Math.max(dataUpdatedAt, errorUpdatedAt) < claimedAt) return;
    setClaimedAt(null);
    // If the status could not be fetched, the section says so; nothing is announced.
    if (dataUpdatedAt >= claimedAt && data?.connected) {
      toast({
        title: 'Slack connected',
        description: `Rate-limit alerts go to ${data.channelName} in ${data.teamName}.`,
      });
    }
  }, [claimedAt, data, dataUpdatedAt, errorUpdatedAt, toast]);

  return { error, dismiss: useCallback(() => setError(null), []) };
}
