import axe from 'axe-core';

/**
 * What Radix puts behind an open menu or dialog, and around a popover.
 *
 * While a modal layer is open Radix marks everything else `aria-hidden`
 * (and `data-aria-hidden`), including the two invisible "focus guards" it
 * adds at the edges of the document, and keeps the keyboard out with a focus
 * trap, not by making each control unfocusable. axe cannot see a focus trap,
 * so it reports the hidden page as "hidden but focusable"
 * (`aria-hidden-focus`), and, with the page's landmarks hidden, reports what
 * is left as "outside any landmark" (`region`). Those two findings, on those
 * nodes only, are left out here. What they would mean if true, that the
 * keyboard can reach the page behind a modal, is tested directly
 * (focus-trap.test.tsx).
 */
const BEHIND_A_RADIX_LAYER =
  '[data-aria-hidden], [data-radix-focus-guard], [data-radix-popper-content-wrapper]';
const ARTEFACTS_OF_A_LAYER = new Set(['aria-hidden-focus', 'region']);

const isArtefact = (rule: string, selector: string): boolean => {
  if (!ARTEFACTS_OF_A_LAYER.has(rule)) return false;
  // A layer is open if anything is marked as being behind one.
  if (rule === 'region' && document.querySelector('[data-aria-hidden]')) return true;
  return document.querySelector(selector)?.closest(BEHIND_A_RADIX_LAYER) !== null;
};

/**
 * What axe finds wrong with the page as it stands, one line for each rule
 * broken: `label (critical): Form elements must have labels — select#x`.
 * An empty list is a pass.
 *
 * The whole document is checked, not a container: menus, popovers, dialogs
 * and toasts are drawn outside the application's root.
 *
 * One rule is off. jsdom lays nothing out and paints nothing, so axe cannot
 * measure contrast here; it would report every text as "needs review" and
 * pass. Contrast is checked by arithmetic on the tokens (contrast.test.ts)
 * and by axe in a real browser (docs/QA_CHECKLIST.md).
 */
export async function accessibilityViolations(): Promise<string[]> {
  const { violations } = await axe.run(document.body, {
    rules: { 'color-contrast': { enabled: false } },
    resultTypes: ['violations'],
  });
  return violations.flatMap((violation) => {
    const nodes = violation.nodes
      .map((node) => node.target.join(' '))
      .filter((selector) => !isArtefact(violation.id, selector));
    return nodes.length === 0
      ? []
      : [
          `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help} — ${nodes.join(', ')}`,
        ];
  });
}
