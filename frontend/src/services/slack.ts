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

/**
 * `POST /api/slack/test`: posts a message that says it is a test to the
 * connected channel, and waits for Slack's answer. Rejects with
 * `SLACK_NOT_CONNECTED` (409) or `SLACK_ERROR` (502), whose messages are
 * written for the user.
 */
export function sendSlackTest(): Promise<{ sent: true }> {
  return api.post<{ sent: true }>('/api/slack/test');
}

/**
 * `POST /api/slack/disconnect`: the server revokes the token at Slack as far
 * as it can and deletes what it stored. Resolves whether or not there was a
 * connection: afterwards there is none.
 */
export function disconnectSlack(): Promise<void> {
  return api.post<void>('/api/slack/disconnect');
}
