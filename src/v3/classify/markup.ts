/**
 * v3/classify/markup.ts — a comment or forum body as the plain text the legacy scanners read.
 *
 * See `docs/api-v3.md` (`POST /v3/classify/comment`). Markup is reduced to its text, and every link
 * target is appended so the URL scanner counts links whose target is not in the text.
 */

/** The body formats a content kind may declare. */
export type BodyFormat = 'text' | 'html' | 'markdown' | 'bbcode';

// ⚠ Every pattern below runs on attacker text of up to 100 KB. Each character class excludes
// its own opening delimiter (`[^<>]`, `[^[\]]`) or is length-bounded, so no match can rescan
// the rest of the body from every start position.
const HTML_TAG = /<[^<>]*>/g;
const HTML_ANCHOR_TAG = /<a\b[^<>]*>/gi;
const HTML_HREF = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i;
const HTML_BLOCK_BREAK = /<(?:br|\/p|\/div|\/li|\/h[1-6]|\/blockquote|\/tr)\b[^<>]*>/gi;
const HTML_ENTITY = /&(#\d{1,7}|#x[0-9a-f]{1,6}|amp|lt|gt|quot|apos|nbsp);/gi;

const MARKDOWN_LINK =
  /!?\[([^[\]]{0,1000})\]\(\s*<?([^()\s<>]{1,2048})>?(?:\s+"[^"]{0,200}")?\s*\)/g;

const BBCODE_URL_WITH_TARGET = /\[url=([^[\]]{1,2048})\]/gi;
const BBCODE_TARGET_ONLY = /\[(?:url|img|email)\]([^[\]]{1,2048})\[\/(?:url|img|email)\]/gi;
const BBCODE_TAG =
  /\[\/?(?:b|i|u|s|url|img|email|quote|code|size|color|colour|font|list|center|left|right|\*)(?:=[^[\]]{0,200})?\]/gi;

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** One HTML entity as its character; an out-of-range code point is left as written. */
function decodeEntity(entity: string, name: string): string {
  const lowerName = name.toLowerCase();
  let codePoint = Number.NaN;
  if (lowerName.startsWith('#x')) {
    codePoint = Number.parseInt(lowerName.slice(2), 16);
  } else if (lowerName.startsWith('#')) {
    codePoint = Number.parseInt(lowerName.slice(1), 10);
  }

  let decoded = entity;
  if (Object.hasOwn(NAMED_ENTITIES, lowerName)) {
    decoded = NAMED_ENTITIES[lowerName] ?? entity;
  } else if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
    decoded = String.fromCodePoint(codePoint);
  }
  return decoded;
}

/** The text with each target appended on its own line, unless the text already contains it. */
function withTargets(text: string, targets: readonly string[]): string {
  const missing = [...new Set(targets)].filter((target) => target !== '' && !text.includes(target));
  return missing.length > 0 ? `${text}\n${missing.join('\n')}` : text;
}

/** An HTML body as text, with its anchor targets. */
function fromHtml(body: string): string {
  const targets: string[] = [];
  for (const tag of body.match(HTML_ANCHOR_TAG) ?? []) {
    const href = HTML_HREF.exec(tag);
    const target = href?.[1] ?? href?.[2] ?? href?.[3];
    if (target !== undefined) {
      targets.push(target.replace(HTML_ENTITY, decodeEntity).trim());
    }
  }

  const text = body
    .replace(HTML_BLOCK_BREAK, '\n')
    .replace(HTML_TAG, '')
    .replace(HTML_ENTITY, decodeEntity);
  return withTargets(text, targets);
}

/** A markdown body with each inline link or image written as its text and its target. */
function fromMarkdown(body: string): string {
  return body.replace(MARKDOWN_LINK, (_link, text: string, target: string) => `${text} ${target}`);
}

/** A BBCode body with its tags removed and each link target kept. */
function fromBbcode(body: string): string {
  const targets: string[] = [];
  for (const match of body.matchAll(BBCODE_URL_WITH_TARGET)) {
    targets.push((match[1] ?? '').replace(/^["']|["']$/g, '').trim());
  }

  const text = body.replace(BBCODE_TARGET_ONLY, ' $1 ').replace(BBCODE_TAG, '');
  return withTargets(text, targets);
}

/** The text the legacy pipeline scores for a body in `format`. */
export function toScorableText(body: string, format: BodyFormat): string {
  let text = body;
  if (format === 'html') {
    text = fromHtml(body);
  } else if (format === 'markdown') {
    text = fromMarkdown(body);
  } else if (format === 'bbcode') {
    text = fromBbcode(body);
  }
  return text;
}
