import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** What a field says when its value is not acceptable. Tied to the field by `id`. */
export function FieldError({ id, children }: { id: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-1 text-xs text-danger">
      {children}
    </p>
  );
}

/**
 * One row of the Compose form as the Figma draws To and Subject: the label
 * at the left, the field beside it, and a hairline under both. `end` is what
 * sits at the right of the row ("Upload List").
 */
export function FieldRow({
  label,
  htmlFor,
  children,
  end,
  error,
  errorId,
  underline = true,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
  end?: ReactNode;
  error?: ReactNode;
  errorId: string;
  underline?: boolean;
}) {
  return (
    <div>
      <div
        className={cn(
          'flex min-h-14 items-center',
          underline && 'border-b',
          underline && (error ? 'border-danger' : 'border-line'),
        )}
      >
        <label htmlFor={htmlFor} className="w-[3.375rem] shrink-0 text-sm text-ink">
          {label}
        </label>
        <div className="min-w-0 flex-1">{children}</div>
        {end}
      </div>
      <div className="pl-[3.375rem]">
        <FieldError id={errorId}>{error}</FieldError>
      </div>
    </div>
  );
}
