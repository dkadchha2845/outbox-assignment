import { X } from 'lucide-react';
import { useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { enterAddresses } from '../../lib/recipients';

/** How many chips are shown before the rest collapse into "+N", as in the Figma. */
export const VISIBLE_CHIPS = 3;
/** A list this long is not drawn in full even when opened: thousands of chips help nobody. */
const MAX_CHIPS_DRAWN = 300;

/** What ends one address and starts the next: a comma, a semicolon, or any white space. */
const SEPARATOR = /[\s,;]/;

const chip =
  'inline-flex h-7 max-w-full items-center rounded-full border border-primary bg-primary-tint text-sm text-black';

const count = (value: number): string => value.toLocaleString('en-US');

/**
 * The "To" field: the recipients as the Figma's green chips, and a text field
 * after them for typing more. An address is added on Enter, on a comma, a
 * semicolon, or a space after it, on a paste, and on leaving the field; what
 * is not an address stays in the field and is reported through `onProblem`.
 */
export function RecipientInput({
  id,
  value,
  onChange,
  onBlur,
  onProblem,
  invalid,
  describedBy,
}: {
  id: string;
  value: string[];
  onChange: (recipients: string[]) => void;
  onBlur: () => void;
  /** What is wrong with what was typed, or null once it is put right. */
  onProblem: (message: string | null) => void;
  invalid: boolean;
  describedBy: string;
}) {
  const [draft, setDraft] = useState('');
  const [expanded, setExpanded] = useState(false);

  /** Takes the addresses out of `text`, and leaves in the field what is not one. */
  const enter = (text: string) => {
    const { added, rejected } = enterAddresses(text, value);
    if (added.length > 0) onChange([...value, ...added]);
    setDraft(rejected.join(' '));
    onProblem(
      rejected.length === 0
        ? null
        : rejected.length === 1
          ? `“${rejected[0]}” is not an email address.`
          : `${rejected.length} of these are not email addresses: ${rejected.slice(0, 5).join(', ')}${rejected.length > 5 ? ', …' : ''}`,
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      // Enter adds the address. It must not submit the form.
      event.preventDefault();
      enter(draft);
    } else if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    enter(`${draft} ${event.clipboardData.getData('text')}`);
  };

  const shown = expanded ? value.slice(0, MAX_CHIPS_DRAWN) : value.slice(0, VISIBLE_CHIPS);
  const hidden = value.length - shown.length;

  return (
    <div className="flex min-h-[3.4375rem] flex-wrap items-center gap-1 py-2.5 pl-2.5">
      <ul
        aria-label="Recipients"
        className={expanded ? 'flex max-h-40 flex-wrap gap-1 overflow-y-auto' : 'contents'}
      >
        {shown.map((address) => (
          <li key={address} className={`${chip} pr-1 pl-2.5`}>
            <span className="truncate">{address}</span>
            <button
              type="button"
              aria-label={`Remove ${address}`}
              onClick={() => onChange(value.filter((other) => other !== address))}
              className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-ink-soft hover:bg-canvas"
            >
              <X className="size-3" aria-hidden />
            </button>
          </li>
        ))}
        {expanded && hidden > 0 ? (
          <li className="flex h-7 items-center px-1 text-xs text-muted">
            and {count(hidden)} more
          </li>
        ) : null}
      </ul>

      {value.length > VISIBLE_CHIPS ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded ? 'Show fewer recipients' : `Show all ${count(value.length)} recipients`
          }
          onClick={() => setExpanded(!expanded)}
          className={`${chip} px-2.5 hover:bg-canvas`}
        >
          {expanded ? 'Show fewer' : `+${count(hidden)}`}
        </button>
      ) : null}

      <input
        id={id}
        type="text"
        inputMode="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={draft}
        placeholder={value.length === 0 ? 'recipient@example.com' : ''}
        aria-invalid={invalid}
        aria-describedby={describedBy}
        onChange={(event) => {
          const text = event.target.value;
          // A separator ends an address. It is looked for in the text, not in
          // the key that was pressed: a phone's keyboard, dictation, and
          // autofill put text in the field without pressing keys.
          if (SEPARATOR.test(text)) return enter(text);
          setDraft(text);
          if (text === '') onProblem(null);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => {
          if (draft.trim() !== '') enter(draft);
          onBlur();
        }}
        className="h-7 min-w-24 flex-1 bg-transparent text-base text-ink outline-none"
      />
    </div>
  );
}
