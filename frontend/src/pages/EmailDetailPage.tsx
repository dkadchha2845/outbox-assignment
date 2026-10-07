import { ArrowLeft, MailX } from 'lucide-react';
import { Link, useLocation, useParams } from 'react-router';
import { EmailDetailView } from '../components/emails/EmailDetailView';
import { Avatar } from '../components/layout/UserCard';
import { EmptyState } from '../components/ui/EmptyState';
import { ErrorState } from '../components/ui/ErrorState';
import { Skeleton } from '../components/ui/Skeleton';
import { useAuth } from '../hooks/useAuth';
import { useEmail } from '../hooks/useEmails';
import { paths } from '../lib/paths';
import { ApiError } from '../services/api';
import type { EmailDetail } from '../types/api';

/** The list the back arrow returns to: the one the user came from, if they came from one. */
function useBackTarget(email: EmailDetail | undefined): string {
  const state: unknown = useLocation().state;
  const from = (state as { from?: unknown } | null)?.from;
  // Only a path inside this application. `//host` would be another site.
  if (typeof from === 'string' && /^\/(?!\/)/.test(from)) return from;
  if (!email) return paths.home;
  return email.status === 'scheduled' || email.status === 'processing'
    ? paths.scheduled
    : paths.sent;
}

/** An ID that names no email of this user's. The API answers both cases alike, on purpose. */
const isNotFound = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 404 || error.status === 422);

function Loading() {
  return (
    <div role="status">
      <span className="sr-only">Loading the email…</span>
      <div aria-hidden className="flex items-start gap-4">
        <Skeleton className="size-10 shrink-0" />
        <div className="flex-1 space-y-2.5 pt-1">
          <Skeleton className="h-3.5 w-64" />
          <Skeleton className="h-3 w-40" />
        </div>
      </div>
      <div aria-hidden className="mt-8 space-y-4 pl-14">
        <Skeleton className="h-3 w-3/5" />
        <Skeleton className="h-3 w-4/5" />
        <Skeleton className="h-3 w-2/5" />
      </div>
    </div>
  );
}

/**
 * One email on a page of its own, without the sidebar, as the Figma draws it:
 * a back arrow and the subject as the title, the user's picture at the right,
 * and the message under them (FR-26). The Figma's star, archive, and delete
 * icons are not here: the application has none of the three (PRD, OQ-3).
 */
export function EmailDetailPage() {
  const { id = '' } = useParams();
  const auth = useAuth();
  const query = useEmail(id);
  const email = query.data;
  const back = useBackTarget(email);

  return (
    <div className="min-h-dvh pb-16">
      <header className="flex min-h-[4.375rem] items-center gap-1.5 pr-7 pl-3">
        <Link
          to={back}
          aria-label="Back"
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink transition-colors hover:bg-surface"
        >
          <ArrowLeft className="size-6" aria-hidden />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-title text-ink" title={email?.subject}>
          {email ? email.subject : query.isPending ? '' : 'Email'}
        </h1>
        {auth.status === 'authenticated' ? <Avatar user={auth.user} /> : null}
      </header>

      <main className="mt-[1.125rem] max-w-[77.5rem] px-6 xl:pr-0 xl:pl-[12.5rem]">
        {email ? (
          <EmailDetailView email={email} />
        ) : query.isPending ? (
          <Loading />
        ) : isNotFound(query.error) ? (
          <EmptyState
            icon={MailX}
            title="This email does not exist"
            action={{ label: 'Back to Scheduled', to: paths.scheduled }}
          >
            The link may be wrong, or the email may belong to another account.
          </EmptyState>
        ) : (
          <ErrorState
            title="Could not load this email"
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        )}
      </main>
    </div>
  );
}
