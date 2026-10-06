import { afterAll, beforeAll, beforeEach } from 'vitest';
import {
  createGoogleIdentity,
  type GoogleIdentity,
} from '../../src/modules/auth/google-identity.js';
import { startGoogleStub, STUB_CLIENT, type GoogleStub } from './google-stub.js';

/**
 * Starts the local stand-in for Google for a test file and returns the real
 * Google login client pointed at it. The stub starts asynchronously, so the
 * client is handed out as a thin wrapper that resolves it on first use.
 */
export function useGoogleStub(): { google: GoogleIdentity; stub: () => GoogleStub } {
  let stub: GoogleStub | undefined;
  let identity: GoogleIdentity | undefined;

  const started = (): GoogleStub => {
    if (!stub) throw new Error('The Google stub has not started yet.');
    return stub;
  };
  const real = (): GoogleIdentity => {
    identity ??= createGoogleIdentity(STUB_CLIENT, { endpoints: started().endpoints });
    return identity;
  };

  beforeAll(async () => {
    stub = await startGoogleStub();
  });
  beforeEach(() => {
    started().tokenRequests.length = 0;
    started().setTokenEndpointDown(false);
  });
  afterAll(async () => {
    await stub?.close();
  });

  return {
    google: {
      createAuthorization: () => real().createAuthorization(),
      exchangeCode: (input) => real().exchangeCode(input),
    },
    stub: started,
  };
}
