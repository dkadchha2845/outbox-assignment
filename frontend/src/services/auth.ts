import type { User } from '../types/api';
import { api, API_BASE_URL, ApiError } from './api';

/**
 * Where the browser goes to sign in. A navigation, not a request: the API
 * answers with a redirect to Google and, afterwards, back to this application.
 */
export const GOOGLE_LOGIN_URL = `${API_BASE_URL}/auth/google`;

/**
 * Who is signed in, or null if nobody is. "Nobody" is an answer, not a
 * failure; anything else that goes wrong (no network, a server error) is
 * thrown, because then the question has not been answered.
 */
export async function getCurrentUser(signal?: AbortSignal): Promise<User | null> {
  try {
    return await api.get<User>('/api/auth/me', { signal });
  } catch (error) {
    if (error instanceof ApiError && error.isUnauthenticated) return null;
    throw error;
  }
}

/** Ends the session on the server, which is what makes the cookie worthless. */
export function signOut(): Promise<void> {
  return api.post<void>('/api/auth/logout');
}
