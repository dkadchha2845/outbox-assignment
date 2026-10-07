import { ChevronDown, X } from 'lucide-react';
import { useId, useState } from 'react';
import { cn } from '../../lib/cn';
import type { AddressProblem, ParsedRecipients } from '../../services/recipients';

/** What the server said about the last file uploaded. */
export interface UploadReport {
  fileName: string;
  result: ParsedRecipients;
  /** Addresses from the file that were not in the list already. */
  added: number;
}

const REASONS: Record<AddressProblem, string> = {
  INVALID_SYNTAX: 'Not an email address',
  TOO_LONG: 'Too long to be an email address',
};

const number = (value: number): string => value.toLocaleString('en-US');

function Count({ value, label, tone }: { value: number; label: string; tone: string }) {
  return (
    <div className={cn('flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs', tone)}>
      <dd className="font-semibold">{number(value)}</dd>
      <dt>{label}</dt>
    </div>
  );
}

/**
 * What the server made of an uploaded list (FR-11): how many rows it read,
 * and how many of them were usable, unusable, or repeats, with the unusable
 * rows and the reason for each on request.
 *
 * The counts are the server's, and exact even when the lists under them were
 * cut to their first hundred. One number is kept current here: "valid" goes
 * down when the user removes one of the file's addresses from the To field.
 * Whatever this shows, the server checks the whole list again when the email
 * is scheduled.
 */
export function RecipientSummary({
  report,
  recipients,
  onDismiss,
}: {
  report: UploadReport;
  /** The To field as it is now. */
  recipients: readonly string[];
  onDismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { counts, invalid, duplicates, truncated, valid, detectedColumn } = report.result;

  const current = new Set(recipients);
  const kept = valid.filter((address) => current.has(address)).length;
  const removed = counts.valid - kept;
  const alreadyThere = counts.valid - report.added;
  const hasDetails = invalid.length > 0 || duplicates.length > 0;

  return (
    <section
      aria-label="Uploaded list"
      className="mt-2 ml-[3.375rem] rounded-lg bg-surface px-3.5 py-3 text-sm"
    >
      <div className="flex items-start gap-3">
        <p role="status" className="min-w-0 flex-1 text-ink">
          <span className="font-medium break-all">{report.fileName}</span>
          <span className="text-muted">
            {' · '}
            {number(counts.rows)} {counts.rows === 1 ? 'row' : 'rows'}
            {detectedColumn ? ` · addresses from the “${detectedColumn}” column` : ''}
          </span>
        </p>
        <button
          type="button"
          aria-label="Dismiss the upload summary"
          onClick={onDismiss}
          className="flex size-6 shrink-0 items-center justify-center rounded-full text-icon hover:bg-line hover:text-ink-soft"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      <dl className="mt-2 flex flex-wrap items-center gap-1.5">
        <Count value={kept} label="valid" tone="bg-primary-tint text-ink" />
        <Count
          value={counts.invalid}
          label="invalid"
          tone={counts.invalid > 0 ? 'bg-danger-tint text-danger' : 'bg-sent-tint text-ink-soft'}
        />
        <Count
          value={counts.duplicates}
          label={counts.duplicates === 1 ? 'duplicate' : 'duplicates'}
          tone="bg-sent-tint text-ink-soft"
        />
      </dl>

      {removed > 0 || alreadyThere > 0 ? (
        <p className="mt-2 text-xs text-muted">
          {[
            alreadyThere > 0 ? `${number(alreadyThere)} already in the list` : null,
            removed > 0 ? `${number(removed)} removed by you` : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : null}

      {hasDetails ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
            className="mt-2.5 flex items-center gap-1 rounded-sm text-xs font-semibold text-primary-strong"
          >
            {open ? 'Hide' : 'Show'} the rows that were left out
            <ChevronDown
              className={cn('size-3.5 transition-transform', open && 'rotate-180')}
              aria-hidden
            />
          </button>
          <div id={detailsId} hidden={!open} className="mt-2 max-h-56 space-y-3 overflow-y-auto">
            <Rows
              title="Invalid"
              shown={invalid.length}
              total={counts.invalid}
              truncated={truncated.invalid}
              rows={invalid.map((entry) => ({ ...entry, note: REASONS[entry.reason] }))}
            />
            <Rows
              title="Duplicates"
              shown={duplicates.length}
              total={counts.duplicates}
              truncated={truncated.duplicates}
              rows={duplicates.map((entry) => ({ ...entry, note: 'Repeats an earlier row' }))}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

function Rows({
  title,
  rows,
  shown,
  total,
  truncated,
}: {
  title: string;
  rows: { row: number; value: string; note: string }[];
  shown: number;
  total: number;
  truncated: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <table className="w-full text-left text-xs">
      <caption className="pb-1 text-left font-semibold text-ink">
        {title}
        {/* The space is outside the span: inside it, the table's accessible name loses it. */}
        {truncated ? ' ' : null}
        {truncated ? (
          <span className="font-normal text-muted">
            (the first {number(shown)} of {number(total)})
          </span>
        ) : null}
      </caption>
      <thead className="sr-only">
        <tr>
          <th scope="col">Row</th>
          <th scope="col">Value</th>
          <th scope="col">Reason</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((entry) => (
          <tr key={`${entry.row}:${entry.value}`} className="border-t border-line align-top">
            <td className="w-16 py-1 pr-3 whitespace-nowrap text-muted">Row {number(entry.row)}</td>
            <td className="py-1 pr-3 break-all text-ink">{entry.value || '(empty)'}</td>
            <td className="w-56 py-1 text-muted">{entry.note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
