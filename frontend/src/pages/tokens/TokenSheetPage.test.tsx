import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { accessibilityViolations } from '../../test/a11y';
import { fakeApi, jsonResponse, renderApp } from '../../test/app';
import { COLOR_GROUPS, RADII } from './token-list';

/**
 * The token sheet is a development tool: the page the tokens were compared
 * with the Figma on (docs/DESIGN.md). It is not in a production build, so it
 * breaks unseen. This draws it.
 */
describe('the token sheet (/tokens)', () => {
  const open = async () => {
    fakeApi({
      'GET /api/auth/me': () =>
        jsonResponse(401, { success: false, error: { code: 'UNAUTHENTICATED', message: 'x' } }),
    });
    renderApp('/tokens');
    return screen.findByRole('heading', { level: 1, name: 'Design tokens' });
  };

  it('opens without a session, and names every color token and every radius', async () => {
    await open();

    for (const token of COLOR_GROUPS.flatMap((group) => group.tokens)) {
      expect(screen.getAllByText(token.name, { exact: false }).length).toBeGreaterThan(0);
    }
    for (const radius of RADII) {
      expect(screen.getAllByText(new RegExp(`\\b${radius}\\b`)).length).toBeGreaterThan(0);
    }
  });

  it('draws the specimens: the application’s own rows in both views', async () => {
    await open();

    expect(screen.getByRole('table', { name: /scheduled/i })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: /sent/i })).toBeInTheDocument();
  });

  it('has nothing axe objects to', async () => {
    await open();

    expect(await accessibilityViolations()).toEqual([]);
  });
});
