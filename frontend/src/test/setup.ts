import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Vitest does not expose `afterEach` as a global here, so Testing Library
// cannot register its own cleanup. Without this, one test's DOM leaks into the next.
afterEach(() => {
  cleanup();
});
