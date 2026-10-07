import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Vitest does not expose `afterEach` as a global here, so Testing Library
// cannot register its own cleanup. Without this, one test's DOM leaks into the next.
afterEach(() => {
  cleanup();
  // A test that replaced `fetch` does not leave its replacement to the next.
  vi.unstubAllGlobals();
});

// jsdom has no layout and leaves out a few DOM methods that Radix's menu calls.
// They are given harmless stand-ins, so that the menu can be opened in a test.
// (Not in the tests that run without a DOM at all.)
if (typeof window !== 'undefined') {
  const missing = {
    hasPointerCapture: () => false,
    setPointerCapture: () => {},
    releasePointerCapture: () => {},
    scrollIntoView: () => {},
  };
  for (const [name, standIn] of Object.entries(missing)) {
    if (!(name in window.HTMLElement.prototype)) {
      Object.defineProperty(window.HTMLElement.prototype, name, { value: standIn, writable: true });
    }
  }
  if (!('ResizeObserver' in window)) {
    Object.defineProperty(window, 'ResizeObserver', {
      value: class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    });
  }
}
