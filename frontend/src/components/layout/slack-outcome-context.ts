import { createContext, useContext } from 'react';

/** How the last attempt to connect Slack failed, if it did, and the way to dismiss that. */
export interface SlackOutcomeState {
  error: string | null;
  dismiss: () => void;
}

/**
 * The outcome is read from the address by the shell (useSlackOutcome), which
 * is always there, and shown by the Slack section, which on a narrow window
 * is not there until the drawer is opened.
 */
export const SlackOutcomeContext = createContext<SlackOutcomeState>({
  error: null,
  dismiss: () => {},
});

export const useSlackOutcomeContext = (): SlackOutcomeState => useContext(SlackOutcomeContext);
