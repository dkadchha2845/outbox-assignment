import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { EmailPage } from '../services/emails';
import { searchEmails, type SearchEmailsParams } from '../services/search';
import { emailKeys } from './useEmailCounts';

/**
 * One page of search results, in the shape of a list page so that the same
 * panel draws both. A result is a list item with its highlights added.
 */
export function useEmailSearch(params: SearchEmailsParams, { enabled = true } = {}) {
  return useQuery({
    queryKey: emailKeys.search(params),
    queryFn: ({ signal }): Promise<EmailPage> => searchEmails(params, { signal }),
    // While the next answer is on its way, the current one stays on screen.
    placeholderData: keepPreviousData,
    enabled,
  });
}
