import { Outlet } from 'react-router';

/**
 * The frame around the mail views: the sidebar on the left, the current view
 * on the right. The sidebar's contents (user card, Compose, navigation) are
 * built in Phase 15; this is the layout they go into.
 */
export function AppShell() {
  return (
    <div className="flex min-h-dvh">
      <aside className="w-(--size-sidebar) shrink-0 p-2" aria-label="Sidebar" />
      <main className="min-w-0 flex-1">
        <Outlet />
      </main>
    </div>
  );
}
