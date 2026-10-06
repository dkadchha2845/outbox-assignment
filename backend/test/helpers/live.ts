import { testDatabaseUrl } from './env.js';

/**
 * Whether tests that talk to the real Ethereal service should run.
 *
 * They need the network, create throwaway Ethereal accounts, and take seconds,
 * so they are off unless asked for:
 *
 *   npm run test:live -w backend
 *
 * (which sets LIVE_ETHEREAL_TESTS=1). Everything they cover is also covered,
 * without the network, against a local SMTP server; the live tests add the
 * proof that the real service behaves the way the local one does.
 */
export function liveEtherealTestsEnabled(): boolean {
  // Loads the root .env as a side effect, so the flag may also be set there.
  testDatabaseUrl();
  return ['1', 'true', 'yes'].includes((process.env.LIVE_ETHEREAL_TESTS ?? '').toLowerCase());
}
