import { describe, expect, it } from 'vitest';
import { cn } from './cn';

describe('cn', () => {
  it('joins class names', () => {
    expect(cn('flex', 'items-center')).toBe('flex items-center');
  });

  it('leaves out whatever is not a class name', () => {
    const active = false as boolean;

    expect(cn('flex', active && 'bg-green-50', null, undefined, '', 0)).toBe('flex');
  });

  it('takes arrays and objects, as clsx does', () => {
    expect(cn(['flex', 'gap-2'], { 'font-bold': true, italic: false })).toBe(
      'flex gap-2 font-bold',
    );
  });

  it('lets the later of two conflicting utilities win', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
    expect(cn('text-sm text-gray-500', 'text-base')).toBe('text-gray-500 text-base');
  });

  it("lets a caller's className override a component's own", () => {
    const button = (className?: string) => cn('rounded-full bg-white px-4', className);

    expect(button('bg-green-600')).toBe('rounded-full px-4 bg-green-600');
    expect(button()).toBe('rounded-full bg-white px-4');
  });
});
