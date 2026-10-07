import type { EmailQueue } from './email-queue.js';
import type { NotificationsQueue } from './notifications.js';
import type { SearchIndexQueue } from './search-index.js';

/**
 * Handles on every queue in the system, for the two things that look at all
 * of them: the queue dashboard and the readiness report. Neither adds a job.
 */
export interface QueueSet {
  email: EmailQueue;
  notifications: NotificationsQueue;
  searchIndex: SearchIndexQueue;
}

/** The queues in the order they are shown. */
export const queuesOf = (set: QueueSet) => [set.email, set.notifications, set.searchIndex] as const;
