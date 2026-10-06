import type { Express } from 'express';
import { createApp, type AppDependencies } from '../../src/http/app.js';
import { testConfig } from './config.js';

export interface TestApp {
  app: Express;
  /** Errors the app reported as unexpected, in order. */
  unexpectedErrors: unknown[];
}

/** The real application, wired with test configuration. */
export function createTestApp(overrides: Partial<AppDependencies> = {}): TestApp {
  const unexpectedErrors: unknown[] = [];
  const app = createApp({
    config: testConfig(),
    reportUnexpectedError: (error) => {
      unexpectedErrors.push(error);
    },
    ...overrides,
  });
  return { app, unexpectedErrors };
}
