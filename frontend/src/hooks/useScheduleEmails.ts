import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { newIdempotencyKey, scheduleEmails, type ScheduleRequest } from '../services/schedule';
import { emailKeys } from './useEmailCounts';

/**
 * Schedules the email being composed, at most once.
 *
 * One Idempotency-Key is made when Compose is opened and sent with every
 * attempt from that visit. So if a request reached the server and its answer
 * did not reach the browser, pressing Send again gets the original result
 * back and no second campaign; and if the user changed the email in between,
 * the server refuses the key (409) instead of sending the first version twice.
 *
 * The key is the server's protection. The ref is the browser's: a second
 * click that arrives before React has disabled the button does nothing.
 */
export function useScheduleEmails() {
  const queryClient = useQueryClient();
  const [idempotencyKey] = useState(newIdempotencyKey);
  const inFlight = useRef(false);

  const mutation = useMutation({
    mutationFn: (request: ScheduleRequest) => scheduleEmails(request, idempotencyKey),
    // The lists and the sidebar's counts have just changed.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: emailKeys.all }),
    onSettled: () => {
      inFlight.current = false;
    },
  });

  return {
    error: mutation.error,
    isPending: mutation.isPending,
    result: mutation.data,
    reset: mutation.reset,
    /** Sends the request, unless one is already on its way. */
    schedule: (request: ScheduleRequest) => {
      if (inFlight.current) return;
      inFlight.current = true;
      mutation.mutate(request);
    },
  };
}
