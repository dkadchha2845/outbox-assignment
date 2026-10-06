import { describeConfig, loadConfig } from './config/index.js';
import { createApp } from './http/app.js';
import { closeHttpServer, registerShutdown } from './lib/shutdown.js';

// Logging is deliberately minimal here; the structured logger replaces it in Task 3.6.
const config = loadConfig();

const app = createApp({ config });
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
