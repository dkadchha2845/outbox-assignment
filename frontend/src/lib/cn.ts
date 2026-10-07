import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Joins class names, dropping the falsy ones, and settles conflicts between
 * Tailwind utilities in favor of the one that comes last.
 *
 *   cn('px-2 text-sm', isActive && 'bg-green-50', className)
 *
 * The second part is what lets a component take a `className` from its caller
 * and have it win: `cn('px-2', 'px-4')` is `px-4`, where plain concatenation
 * would leave both and let the order in the stylesheet decide.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
