import { convert as htmlToText } from 'html-to-text';
import sanitizeHtml from 'sanitize-html';

/**
 * The message body arrives as HTML from a rich-text editor in the browser.
 * It is untrusted: anyone can call the API directly with any HTML they like.
 *
 * It is cleaned once, here, before it is stored, against an allowlist: what is
 * not explicitly permitted is removed. The stored HTML is therefore safe to
 * show in the dashboard and to send, and nothing downstream has to remember to
 * escape it.
 */

/** The formatting the editor's toolbar can produce, and nothing else. */
const ALLOWED_TAGS = [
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
];

const options: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    // Paragraph alignment is the only styling allowed, and only these values.
    p: ['style'],
    h1: ['style'],
    h2: ['style'],
    h3: ['style'],
  },
  allowedStyles: {
    '*': { 'text-align': [/^(left|right|center|justify)$/] },
  },
  // No javascript:, data:, or vbscript: links, and no scheme-less //host links.
  allowedSchemes: ['http', 'https', 'mailto'],
  allowProtocolRelative: false,
  // Links open in a new tab and cannot reach back into the page that opened them.
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener noreferrer' }),
  },
  // <script> and <style> are removed together with their contents.
  disallowedTagsMode: 'discard',
};

export interface CleanBody {
  /** Safe to store, to show, and to send. */
  html: string;
  /** The same message as plain text: for previews, search, and the text part of the email. */
  text: string;
}

export function cleanBody(untrustedHtml: string): CleanBody {
  const html = sanitizeHtml(untrustedHtml, options).trim();
  const text = htmlToText(html, {
    wordwrap: false,
    selectors: [{ selector: 'a', options: { hideLinkHrefIfSameAsText: true } }],
  }).trim();

  return { html, text };
}
