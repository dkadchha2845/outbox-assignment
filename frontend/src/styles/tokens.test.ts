// @vitest-environment node
/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COLOR_GROUPS, RADII } from '../pages/tokens/token-list';

/**
 * The rule "no color outside the token set", kept by a test instead of by
 * review. tokens.css removes Tailwind's own palette, so a class such as
 * `bg-gray-100` silently produces nothing; these tests make that loud.
 */
const src = fileURLToPath(new URL('..', import.meta.url));
const TOKENS_FILE = 'styles/tokens.css';

function filesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const sources = filesUnder(src)
  .filter((path) => /\.(tsx?|css)$/.test(path))
  .filter((path) => !/\.test\.tsx?$/.test(path))
  .map((path) => ({ file: relative(src, path), text: readFileSync(path, 'utf8') }));

const tokens = readFileSync(join(src, TOKENS_FILE), 'utf8');
const declared = (prefix: string): string[] =>
  [...tokens.matchAll(new RegExp(`^\\s*--${prefix}-([a-z0-9-]+):`, 'gm'))]
    .map((match) => match[1] ?? '')
    .filter((name) => name !== '');

/** Every place a pattern occurs, as `file: match`, outside the tokens file. */
const occurrences = (pattern: RegExp): string[] =>
  sources
    .filter(({ file }) => file !== TOKENS_FILE)
    .flatMap(({ file, text }) =>
      [...text.matchAll(pattern)].map((match) => `${file}: ${match[0]}`),
    );

describe('design tokens', () => {
  it('are the only place a color is written', () => {
    // #abc, #aabbcc, rgb(...), hsl(...), oklch(...), anywhere but tokens.css.
    const literals = occurrences(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(/g);

    expect(literals).toEqual([]);
  });

  it("leave no room for Tailwind's own palette", () => {
    const palette =
      'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
    const defaults = occurrences(new RegExp(`\\b[a-z-]+-(?:${palette})-\\d{2,3}\\b`, 'g'));

    expect(defaults).toEqual([]);
    // And the theme really does switch it off.
    expect(tokens).toMatch(/--color-\*:\s*initial;/);
  });

  it('are not sidestepped with one-off colors in a class name', () => {
    // bg-[#fff], text-[rgb(...)], border-[color:...]
    const arbitrary = occurrences(/\b[a-z-]+-\[(?:#|rgb|hsl|oklch|color:)[^\]]*\]/g);

    expect(arbitrary).toEqual([]);
  });

  it('are all shown on the token sheet, and the sheet shows nothing else', () => {
    const builtIn = ['white', 'black', 'transparent', 'current'];
    const onSheet = COLOR_GROUPS.flatMap((group) => group.tokens.map((token) => token.name));

    expect([...onSheet].sort()).toEqual(
      declared('color')
        .filter((name) => !builtIn.includes(name))
        .sort(),
    );
    expect([...RADII].sort()).toEqual(declared('radius').sort());
  });

  it('are the only names a class may use for a color, a text size, a radius, or a shadow', () => {
    // A class such as `bg-hover` or `shadow-xl` is valid Tailwind and, with
    // the palette and scales switched off, produces nothing at all: the
    // element is drawn without it and nothing complains. This does.
    const colors = [...declared('color'), 'inherit'];
    const allowed: Record<string, string[]> = {
      bg: [...colors, 'none'],
      text: [
        ...colors,
        ...declared('text'),
        ...['left', 'center', 'right', 'justify', 'wrap', 'nowrap'],
        // Not a class: the CSS property, named in the email body's allowlist.
        'align',
      ],
      border: [...colors, 'b', 't', 'l', 'r', 'x', 'y', 'none', 'collapse', 'separate'],
      outline: [...colors, 'none', 'offset'],
      fill: [...colors, 'none'],
      stroke: [...colors, 'none'],
      decoration: [...colors],
      shadow: [...declared('shadow'), 'none'],
      rounded: [...declared('radius'), 'none', 't', 'b', 'l', 'r', 'tl', 'tr', 'bl', 'br'],
    };
    const classNames = new RegExp(
      `(?<![\\w-])(${Object.keys(allowed).join('|')})-([a-z][a-z0-9-]*)(?![\\w-])`,
      'g',
    );

    const unknown = sources
      .filter(({ file }) => file.endsWith('.tsx') || file.endsWith('.ts'))
      .flatMap(({ file, text }) =>
        [...text.matchAll(classNames)]
          .filter(([, utility = '', name = '']) => {
            const names = allowed[utility] ?? [];
            // `rounded-t-xl`, `border-b-2`, `outline-offset-2`: a side or a part, then a value.
            const [first = '', ...rest] = name.split('-');
            return !(
              names.includes(name) ||
              (names.includes(first) &&
                (rest.length === 0 ||
                  /^\d|^\[/.test(rest.join('-')) ||
                  names.includes(rest.join('-'))))
            );
          })
          .map(([match]) => `${file}: ${match}`),
      );

    expect(unknown).toEqual([]);
  });

  it('each have one value', () => {
    const names = [...tokens.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((match) => match[1]);
    const repeated = names.filter((name, index) => names.indexOf(name) !== index);

    expect(repeated).toEqual([]);
  });
});
