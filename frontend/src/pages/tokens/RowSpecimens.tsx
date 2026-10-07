import { EmailList } from '../../components/emails/EmailList';
import type { EmailListItem } from '../../types/api';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The nearest such weekday at that local time, so the pill reads as the Figma's does. */
function nearest(weekday: number, hours: number, minutes: number, seconds: number): string {
  const date = new Date();
  date.setHours(hours, minutes, seconds, 0);
  const ahead = (weekday - date.getDay() + 7) % 7;
  return new Date(date.getTime() + (ahead > 3 ? ahead - 7 : ahead) * DAY_MS).toISOString();
}

const row = (overrides: Partial<EmailListItem>): EmailListItem => ({
  id: overrides.recipient ?? 'specimen',
  recipient: '',
  subject: '',
  preview: '',
  status: 'scheduled',
  scheduledAt: nearest(2, 9, 15, 12),
  deferredUntil: null,
  sentAt: null,
  failedAt: null,
  failureReason: null,
  sender: { id: 'specimen', email: 'oliver.brown@domain.io', displayName: 'Oliver Brown' },
  campaignId: 'specimen',
  ...overrides,
});

// The Figma's own rows, word for word. It shows names where the application shows addresses.
const SCHEDULED = [
  row({
    recipient: 'John Smith',
    subject: 'Meeting follow-up - Scheduled',
    preview: 'Hi John, just wanted to follow up on our meeting...',
  }),
  row({
    recipient: 'Olive',
    scheduledAt: nearest(4, 20, 15, 12),
    subject: "Ramit, great to meet you - you'll love it",
    preview: 'Hi Olive, just wanted to follow up on our meeting...',
  }),
];
const SENT = [
  row({
    recipient: 'Sarah Wilson',
    status: 'sent',
    sentAt: nearest(2, 9, 15, 14),
    subject: 'Re: Project Update',
    preview: 'Thanks for the update, Sarah. Looks good!',
  }),
  row({
    recipient: 'Support',
    status: 'sent',
    sentAt: nearest(4, 20, 15, 14),
    subject: 'Issue with login',
    preview: 'I am having trouble logging in to the dashboard...',
  }),
];

/**
 * The application's own list, given the Figma's sample rows, at the width the
 * Figma gives it (1148 px), for laying beside the Figma. Unlike the other
 * specimens these are the real components.
 */
export function RowSpecimens() {
  return (
    <div className="w-[71.75rem] space-y-8">
      <div data-specimen="rows-scheduled">
        <EmailList view="scheduled" caption="Scheduled rows from the Figma" emails={SCHEDULED} />
      </div>
      <div data-specimen="rows-sent">
        <EmailList view="sent" caption="Sent rows from the Figma" emails={SENT} />
      </div>
    </div>
  );
}
