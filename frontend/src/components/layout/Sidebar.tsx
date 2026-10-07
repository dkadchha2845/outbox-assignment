import { Clock, Send } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { useEmailCounts } from '../../hooks/useEmailCounts';
import { readFilters } from '../../hooks/useSearchParamsState';
import { paths } from '../../lib/paths';
import type { User } from '../../types/api';
import { NavItem } from './NavItem';
import { UserCard } from './UserCard';
import { Wordmark } from './Wordmark';

/**
 * The left column of the mail views, as in the Figma: the wordmark, who is
 * signed in, Compose, and the "CORE" section with its two views and their
 * counts.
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
      <Link to={paths.home} className="ml-3 block w-fit rounded-sm" aria-label="ONB home">
        <Wordmark className="block h-[1.875rem] w-[4.5625rem] text-black" />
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
    </aside>
  );
}
