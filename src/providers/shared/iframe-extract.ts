/**
 * Utilities for extracting media URLs from pasted <iframe> embed snippets or raw text.
 */

const IFRAME_SRC_REGEX = /<iframe\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

/**
 * Extracts the `src` URL from an `<iframe>` HTML snippet if present; otherwise returns trimmed input.
 * Normalizes protocol-relative URLs (`//example.com/...`) to `https://`.
 */
export function extractIframeSrc(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  const match = IFRAME_SRC_REGEX.exec(trimmed);
  let candidate = match ? (match[1] ?? match[2] ?? match[3] ?? '') : trimmed;
  candidate = decodeHtmlEntities(candidate).trim();

  if (candidate.startsWith('//')) {
    return `https:${candidate}`;
  }

  return candidate;
}

/**
 * Safely parses a URL string or an `<iframe>` embed snippet into a `URL` object.
 * Handles bare hostnames (e.g. `youtu.be/dQw4w9WgXcQ`) by prepending `https://`.
 */
export function safeParseUrl(input: string): URL | null {
  const extracted = extractIframeSrc(input);
  if (!extracted) return null;

  try {
    return new URL(extracted);
  } catch {
    // Allow protocol-omitted URLs like "youtube.com/watch?v=..." or "vkvideo.ru/video-123_456"
    if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[:/?#]|$)/i.test(extracted) && !/\s/.test(extracted)) {
      try {
        return new URL(`https://${extracted}`);
      } catch {
        return null;
      }
    }
    return null;
  }
}
