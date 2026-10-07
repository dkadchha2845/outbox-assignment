import logo from '../../assets/reachinbox-logo.png';
import { cn } from '../../lib/cn';

/**
 * The ReachInbox logo. The Figma draws a placeholder wordmark, "ONB", in its
 * place; the product's own mark is used instead. It is an image with its own
 * colors, so it is an asset and not a token (docs/DESIGN.md, section 7).
 *
 * The file is 425 by 74. The caller gives the height; the width follows.
 */
export function Logo({ className }: { className?: string }) {
  return (
    <img
      src={logo}
      alt="ReachInbox"
      // The file's proportions, so that the space is held before the image arrives.
      width={425}
      height={74}
      className={cn('block w-auto', className)}
    />
  );
}
