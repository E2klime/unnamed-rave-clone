/**
 * Timecode parsing and formatting utilities for media URLs and players.
 */

const HMS_PATTERN = /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s?)?$/i;

/**
 * Parse a timecode string into non-negative seconds.
 * Supports:
 * - plain seconds: "90", "90s", "125.5"
 * - HMS tokens: "1h2m3s", "2m30s", "1h5s", "45s"
 * - colon format: "1:02:03", "02:30", "1:02:03.5"
 */
export function parseTimecode(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  // Colon-separated HH:MM:SS or MM:SS
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':').map((part) => Number(part));
    if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    return undefined;
  }

  // Plain numeric seconds
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  // HMS tokens (e.g., 1h2m3s, 2m10s, 45s)
  const match = HMS_PATTERN.exec(trimmed);
  if (match && (match[1] !== undefined || match[2] !== undefined || match[3] !== undefined)) {
    const hours = match[1] ? Number(match[1]) : 0;
    const minutes = match[2] ? Number(match[2]) : 0;
    const seconds = match[3] ? Number(match[3]) : 0;
    const total = hours * 3600 + minutes * 60 + seconds;
    return Number.isFinite(total) && total >= 0 ? total : undefined;
  }

  return undefined;
}

/**
 * Extract a start time (in seconds) from common media URL query params or hash fragments.
 * Checks ?t=, ?start=, ?time_continue=, ?time=, and #t= / #start=.
 */
export function extractStartTimeFromUrl(url: URL): number | undefined {
  const paramKeys = ['t', 'start', 'time_continue', 'time'];
  for (const key of paramKeys) {
    const value = url.searchParams.get(key);
    if (value !== null) {
      const parsed = parseTimecode(value);
      if (parsed !== undefined) return parsed;
    }
  }

  if (url.hash && url.hash.length > 1) {
    const rawHash = url.hash.slice(1);
    const hashParams = new URLSearchParams(rawHash);
    for (const key of paramKeys) {
      const value = hashParams.get(key);
      if (value !== null) {
        const parsed = parseTimecode(value);
        if (parsed !== undefined) return parsed;
      }
    }
    const directHashMatch = /(?:^|[&#])(?:t|start)=([^&#]+)/i.exec(rawHash);
    if (directHashMatch?.[1]) {
      return parseTimecode(directHashMatch[1]);
    }
  }

  return undefined;
}

/**
 * Format seconds as MM:SS or HH:MM:SS (tabular monospace friendly).
 */
export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}
