import { EnvValidationError } from './config/env.js';
import { describeConfig, loadConfig, type Config } from './config/index.js';
import { createApp } from './http/app.js';
import { closeHttpServer, registerShutdown } from './lib/shutdown.js';

// Logging is deliberately minimal here; the structured logger replaces it in Task 3.6.
const config = loadConfigOrExit();

const app = createApp({
  config,
  reportUnexpectedError: (error) => {
    process.stderr.write(
      `unexpected error: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
  },
});
const server = app.listen(config.http.port, () => {
  process.stdout.write(`API listening on port ${config.http.port}\n`);
  process.stdout.write(`${JSON.stringify(describeConfig(config))}\n`);
});

registerShutdown({
  timeoutMs: 10_000,
  steps: [{ name: 'http-server', run: () => closeHttpServer(server) }],
  onEvent: (event) => {
    process.stdout.write(`shutdown: ${event.type}\n`);
  },
});

/**
 * A process that cannot read its configuration must not start. The message
 * names each offending variable; it has no stack trace because the cause is
 * the environment, not the code.
 */
function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
