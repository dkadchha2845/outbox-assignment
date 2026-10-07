import type { SearchService } from '../../modules/search/search.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { validated } from '../middleware/validate.js';
import { searchQuery } from '../schemas/search.js';

export function createSearchController(search: SearchService) {
  return {
    /** GET /api/search/emails */
    emails: validated({ query: searchQuery }, async ({ query }, req, res) => {
      const { items, meta } = await search.searchEmails(currentUser(req).id, {
        q: query.q,
        statuses: query.status,
        senderId: query.senderId,
        from: query.from,
        to: query.to,
        page: query.page,
        pageSize: query.pageSize,
      });
      sendSuccess(res, items, { meta });
    }),
  };
}

export type SearchController = ReturnType<typeof createSearchController>;
