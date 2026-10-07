import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createSender, listSenders } from '../services/senders';
import type { Sender } from '../types/api';

export const sendersKey = ['senders'] as const;

/** The user's senders. They change only when the user adds one, so they are kept for a while. */
export function useSenders() {
  return useQuery({
    queryKey: sendersKey,
    queryFn: ({ signal }) => listSenders(signal),
    staleTime: 5 * 60_000,
  });
}

/** Adds a sender and puts it in the cached list at once, so that it can be chosen without a refetch. */
export function useCreateSender() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createSender,
    onSuccess: (sender) => {
      queryClient.setQueryData<Sender[]>(sendersKey, (senders = []) => [...senders, sender]);
    },
  });
}

/** The sender a new email starts with: the default if it can send, else any that can. */
export function initialSender(senders: Sender[]): Sender | undefined {
  const active = senders.filter((sender) => sender.isActive);
  return active.find((sender) => sender.isDefault) ?? active[0];
}
