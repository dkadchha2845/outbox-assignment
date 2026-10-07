import * as Popover from '@radix-ui/react-popover';
import { Calendar, Clock } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { formatDayTime, timeZoneLabel } from '../../lib/date';
import { fromLocalInputValue, sendLaterPresets, toLocalInputValue } from '../../lib/send-later';
import { dialogButton } from '../ui/Dialog';
import { composeSchema } from './compose-schema';

/** The form's own rule for a start time, so that the popover and the form cannot disagree. */
const problemWith = (at: Date): string | null => {
  const result = composeSchema().shape.startAt.safeParse(at);
  return result.success ? null : (result.error.issues[0]?.message ?? 'Choose another time');
};

/**
 * The Figma's "Send Later" popover, opened from the clock in the header: a
 * date-and-time field, four presets for tomorrow, and Cancel and Done. A
 * choice takes effect on Done; Cancel, Escape, and a click outside leave the
 * start time as it was.
 *
 * Times are the user's own, and the popover names the zone they are in. The
 * server is sent the moment itself, in UTC.
 */
export function SendLaterPopover({
  value,
  onChange,
  children,
}: {
  /** When the first email goes out. Null means now. */
  value: Date | null;
  onChange: (startAt: Date | null) => void;
  /** The Send button. The popover hangs from the clock and it together, as in the Figma. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Date | null>(value);
  const [problem, setProblem] = useState<string | null>(null);
  const fieldId = useId();
  const presets = sendLaterPresets(new Date());

  const done = () => {
    if (!draft) return setProblem('Pick a date and time, or choose one below');
    const found = problemWith(draft);
    if (found) return setProblem(found);
    onChange(draft);
    setOpen(false);
  };

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        // Each opening starts from the time in force, not from an abandoned choice.
        if (next) {
          setDraft(value);
          setProblem(null);
        }
        setOpen(next);
      }}
    >
      <Popover.Anchor className="flex items-center">
        <Popover.Trigger
          aria-label={
            value ? `Send later: ${formatDayTime(value.toISOString())}. Change` : 'Send later'
          }
          title="Send later"
          className={cn(
            'flex size-8 items-center justify-center rounded-full transition-colors hover:bg-surface',
            // Green once a time is set, as in the Figma's third Compose frame.
            value ? 'text-primary' : 'text-icon hover:text-ink-soft',
          )}
        >
          <Clock className="size-5" aria-hidden />
        </Popover.Trigger>
        {children}
      </Popover.Anchor>

      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={22}
          aria-label="Send later"
          className="z-50 w-80 rounded-xl bg-canvas p-4 shadow-popover outline-none"
        >
          <h2 className="text-base text-ink">Send Later</h2>

          <label htmlFor={fieldId} className="sr-only">
            Pick date &amp; time
          </label>
          <div className="relative mt-3 border-b border-line">
            <input
              id={fieldId}
              type="datetime-local"
              value={draft ? toLocalInputValue(draft) : ''}
              min={toLocalInputValue(new Date())}
              aria-invalid={problem !== null}
              aria-describedby={`${fieldId}-problem ${fieldId}-zone`}
              onChange={(event) => {
                setDraft(fromLocalInputValue(event.target.value));
                setProblem(null);
              }}
              className={cn(
                'h-9 w-full bg-transparent pr-7 text-sm text-ink outline-none',
                // The browser's own calendar button is kept, invisible, over the Figma's icon,
                // so that a click on the icon opens the browser's picker.
                '[&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:right-0 [&::-webkit-calendar-picker-indicator]:size-7 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0',
              )}
            />
            <Calendar
              className="pointer-events-none absolute top-2.5 right-1 size-4 text-icon"
              aria-hidden
            />
          </div>
          {problem ? (
            <p id={`${fieldId}-problem`} role="alert" className="mt-1.5 text-xs text-danger">
              {problem}
            </p>
          ) : null}

          <ul aria-label="Suggested times" className="mt-2">
            {presets.map((preset) => {
              const chosen = draft?.getTime() === preset.at.getTime();
              return (
                <li key={preset.label}>
                  <button
                    type="button"
                    aria-pressed={chosen}
                    onClick={() => {
                      setDraft(preset.at);
                      setProblem(null);
                    }}
                    className={cn(
                      '-mx-2 flex h-[2.1875rem] w-[calc(100%+1rem)] items-center rounded-lg px-2 text-sm text-ink-soft transition-colors hover:bg-surface',
                      chosen && 'bg-primary-tint font-medium text-ink',
                    )}
                  >
                    {preset.label}
                  </button>
                </li>
              );
            })}
          </ul>

          <p id={`${fieldId}-zone`} className="mt-3 text-xs text-muted">
            Times are in your time zone, {timeZoneLabel()}.
          </p>

          <div className="mt-4 flex items-center justify-end gap-2">
            {value ? (
              <button
                type="button"
                className={cn(dialogButton.quiet, 'mr-auto -ml-2 text-primary-strong')}
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
              >
                Send now instead
              </button>
            ) : null}
            <Popover.Close className={dialogButton.quiet}>Cancel</Popover.Close>
            <button type="button" className={dialogButton.primary} onClick={done}>
              Done
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
