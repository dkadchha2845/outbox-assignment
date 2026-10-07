import { TokenSheetPage } from '../pages/tokens/TokenSheetPage';

/** The whole application. Providers and the router are added in Tasks 13.4 to 13.6. */
export function App() {
  // The token sheet is a development tool: it is not part of a production build's routes.
  if (import.meta.env.DEV && window.location.pathname === '/tokens') return <TokenSheetPage />;

  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-title text-ink">ReachInbox</h1>
      <p className="mt-2 text-muted">Schedule outbound email and watch it go.</p>
    </main>
  );
}
