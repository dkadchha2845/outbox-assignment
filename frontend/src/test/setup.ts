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
  // The editor (ProseMirror) asks where the cursor is on screen in order to
  // scroll to it. jsdom has no layout: there is nowhere, and nothing to scroll.
  const nowhere = (): DOMRect => new DOMRect(0, 0, 0, 0);
  const noRects = (): DOMRectList => Object.assign([] as DOMRect[], { item: () => null });
  for (const prototype of [window.Range.prototype, window.Element.prototype]) {
    if (!('getClientRects' in prototype)) {
      Object.defineProperty(prototype, 'getClientRects', { value: noRects, writable: true });
    }
    if (!('getBoundingClientRect' in prototype)) {
      Object.defineProperty(prototype, 'getBoundingClientRect', { value: nowhere, writable: true });
    }
  }
  if (!('elementFromPoint' in document)) {
    Object.defineProperty(document, 'elementFromPoint', { value: () => null, writable: true });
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
