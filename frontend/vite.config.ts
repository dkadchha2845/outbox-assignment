import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/** Where the API listens in development. See the root `.env.example` (`PORT`). */
const API = 'http://localhost:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],

  server: {
    port: 5173,
    // The API allows writes from exactly one origin, `FRONTEND_URL`, which is
    // this one. If 5173 is taken, fail instead of quietly moving to a port
    // the API would refuse.
    strictPort: true,
    // The browser talks to one origin. `/api` and `/auth` are passed to the
    // API with the browser's own `Origin` and `Host` left as they are: the
    // API's CSRF check reads the first, and the session cookie, which is
    // scoped to the host and not the port, arrives either way.
    proxy: {
      '/api': { target: API, changeOrigin: false },
      '/auth': { target: API, changeOrigin: false },
    },
  },

  preview: { port: 5173, strictPort: true },

  test: {
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    restoreMocks: true,
    // Dates are shown in the reader's zone. Tests fix it, so that what they
    // expect does not depend on where they run.
    env: { TZ: 'UTC' },
    // `npm run test:coverage -w frontend`. Every source file is counted,
    // also one no test loads; the tests and their helpers are not.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**'],
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
    },
  },
});
