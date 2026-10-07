// @vitest-environment node
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Contrast, by arithmetic. The test environment draws nothing, so axe cannot
 * measure it there; but every color is a token, and which token is written
 * on which is known. This computes the WCAG 2.1 ratio of each such pair from
 * tokens.css itself, so that changing a token to a value that no longer
 * reads fails here.
 */
const tokens = readFileSync(fileURLToPath(new URL('./tokens.css', import.meta.url)), 'utf8');

function color(name: string): [number, number, number] {
  const hex = new RegExp(`--color-${name}:\\s*#([0-9a-f]{6})\\b`, 'i').exec(tokens)?.[1];
  if (!hex) throw new Error(`No hex value for --color-${name} in tokens.css`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

/** Relative luminance, as WCAG defines it. */
function luminance(name: string): number {
  const [r, g, b] = color(name).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(text: string, background: string): number {
  const [light, dark] = [luminance(text), luminance(background)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

/** Text of ordinary size needs 4.5:1 (WCAG 2.1, 1.4.3, level AA). */
const AA = 4.5;

describe('text contrast of the token pairs in use', () => {
  it.each([
    // [text, background, where]
    ['ink', 'canvas', 'nearly everything'],
    ['ink', 'surface', 'the user card, a hovered row, the search field'],
    ['ink', 'primary-tint', 'the active sidebar entry, chips, a search match'],
    ['ink', 'surface-sunken', 'the editor'],
    ['ink', 'surface-neutral', 'the From select'],
    ['ink-soft', 'canvas', 'sidebar entries, popover items'],
    ['ink-soft', 'surface', 'a hovered sidebar entry'],
    ['ink-soft', 'sent-tint', 'the "Sent" and "Connected" pills'],
    ['muted', 'canvas', 'secondary text, notes under the Slack row'],
    ['muted', 'surface', 'the email under the user’s name, a hovered row’s time'],
    ['time', 'time-tint', 'the time pill'],
    ['danger', 'canvas', 'a validation message, a failed delivery'],
    ['danger', 'danger-tint', 'an error message, the "Failed" pill'],
    ['primary-strong', 'canvas', 'green text the application adds: "Connect", "Send test message"'],
    ['primary-strong', 'primary-tint', 'the same, hovered'],
    ['primary-strong', 'surface', 'the same, on a grey surface'],
    ['white', 'ink', 'a toast’s title'],
    ['line', 'ink', 'a toast’s second line'],
  ] as const)('%s on %s (%s)', (text, background, _where) => {
    expect(ratio(text, background)).toBeGreaterThanOrEqual(AA);
  });

  it('is below AA only where the Figma itself is, and by the amounts recorded', () => {
    // The design's own choices, followed as drawn (docs/DESIGN.md, section 3).
    // They are written down here so that they cannot grow in number unnoticed,
    // and so that none of them gets worse.
    const drawnByTheFigma = [
      ['primary', 'canvas', 3.2], // the labels of "Compose", "Send", "Done"
      ['white', 'avatar', 2.1], // initials on the green avatar
      ['placeholder', 'canvas', 2.5], // placeholders, the preview in a row
      ['faint', 'canvas', 2.0], // "CORE"
      ['icon', 'canvas', 2.6], // chevrons, the filter and refresh icons
    ] as const;

    for (const [text, background, atLeast] of drawnByTheFigma) {
      const measured = ratio(text, background);
      expect(measured, `${text} on ${background}`).toBeGreaterThanOrEqual(atLeast);
      expect(
        measured,
        `${text} on ${background} now passes: move it to the list above`,
      ).toBeLessThan(AA);
    }
  });
});
