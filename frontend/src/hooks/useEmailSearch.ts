import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { searchEmails, type SearchEmailsParams } from '../services/search';
import { emailKeys } from './useEmailCounts';
import type { EmailPage } from '../services/emails';

export function useEmailSearch(params: SearchEmailsParams, options?: { enabled?: boolean }) {
  return useQuery<EmailPage>({
    queryKey: emailKeys.search(params),
    queryFn: async ({ signal }) => (await searchEmails(params, { signal })) as unknown as EmailPage,
    placeholderData: keepPreviousData as any,
    ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
  });
}
