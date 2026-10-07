import type { Editor } from '@tiptap/react';
import { act, screen } from '@testing-library/react';

/**
 * The Tiptap editor behind the "Message" field. Tiptap hangs it on the
 * editable element, which is how a test gets hold of it: jsdom has no layout
 * and cannot turn key presses into text the way a browser does, so tests
 * write through the editor's own commands, which is what a key press does.
 */
export function messageEditor(): Editor {
  const element = screen.getByRole('textbox', { name: 'Message' });
  return (element as HTMLElement & { editor: Editor }).editor;
}

/**
 * Types `text` at the cursor.
 *
 * Without the editor's `focus()` command, on purpose: Tiptap focuses on the
 * next animation frame, and a test that had gone on to another field by then
 * would have the focus taken from it and its typing land in the message.
 */
export function writeMessage(text: string): void {
  act(() => {
    messageEditor().commands.insertContent(text);
  });
}

/** Selects everything in the message. */
export function selectMessage(): void {
  act(() => {
    messageEditor().commands.selectAll();
  });
}
