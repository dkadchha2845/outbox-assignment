import { Link, useLocation, useNavigate } from 'react-router';
import { formatFullDateTime, formatRowTime } from '../../lib/date';
import { paths } from '../../lib/paths';
import type { HighlightSegment, SearchResultItem } from '../../services/search';
import type { EmailListItem } from '../../types/api';
import { StatusPill, statusLabel } from './StatusPill';
import { TimePill } from './TimePill';

/** Which list a row is in. It decides what the pill is, and what the row ends with. */
export type EmailView = 'scheduled' | 'sent';

/** When a scheduled email will really go out: later than planned if the hourly limit moved it. */
export const sendTimeOf = (email: EmailListItem): string =>
  email.deferredUntil ?? email.scheduledAt;

/** When a finished email finished, one way or the other. */
export const finishTimeOf = (email: EmailListItem): string | null => email.sentAt ?? email.failedAt;

function scheduledCells(email: EmailListItem) {
  const moved = email.deferredUntil !== null;
  const status = email.status === 'scheduled' && moved ? 'Rescheduled' : statusLabel(email.status);
  const explanation = moved
    ? `Moved by the sender's hourly limit. First planned for ${formatFullDateTime(email.scheduledAt)}.`
    : undefined;

  return {
    pill: (
      <TimePill
        at={sendTimeOf(email)}
        title={moved ? `${formatFullDateTime(sendTimeOf(email))}. ${explanation}` : undefined}
      />
    ),
    end: <span title={explanation}>{status}</span>,
  };
}

function sentCells(email: EmailListItem) {
  const at = finishTimeOf(email);
  const failed = email.status === 'failed';

  return {
    pill: (
      <>
        <StatusPill
          status={email.status}
          title={failed ? (email.failureReason ?? undefined) : undefined}
        />
        {failed && email.failureReason ? (
          <span className="sr-only">: {email.failureReason}</span>
        ) : null}
      </>
    ),
    end: at ? (
      <time dateTime={at} title={formatFullDateTime(at)}>
        {formatRowTime(at)}
      </time>
    ) : null,
  };
}

/**
 * Text with the words that matched a search marked. The server sends the
 * text in pieces, each marked or not (D-48); each piece is a text node, so
 * nothing in an email can arrive here as markup.
 */
function HighlightedText({ segments }: { segments: HighlightSegment[] }) {
  return (
    <>
      {segments.map((segment, index) =>
        segment.match ? (
          <mark key={index} className="rounded-sm bg-primary-tint text-ink">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

/**
 * One email, drawn as the Figma's row: "To: …", a pill, the subject in
 * medium weight, and the start of the message in grey.
 *
 * The Figma's row ends with a star, which this application does not have
 * (PRD, OQ-3). That place holds the one required value the Figma's row leaves
 * out: the status on a scheduled row, the time on a sent one.
 *
 * The subject is a real link, so a row can be reached and opened from the
 * keyboard and opened in a new tab. A click anywhere else on the row opens it
 * too, as a mail client's rows do.
 */
export function EmailRow({
  email,
  view,
}: {
  email: EmailListItem | SearchResultItem;
  view: EmailView;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const to = paths.email(email.id);
  // Where the detail view's back arrow returns to: this list, on this page of it.
  const state = { from: `${location.pathname}${location.search}` };
  const cells = view === 'scheduled' ? scheduledCells(email) : sentCells(email);

  const highlights = 'highlights' in email ? email.highlights : undefined;

  return (
    <tr
      onClick={(event) => {
        // A click on the link is the link's. A drag that selected text is not a click.
        if ((event.target as HTMLElement).closest('a')) return;
        if (window.getSelection()?.toString()) return;
        void navigate(to, { state });
      }}
      className="h-(--size-row) cursor-pointer border-b border-line-soft transition-colors hover:bg-surface"
    >
      <td className="max-w-(--size-row-lead) min-w-(--size-row-lead) truncate pr-3 pl-6 text-sm text-ink">
        <span title={email.recipient}>To: {email.recipient}</span>
      </td>
      <td className="w-px pr-1.5 whitespace-nowrap">{cells.pill}</td>
      {/* `max-w-0` with `w-full`: the column takes what is left and its text is cut to fit. */}
      <td className="w-full max-w-0 text-sm">
        <div className="flex min-w-0">
          <Link
            to={to}
            state={state}
            className="max-w-[70%] shrink-0 truncate rounded-sm font-medium text-ink"
          >
            {highlights?.subject ? (
              <HighlightedText segments={highlights.subject} />
            ) : (
              email.subject
            )}
          </Link>
          {highlights?.body?.length || email.preview ? (
            <span className="min-w-0 truncate whitespace-pre text-placeholder">
              {' - '}
              {highlights?.body?.length
                ? highlights.body.map((excerpt, i) => (
                    <span key={i}>
                      {i > 0 ? ' … ' : ''}
                      <HighlightedText segments={excerpt} />
                    </span>
                  ))
                : email.preview}
            </span>
          ) : null}
        </div>
      </td>
      <td className="w-px pr-6 pl-4 text-right text-xs whitespace-nowrap text-muted">
        {cells.end}
      </td>
    </tr>
  );
}
