import type { UseFormRegisterReturn } from 'react-hook-form';
import { cn } from '../../lib/cn';

/**
 * One of the Figma's two number boxes ("Delay between 2 emails", "Hourly
 * Limit"): the label, then a 71 x 40 box with a hairline border.
 */
export function NumberField({
  id,
  label,
  registration,
  step,
  min,
  max,
  hint,
  invalid,
  labelGap = 'mr-[0.9375rem]',
}: {
  id: string;
  label: string;
  registration: UseFormRegisterReturn;
  step: number | 'any';
  min?: number | undefined;
  max?: number | undefined;
  /** The allowed range, in words, for the tooltip and for screen readers. */
  hint?: string | undefined;
  invalid: boolean;
  /** The space between the label and the box, which the Figma draws differently for the two. */
  labelGap?: string;
}) {
  return (
    <div className="flex items-center">
      <label htmlFor={id} className={cn('text-sm whitespace-nowrap text-ink', labelGap)}>
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        max={max}
        placeholder="00"
        title={hint}
        aria-invalid={invalid}
        aria-describedby={`${id}-error${hint ? ` ${id}-hint` : ''}`}
        className={cn(
          'h-10 w-[4.4375rem] rounded-md border bg-canvas px-2.5 text-sm text-ink outline-none placeholder:text-placeholder',
          // The browser's spinner buttons do not fit a box this small.
          '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
          invalid ? 'border-danger' : 'border-line focus:border-primary',
        )}
        {...registration}
      />
      {hint ? (
        <span id={`${id}-hint`} className="sr-only">
          {hint}
        </span>
      ) : null}
    </div>
  );
}
