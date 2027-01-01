/**
 * Client-side oEmbed metadata resolver (YouTube, Vimeo, Rutube) with graceful URL fallback on CORS or network failure.
 */
import type { ParsedMediaRef } from '../types';

interface OEmbedResponse {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
  duration?: number;
}

/**
 * Derive a clean human-readable title fallback directly from a URL when oEmbed is unavailable or blocked by CORS.
 */
export function deriveTitleFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (last) {
      const decoded = decodeURIComponent(last)
        .replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (decoded.length >= 2) {
        return decoded;
      }
    }
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return rawUrl.slice(0, 64);
  }
}

function getOEmbedEndpoint(ref: ParsedMediaRef): string | null {
  const encoded = encodeURIComponent(ref.canonicalUrl);
  switch (ref.providerId) {
    case 'youtube':
      return `https://www.youtube.com/oembed?url=${encoded}&format=json`;
    case 'vimeo':
      return `https://vimeo.com/api/oembed.json?url=${encoded}`;
    case 'rutube':
      return `https://rutube.ru/api/oembed/?url=${encoded}&format=json`;
    default:
      return null;
  }
}

/**
 * Resolve title, thumbnail, and optional duration using public client-side oEmbed endpoints.
 * Falls back cleanly without throwing if blocked by CORS, offline, or unsupported.
 */
export async function fetchOEmbedMetadata(
  ref: ParsedMediaRef,
  signal?: AbortSignal,
): Promise<Partial<ParsedMediaRef>> {
  const fallback: Partial<ParsedMediaRef> = {
    title: ref.title ?? deriveTitleFromUrl(ref.canonicalUrl),
    thumbnailUrl:
      ref.thumbnailUrl ??
      (ref.providerId === 'youtube' && ref.sourceId
        ? `https://i.ytimg.com/vi/${encodeURIComponent(ref.sourceId)}/hqdefault.jpg`
        : undefined),
  };

  const endpoint = getOEmbedEndpoint(ref);
  if (!endpoint || typeof fetch !== 'function') {
    return fallback;
  }

  try {
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timeoutId = globalThis.setTimeout(() => controller.abort(), 5000);

    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        signal: controller.signal,
      });

      if (!response.ok) {
        return fallback;
      }

      const data = (await response.json()) as OEmbedResponse;
      const title =
        typeof data.title === 'string' && data.title.trim().length > 0
          ? data.title.trim()
          : fallback.title;
      const thumbnailUrl =
        typeof data.thumbnail_url === 'string' && data.thumbnail_url.trim().length > 0
          ? data.thumbnail_url.trim()
          : fallback.thumbnailUrl;
      const durationSeconds =
        typeof data.duration === 'number' && Number.isFinite(data.duration) && data.duration > 0
          ? data.duration
          : ref.durationSeconds;

      return {
        title,
        thumbnailUrl,
        durationSeconds,
      };
    } finally {
      globalThis.clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch {
    return fallback;
  }
}
