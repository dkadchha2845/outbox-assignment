import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge has to know which `text-*` classes are sizes and which are
 * colors, or it takes `text-body` and `text-ink` for two colors and drops the
 * first. These are the size names of this project's theme (tokens.css).
 */
const merge = extendTailwindMerge({
  extend: {
    theme: { text: ['2xs', 'label', 'xs', 'sm', 'body', 'base', 'heading', 'title', 'display'] },
  },
});

/**
 * Joins class names, dropping the falsy ones, and settles conflicts between
 * Tailwind utilities in favor of the one that comes last.
 *
 *   cn('px-2 text-sm', isActive && 'bg-primary-tint', className)
 *
 * The second part is what lets a component take a `className` from its caller
 * and have it win: `cn('px-2', 'px-4')` is `px-4`, where plain concatenation
 * would leave both and let the order in the stylesheet decide.
 */
export function cn(...inputs: ClassValue[]): string {
  return merge(clsx(inputs));
}
