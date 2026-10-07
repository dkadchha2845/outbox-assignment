import { createElement, Fragment, useMemo, type ReactNode } from 'react';

/**
 * The body of an email, shown without ever handing its HTML to the browser.
 *
 * The server has already cleaned the HTML against an allowlist before
 * storing it. This does not rely on that. The HTML is parsed into a document
 * that is not part of the page, in which nothing runs and nothing loads, and
 * the page is given React elements built from it: only the tags below, only
 * an `href` on a link and only if it is http, https, or mailto, and of all
 * styling only the alignment of a block. Whatever else the HTML contains has
 * no way onto the page, whether or not the server's cleaning let it through:
 * there is no `innerHTML` here for it to arrive by.
 *
 * The allowlist is the server's (backend/src/modules/campaigns/html.ts), so a
 * stored message is shown whole.
 */
const ALLOWED = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
  'h1',
  'h2',
  'h3',
]);

/** Left out together with everything inside them. Any other unknown tag keeps its text. */
const DROPPED_WHOLE = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'head',
  'title',
  'textarea',
  'select',
]);

const ALIGNABLE = new Set(['p', 'h1', 'h2', 'h3']);
const ALIGNMENT: Record<string, string> = {
  left: 'text-left',
  right: 'text-right',
  center: 'text-center',
  justify: 'text-justify',
};
const TEXT_ALIGN = /(?:^|;)\s*text-align\s*:\s*(left|right|center|justify)\s*(?:;|$)/i;

const LINK_SCHEMES = ['http:', 'https:', 'mailto:'];

/** The address a link may point to, or null. A relative or scheme-less address is not one. */
export function safeHref(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw.trim());
    return LINK_SCHEMES.includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function toReact(node: ChildNode, key: number): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  // Comments, processing instructions, and anything else that is not an element.
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  if (DROPPED_WHOLE.has(tag)) return null;

  const children = Array.from(element.childNodes, toReact);
  if (!ALLOWED.has(tag)) return <Fragment key={key}>{children}</Fragment>;
  if (tag === 'br') return <br key={key} />;

  if (tag === 'a') {
    const href = safeHref(element.getAttribute('href'));
    // A link that may not be followed is shown as the text it was.
    if (!href) return <Fragment key={key}>{children}</Fragment>;
    return (
      // A new tab, which is told nothing about this one and cannot reach back into it.
      <a key={key} href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  }

  const align = ALIGNABLE.has(tag)
    ? TEXT_ALIGN.exec(element.getAttribute('style') ?? '')?.[1]?.toLowerCase()
    : undefined;
  return createElement(
    tag,
    { key, ...(align ? { className: ALIGNMENT[align] } : {}) },
    children.length > 0 ? children : undefined,
  );
}

/** Parses the HTML where it can do nothing, and returns it as React elements. */
export function renderEmailHtml(html: string): ReactNode[] {
  const inert = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(inert.body.childNodes, toReact);
}

export function EmailBody({ html }: { html: string }) {
  const content = useMemo(() => renderEmailHtml(html), [html]);
  return <div className="email-body">{content}</div>;
}
