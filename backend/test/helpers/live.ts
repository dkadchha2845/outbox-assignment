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

/**
 * Whether the tests that really stop and start containers should run
 * (Elasticsearch's own, and a Redis started for the purpose):
 *
 *   npm run test:outage -w backend
 *
 * (which sets DOCKER_OUTAGE_TESTS=1). They take the container away from
 * everything else on the machine for half a minute, so they are off unless
 * asked for. The same scenario runs in every `npm test` with a network cut in
 * place of the stop (search-outage.test.ts).
 */
export function dockerOutageTestsEnabled(): boolean {
  testDatabaseUrl();
  return ['1', 'true', 'yes'].includes((process.env.DOCKER_OUTAGE_TESTS ?? '').toLowerCase());
}
