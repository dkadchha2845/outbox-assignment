import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('joins class names', () => {
    expect(cn('flex', 'items-center')).toBe('flex items-center');
  });

  it('leaves out whatever is not a class name', () => {
    const active = false as boolean;

    expect(cn('flex', active && 'bg-primary-tint', null, undefined, '', 0)).toBe('flex');
  });

  it('takes arrays and objects, as clsx does', () => {
    expect(cn(['flex', 'gap-2'], { 'font-bold': true, italic: false })).toBe(
      'flex gap-2 font-bold',
    );
  });

  it('lets the later of two conflicting utilities win', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
    expect(cn('text-sm text-muted', 'text-base')).toBe('text-muted text-base');
  });

  it("knows this project's text sizes from its text colors", () => {
    // A size and a color are different things: both stay.
    expect(cn('text-body', 'text-ink')).toBe('text-body text-ink');
    expect(cn('text-muted', 'text-display')).toBe('text-muted text-display');
    // Two sizes conflict, and two colors conflict.
    expect(cn('text-sm', 'text-title')).toBe('text-title');
    expect(cn('text-2xs', 'text-label')).toBe('text-label');
    expect(cn('text-heading', 'text-ink')).toBe('text-heading text-ink');
    expect(cn('text-ink', 'text-primary')).toBe('text-primary');
  });

  it("lets a caller's className override a component's own", () => {
    const button = (className?: string) => cn('rounded-full bg-white px-4', className);

    expect(button('bg-primary')).toBe('rounded-full px-4 bg-primary');
    expect(button()).toBe('rounded-full bg-white px-4');
  });
});
