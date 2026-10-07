import type { Sender } from '../types/api';
import { api } from './api';

/** `GET /api/senders`: every sender of the user's, active or not. */
export function listSenders(signal?: AbortSignal): Promise<Sender[]> {
  return api.get<Sender[]>('/api/senders', { signal });
}

/** `POST /api/senders`: a new sender, with an Ethereal mailbox made for it on the spot. */
export function createSender(input: { displayName: string }): Promise<Sender> {
  return api.post<Sender>('/api/senders', input);
}
