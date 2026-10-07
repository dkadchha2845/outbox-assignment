import { Clock, Send } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { useEmailCounts } from '../../hooks/useEmailCounts';
import { readFilters } from '../../hooks/useSearchParamsState';
import { paths } from '../../lib/paths';
import type { User } from '../../types/api';
import { Logo } from './Logo';
import { NavItem } from './NavItem';
import { SlackSection } from './SlackSection';
import { UserCard } from './UserCard';

/**
 * The left column of the mail views, as in the Figma: the logo, who is
 * signed in, Compose, and the "CORE" section with its two views and their
 * counts. Under it is "INTEGRATIONS", which the Figma does not have.
 */
export function Sidebar({ user }: { user: User }) {
  // If the counts cannot be fetched, the navigation works without them.
  const counts = useEmailCounts().data;
  const location = useLocation();
  // A search goes with the user from one view to the other: "acme" in Scheduled, then in Sent.
  const { q } = readFilters(location.search);
  const search = q ? `?${new URLSearchParams({ q }).toString()}` : '';

  return (
    <aside className="w-(--size-sidebar) shrink-0 px-2 pt-5 pb-4" aria-label="Sidebar">
      {/*
        The Figma's wordmark is 30 high at (20, 20), and everything below is
        placed from its bottom edge. The logo is 24 high, centered in that box.
      */}
      <Link
        to={paths.home}
        className="ml-3 flex h-[1.875rem] w-fit items-center rounded-sm"
        aria-label="ReachInbox home"
      >
        <Logo className="h-6" />
      </Link>

      <div className="mt-[0.5625rem]">
        <UserCard user={user} />
      </div>

      <Link
        to={paths.compose}
        // So that Compose's back arrow returns to the list it was opened from.
        state={{ from: `${location.pathname}${location.search}` }}
        className="mt-2.5 flex h-(--size-control) items-center justify-center rounded-full border border-primary text-sm text-primary transition-colors hover:bg-primary-tint"
      >
        Compose
      </Link>

      <nav aria-label="Core" className="mt-[1.4375rem]">
        <h2 className="px-4 text-label font-medium tracking-wide text-faint uppercase">Core</h2>
        <ul className="mt-1 space-y-px">
          <li>
            <NavItem
              to={`${paths.scheduled}${search}`}
              icon={Clock}
              label="Scheduled"
              count={counts?.scheduled}
            />
          </li>
          <li>
            <NavItem to={`${paths.sent}${search}`} icon={Send} label="Sent" count={counts?.sent} />
          </li>
        </ul>
      </nav>

      <SlackSection />
    </aside>
  );
}
