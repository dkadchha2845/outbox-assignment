import type { SlackStatus } from '../types/api';
import { api, API_BASE_URL } from './api';

/**
 * Where the browser goes to connect Slack. A navigation, not a request: the
 * API answers with a redirect to Slack's own screen, where the user picks a
 * channel, and Slack sends the browser back here with the outcome in the
 * address (`?slack=connected`, or `?slack=error&reason=...`).
 */
export const SLACK_CONNECT_URL = `${API_BASE_URL}/api/slack/connect`;

/** `GET /api/slack/status`. Answered from what the server has stored; Slack is not asked. */
export function getSlackStatus(signal?: AbortSignal): Promise<SlackStatus> {
  return api.get<SlackStatus>('/api/slack/status', { signal });
}
