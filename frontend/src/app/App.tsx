import { useState } from 'react';
import { RouterProvider } from 'react-router/dom';
import { createAppRouter } from './router';

/** The whole application. Providers are added around the router in Tasks 13.5 and 13.6. */
export function App() {
  // Made once per mounted application, not once per module, so that a test
  // can mount a second one and get a router of its own.
  const [router] = useState(createAppRouter);

  return <RouterProvider router={router} />;
}
