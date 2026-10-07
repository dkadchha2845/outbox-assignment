import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EmailBody, safeHref } from './EmailBody';

/** The body as it ends up in the page. */
function shown(html: string): HTMLElement {
  const { container } = render(<EmailBody html={html} />);
  return container.querySelector('.email-body') as HTMLElement;
}

describe('EmailBody: what the editor can write', () => {
  it('keeps paragraphs, line breaks, and the four kinds of emphasis', () => {
    const body = shown(
      '<p>Hi <strong>Ada</strong>, <em>just</em> <u>checking</u> <s>in</s>.<br>Oliver</p>',
    );

    expect(body.innerHTML).toBe(
      '<p>Hi <strong>Ada</strong>, <em>just</em> <u>checking</u> <s>in</s>.<br>Oliver</p>',
    );
  });

  it('keeps headings, lists, and quotes', () => {
    const body = shown(
      '<h1>One</h1><h2>Two</h2><h3>Three</h3><ul><li>a</li></ul><ol><li>b</li></ol><blockquote><p>q</p></blockquote>',
    );

    expect(body.innerHTML).toBe(
      '<h1>One</h1><h2>Two</h2><h3>Three</h3><ul><li>a</li></ul><ol><li>b</li></ol><blockquote><p>q</p></blockquote>',
    );
  });

  it('keeps an empty paragraph, which is a blank line the writer left', () => {
    expect(shown('<p>a</p><p></p><p>b</p>').querySelectorAll('p')).toHaveLength(3);
  });

  it.each(['left', 'right', 'center', 'justify'])('keeps a block aligned %s', (align) => {
    const paragraph = shown(`<p style="text-align: ${align}">x</p>`).querySelector('p');

    expect(paragraph).toHaveClass(`text-${align}`);
    // As a class from this application's stylesheet. The style attribute itself is not carried over.
    expect(paragraph).not.toHaveAttribute('style');
  });

  it('opens a link in a new tab that cannot reach back into this one', () => {
    shown('<p><a href="https://example.com/plan?x=1">the plan</a></p>');
    const link = screen.getByRole('link', { name: 'the plan' });

    expect(link).toHaveAttribute('href', 'https://example.com/plan?x=1');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('keeps a mailto link', () => {
    shown('<a href="mailto:ada@example.com">write to Ada</a>');

    expect(screen.getByRole('link', { name: 'write to Ada' })).toHaveAttribute(
      'href',
      'mailto:ada@example.com',
    );
  });
});

describe('EmailBody: what must never reach the page', () => {
  it('leaves out a script and everything in it', () => {
    const body = shown('<p>before</p><script>window.pwned = true</script><p>after</p>');

    expect(body.innerHTML).toBe('<p>before</p><p>after</p>');
    expect(body).not.toHaveTextContent('pwned');
    expect((window as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it('leaves out style sheets, frames, objects, and inline SVG whole', () => {
    const body = shown(
      '<style>body{display:none}</style><iframe src="https://evil.example"></iframe>' +
        '<object data="x"></object><embed src="x"><svg onload="alert(1)"><text>svg text</text></svg><p>kept</p>',
    );

    expect(body.innerHTML).toBe('<p>kept</p>');
  });

  it('leaves out an image, so nothing is fetched and no error handler exists to run', () => {
    const body = shown('<p>pic: <img src="https://tracker.example/p.gif" onerror="alert(1)"></p>');

    expect(body.querySelector('img')).toBeNull();
    expect(body.innerHTML).toBe('<p>pic: </p>');
  });

  it('carries over no attribute but a link’s address: no handlers, ids, classes, or styles', () => {
    const body = shown(
      '<p onclick="alert(1)" id="x" class="fixed inset-0" style="position:fixed;color:red" data-x="1">' +
        '<a href="https://example.com" onclick="alert(2)" style="color:red" class="y">link</a></p>',
    );

    expect(body.innerHTML).toBe(
      '<p><a href="https://example.com/" target="_blank" rel="noopener noreferrer">link</a></p>',
    );
  });

  it('carries over the alignment and nothing else from a style', () => {
    const paragraph = shown(
      '<p style="position: fixed; text-align: center; background: url(https://x.example/t)">x</p>',
    ).querySelector('p');

    expect(paragraph?.outerHTML).toBe('<p class="text-center">x</p>');
  });

  it('aligns blocks only: a list item or a quote with an alignment is shown without it', () => {
    expect(shown('<ul><li style="text-align: center">x</li></ul>').innerHTML).toBe(
      '<ul><li>x</li></ul>',
    );
  });

  it('does not take an alignment it does not know', () => {
    expect(shown('<p style="text-align: -webkit-center">x</p>').innerHTML).toBe('<p>x</p>');
  });

  it.each([
    'javascript:alert(1)',
    ' JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.example/path',
    '/relative/path',
    'evil.example',
    '',
  ])('shows a link to %j as plain text, not as a link', (href) => {
    const body = shown(`<p><a href="${href.replace(/"/g, '&quot;')}">click me</a></p>`);

    expect(body.querySelector('a')).toBeNull();
    expect(body).toHaveTextContent('click me');
  });

  it('keeps the text of a tag it does not know, without the tag', () => {
    const body = shown(
      '<div><span style="color:red">plain</span> <font size="7">text</font></div>',
    );

    expect(body.innerHTML).toBe('plain text');
  });

  it('leaves out a form’s controls', () => {
    const body = shown(
      '<form action="https://evil.example"><input name="password"><textarea>t</textarea><button>Go</button></form><p>ok</p>',
    );

    expect(body.querySelector('form, input, textarea, button')).toBeNull();
    expect(body).toHaveTextContent('Gook');
  });

  it('leaves out comments', () => {
    expect(shown('<p>a<!-- secret --></p>').innerHTML).toBe('<p>a</p>');
  });

  it('shows text that looks like markup as text', () => {
    const body = shown('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');

    expect(body.querySelector('script')).toBeNull();
    expect(body).toHaveTextContent('<script>alert(1)</script>');
  });

  it('survives markup that is not closed or is nested wrongly', () => {
    expect(shown('<p>one<ul><li>two<p>three').textContent).toBe('onetwothree');
  });
});

describe('safeHref', () => {
  it('accepts http, https, and mailto', () => {
    expect(safeHref('http://example.com')).toBe('http://example.com/');
    expect(safeHref('https://example.com/a?b=c#d')).toBe('https://example.com/a?b=c#d');
    expect(safeHref('mailto:ada@example.com')).toBe('mailto:ada@example.com');
  });

  it('refuses everything else', () => {
    expect(safeHref(null)).toBeNull();
    expect(safeHref('javascript:void(0)')).toBeNull();
    expect(safeHref('ftp://example.com')).toBeNull();
    expect(safeHref('not a url')).toBeNull();
  });
});
