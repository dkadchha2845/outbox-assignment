import { useState } from 'react';
import { RouterProvider } from 'react-router/dom';
import { AppProviders } from './providers';
import { createQueryClient } from './query-client';
import { createAppRouter } from './router';

/** The whole application: the providers, and inside them the routes. */
export function App() {
  // Made once per mounted application, not once per module, so that a test
  // can mount a second one and get a router and a cache of its own.
  const [router] = useState(createAppRouter);
  const [queryClient] = useState(createQueryClient);

  return (
    <AppProviders queryClient={queryClient}>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
