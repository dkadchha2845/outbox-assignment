import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import type { EmailListItem } from '../../types/api';
import { EmailRow, type EmailView } from './EmailRow';

/** The four columns of each view, in the order the cells are in. */
const COLUMNS: Record<EmailView, [string, string, string, string]> = {
  scheduled: ['Recipient', 'Scheduled for', 'Subject', 'Status'],
  sent: ['Recipient', 'Status', 'Subject', 'Time'],
};

/**
 * The frame of a list: a table with a caption and column headings that only
 * assistive technology is given, because the Figma draws rows with no header.
 * Its body is whatever the caller puts in it: rows, or skeleton rows.
 */
export function EmailTable({
  view,
  caption,
  busy = false,
  children,
}: {
  view: EmailView;
  caption: string;
  /** Rows are on their way. The ones on screen, if any, stay, dimmed. */
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <table
      aria-busy={busy}
      className={cn('w-full border-collapse text-left transition-opacity', busy && 'opacity-60')}
    >
      <caption className="sr-only">{caption}</caption>
      <thead className="sr-only">
        <tr>
          {COLUMNS[view].map((name) => (
            <th key={name} scope="col">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/**
 * The Scheduled and the Sent list. They are one component: the views differ
 * in which emails they ask for, and in what `view` makes of each row.
 */
export function EmailList({
  view,
  caption,
  emails,
  busy,
}: {
  view: EmailView;
  caption: string;
  emails: EmailListItem[];
  busy?: boolean;
}) {
  return (
    <EmailTable view={view} caption={caption} busy={busy ?? false}>
      {emails.map((email) => (
        <EmailRow key={email.id} email={email} view={view} />
      ))}
    </EmailTable>
  );
}
