import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { messageEditor, selectMessage, writeMessage } from '../../test/editor';
import { RichTextEditor } from './RichTextEditor';

function setup(value = '') {
  const onChange = vi.fn<(html: string) => void>();
  const onBlur = vi.fn();
  render(<RichTextEditor value={value} onChange={onChange} onBlur={onBlur} describedBy="err" />);
  return { onChange, onBlur, html: () => onChange.mock.lastCall?.[0] };
}
const tool = (name: string) => screen.getByRole('button', { name });
/** Opens one of the toolbar's two menus and picks an entry. */
async function choose(menu: string, entry: string) {
  await userEvent.click(tool(menu));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: entry }));
}

describe('RichTextEditor', () => {
  it('is a labelled multi-line text field with a formatting toolbar', () => {
    setup();
    const field = screen.getByRole('textbox', { name: 'Message' });

    expect(field).toHaveAttribute('aria-multiline', 'true');
    expect(field).toHaveAttribute('contenteditable', 'true');
    expect(field).toHaveAttribute('aria-describedby', 'err');
    expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeInTheDocument();
  });

  it('has the Figma’s tools, in its order', () => {
    setup();
    const names = [...screen.getByRole('toolbar').querySelectorAll('button')].map((button) =>
      button.getAttribute('aria-label'),
    );

    expect(names).toEqual([
      'Undo',
      'Redo',
      'Text size',
      'Bold',
      'Italic',
      'Underline',
      'Alignment',
      'Numbered list',
      'Bulleted list',
      'Indent less',
      'Indent more',
      'Quote',
      'Remove formatting',
      'Strikethrough',
    ]);
  });

  it('gives the message as HTML as it is written', () => {
    const { html } = setup();

    writeMessage('Hello Ada');

    expect(html()).toBe('<p>Hello Ada</p>');
  });

  it('starts with the message it is given', () => {
    setup('<p>Draft</p>');

    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveTextContent('Draft');
  });

  it('gives an empty string, not an empty paragraph, when everything is deleted', () => {
    const { html } = setup();
    writeMessage('Hello');

    selectMessage();
    act(() => {
      messageEditor().commands.deleteSelection();
    });

    expect(html()).toBe('');
  });

  it('tells the form when the field is left', () => {
    const { onBlur } = setup();
    writeMessage('Hello');

    act(() => {
      messageEditor().commands.blur();
    });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Message' }));

    expect(onBlur).toHaveBeenCalled();
  });
});

describe('formatting from the toolbar', () => {
  it.each([
    ['Bold', '<p><strong>Hello</strong></p>'],
    ['Italic', '<p><em>Hello</em></p>'],
    ['Underline', '<p><u>Hello</u></p>'],
    ['Strikethrough', '<p><s>Hello</s></p>'],
    ['Bulleted list', '<ul><li><p>Hello</p></li></ul>'],
    ['Numbered list', '<ol><li><p>Hello</p></li></ol>'],
    ['Quote', '<blockquote><p>Hello</p></blockquote>'],
  ])('%s turns the selection into %s, and shows as pressed', async (name, expected) => {
    const { html } = setup();
    writeMessage('Hello');
    selectMessage();
    expect(tool(name)).toHaveAttribute('aria-pressed', 'false');

    await userEvent.click(tool(name));

    expect(html()).toBe(expected);
    expect(tool(name)).toHaveAttribute('aria-pressed', 'true');
  });

  it('takes a format off again on a second press', async () => {
    const { html } = setup();
    writeMessage('Hello');
    selectMessage();

    await userEvent.click(tool('Bold'));
    await userEvent.click(tool('Bold'));

    expect(html()).toBe('<p>Hello</p>');
    expect(tool('Bold')).toHaveAttribute('aria-pressed', 'false');
  });

  it.each([
    ['Large heading', '<h1>Hello</h1>'],
    ['Heading', '<h2>Hello</h2>'],
    ['Small heading', '<h3>Hello</h3>'],
  ])('sets the text size to "%s"', async (entry, expected) => {
    const { html } = setup();
    writeMessage('Hello');

    await choose('Text size', entry);

    expect(html()).toBe(expected);
  });

  it('sets a heading back to normal text', async () => {
    const { html } = setup('<h2>Hello</h2>');
    selectMessage();

    await choose('Text size', 'Normal text');

    expect(html()).toBe('<p>Hello</p>');
  });

  it.each([
    ['Align center', 'center'],
    ['Align right', 'right'],
    ['Justify', 'justify'],
  ])('aligns a paragraph with "%s"', async (entry, align) => {
    const { html } = setup();
    writeMessage('Hello');

    await choose('Alignment', entry);

    expect(html()).toBe(`<p style="text-align: ${align};">Hello</p>`);
  });

  it('indents a list item under the one before it, and back', async () => {
    const { html } = setup('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
    act(() => {
      messageEditor().chain().focus('end').run();
    });

    await userEvent.click(tool('Indent more'));
    expect(html()).toBe('<ul><li><p>one</p><ul><li><p>two</p></li></ul></li></ul>');

    await userEvent.click(tool('Indent less'));
    expect(html()).toBe('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
  });

  it('offers no indent outside a list', () => {
    setup();
    writeMessage('Hello');

    expect(tool('Indent more')).toBeDisabled();
    expect(tool('Indent less')).toBeDisabled();
  });

  it('removes all formatting from the selection', async () => {
    const { html } = setup('<h2 style="text-align: center"><strong><em>Hello</em></strong></h2>');
    selectMessage();

    await userEvent.click(tool('Remove formatting'));

    expect(html()).toBe('<p>Hello</p>');
  });

  it('undoes and redoes, and offers neither when there is nothing to undo or redo', async () => {
    const { html } = setup();
    expect(tool('Undo')).toBeDisabled();
    expect(tool('Redo')).toBeDisabled();
    writeMessage('Hello');
    expect(tool('Undo')).toBeEnabled();

    await userEvent.click(tool('Undo'));
    expect(html()).toBe('');
    expect(tool('Redo')).toBeEnabled();

    await userEvent.click(tool('Redo'));
    expect(html()).toBe('<p>Hello</p>');
  });
});

describe('formatting from the keyboard', () => {
  it.each([
    ['b', '<p><strong>Hello</strong></p>'],
    ['i', '<p><em>Hello</em></p>'],
    ['u', '<p><u>Hello</u></p>'],
  ])('Ctrl+%s formats the selection', (key, expected) => {
    const { html } = setup();
    writeMessage('Hello');
    selectMessage();

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key, ctrlKey: true });

    expect(html()).toBe(expected);
  });

  it('Ctrl+Z undoes', () => {
    const { html } = setup();
    writeMessage('Hello');

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), {
      key: 'z',
      ctrlKey: true,
    });

    expect(html()).toBe('');
  });
});

describe('what the editor cannot write, because the server would remove it', () => {
  const stored = (html: string) => {
    act(() => {
      messageEditor().commands.setContent(html, { emitUpdate: true });
    });
    return messageEditor().getHTML();
  };

  it('keeps no code block, rule, image, or table from pasted content', () => {
    setup();

    const html = stored(
      '<pre><code>x = 1</code></pre><hr><p>kept <code>inline</code></p><img src="https://x.example/p.gif"><table><tr><td>cell</td></tr></table>',
    );

    expect(html).not.toMatch(/<(pre|code|hr|img|table|td)\b/);
    expect(html).toContain('kept inline');
  });

  it('keeps no script, style, or event handler', () => {
    setup();

    const html = stored('<p onclick="alert(1)" style="color:red">hi</p><script>alert(2)</script>');

    expect(html).toBe('<p>hi</p>');
  });

  it('keeps a link to a web address, and drops one to a script', () => {
    setup();

    const html = stored(
      '<p><a href="https://example.com/plan">plan</a> <a href="javascript:alert(1)">bad</a></p>',
    );

    expect(html).toContain('href="https://example.com/plan"');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('bad');
  });
});
