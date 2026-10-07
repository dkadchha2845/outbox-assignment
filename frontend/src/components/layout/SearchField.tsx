import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { MAX_QUERY_LENGTH, useListFilters } from '../../hooks/useSearchParamsState';

/** How long after the last keystroke the query is written to the address. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * The Figma's search field. What is typed becomes `?q=` in the address, and
 * the list under it reads the address: this field holds nothing but the text
 * on its way there.
 *
 * The text is written a moment after the last keystroke, so that a word is
 * one search and not one for each letter, and it replaces the current history
 * entry, so that Back leaves the search. Enter writes at once. The cross, and
 * Escape, clear it.
 */
export function SearchField({ label }: { label: string }) {
  const { filters, set } = useListFilters();
  const { q } = filters;
  const [text, setText] = useState(q);
  const input = useRef<HTMLInputElement>(null);

  // The address changed from somewhere else (Back, a link, "Clear search"): show what it says.
  // While the user is typing, the address only ever catches up with the field, and is ignored.
  const [seen, setSeen] = useState(q);
  if (seen !== q) {
    setSeen(q);
    if (text.trim() !== q) setText(q);
  }

  const pending = text.trim();
  useEffect(() => {
    if (pending === q) return;
    // A delay before one write to the address bar. Nothing is scheduled by it.
    const timer = setTimeout(() => set({ q: pending }, { replace: true }), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [pending, q, set]);

  const clear = () => {
    setText('');
    set({ q: '' }, { replace: true });
    input.current?.focus();
  };

  return (
    <div
      role="search"
      className="flex h-(--size-search) w-full max-w-[42rem] min-w-0 items-center gap-2 rounded-full bg-surface pr-1.5 pl-4 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary"
    >
      <Search className="size-4 shrink-0 text-icon" aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder="Search"
        value={text}
        maxLength={MAX_QUERY_LENGTH}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') set({ q: pending }, { replace: true });
          else if (event.key === 'Escape' && text !== '') clear();
        }}
        // The field has its own cross and its own focus ring; the browser's are switched off.
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-placeholder [&::-webkit-search-cancel-button]:appearance-none"
      />
      {text !== '' ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={clear}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-icon transition-colors hover:bg-line hover:text-ink-soft"
        >
          <X className="size-4" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
