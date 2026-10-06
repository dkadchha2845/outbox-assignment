import { createApp } from './http/app.js';
import { closeHttpServer, registerShutdown } from './lib/shutdown.js';

// Port handling and logging are deliberately minimal here. The typed
// configuration (Task 3.2) and the structured logger (Task 3.6) replace them.
const port = Number(process.env.PORT ?? 4000);

const app = createApp();
const server = app.listen(port, () => {
  process.stdout.write(`API listening on port ${port}\n`);
});

registerShutdown({
  timeoutMs: 10_000,
  steps: [{ name: 'http-server', run: () => closeHttpServer(server) }],
  onEvent: (event) => {
    process.stdout.write(`shutdown: ${event.type}\n`);
  },
});
