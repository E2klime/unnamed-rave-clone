/**
 * Pure client-side .SRT and .VTT subtitle parser and cue lookup with time offset support.
 */
import type { SubtitleCue, SubtitleTrackData } from '../types';

const TIMESTAMP_REGEX = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/;

/**
 * Parse an SRT or VTT timestamp (e.g. "01:02:03,450", "02:03.450") into seconds.
 */
export function parseSubtitleTimestamp(raw: string): number | null {
  const cleaned = raw.trim();
  const match = TIMESTAMP_REGEX.exec(cleaned);
  if (!match) return null;

  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millisRaw = match[4] ?? '0';
  const millis = Number(millisRaw.padEnd(3, '0'));

  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(millis)
  ) {
    return null;
  }

  return hours * 3600 + minutes * 60 + seconds + millis / 1000;
}

/**
 * Strip markup tags (e.g. <i>, <b>, <c.color>, {\an8}) and decode common entities to safe plain text.
 */
function sanitizeCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]+\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .trim();
}

/**
 * Detect subtitle format from content header or filename.
 */
export function detectSubtitleFormat(content: string, filename?: string): 'vtt' | 'srt' {
  const normalized = content.replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT(?:\s|$)/i.test(normalized)) {
    return 'vtt';
  }
  if (filename?.toLowerCase().endsWith('.vtt')) {
    return 'vtt';
  }
  return 'srt';
}

/**
 * Parse .srt or .vtt subtitle text into sorted cues conforming to `SubtitleCue`.
 */
export function parseSubtitles(content: string): SubtitleCue[] {
  const normalized = content
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = normalized.split(/\n{2,}/);
  const rawCues: Array<{ startSeconds: number; endSeconds: number; text: string }> = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);

    if (lines.length === 0) continue;

    const firstTrimmed = lines[0].trim();
    if (
      /^WEBVTT\b/i.test(firstTrimmed) ||
      /^NOTE\b/i.test(firstTrimmed) ||
      /^STYLE\b/i.test(firstTrimmed) ||
      /^REGION\b/i.test(firstTrimmed)
    ) {
      continue;
    }

    let timeLineIdx = -1;
    for (let i = 0; i < Math.min(lines.length, 2); i += 1) {
      if (lines[i].includes('-->')) {
        timeLineIdx = i;
        break;
      }
    }

    if (timeLineIdx === -1) continue;

    const arrowParts = lines[timeLineIdx].split('-->');
    if (arrowParts.length < 2) continue;

    const startToken = arrowParts[0].trim();
    const endToken = arrowParts[1].trim().split(/\s+/)[0] ?? '';

    const startSeconds = parseSubtitleTimestamp(startToken);
    const endSeconds = parseSubtitleTimestamp(endToken);
    if (startSeconds === null || endSeconds === null || endSeconds <= startSeconds) continue;

    const textLines = lines.slice(timeLineIdx + 1);
    const text = textLines
      .map((line) => sanitizeCueText(line))
      .filter((line) => line.length > 0)
      .join('\n');

    if (!text) continue;

    rawCues.push({ startSeconds, endSeconds, text });
  }

  rawCues.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  return rawCues.map((cue, idx) => ({
    id: `cue-${idx}`,
    startSeconds: cue.startSeconds,
    endSeconds: cue.endSeconds,
    text: cue.text,
  }));
}

/**
 * Build a complete `SubtitleTrackData` record from raw `.srt` or `.vtt` text.
 */
export function createSubtitleTrackData(params: {
  id: string;
  label: string;
  rawContent: string;
  language?: string;
  fileName?: string;
  addedByPeerId?: string;
}): SubtitleTrackData {
  const format = detectSubtitleFormat(params.rawContent, params.fileName);
  const cues = parseSubtitles(params.rawContent);
  return {
    id: params.id,
    label: params.label,
    language: params.language,
    format,
    rawContent: params.rawContent,
    cues,
    addedByPeerId: params.addedByPeerId,
  };
}

/**
 * Look up all active cues at `currentTimeSec` adjusted by `offsetSec`.
 * Positive `offsetSec` shifts subtitles earlier; negative delays them.
 */
export function getActiveCues(
  cues: readonly SubtitleCue[],
  currentTimeSec: number,
  offsetSec = 0,
): SubtitleCue[] {
  if (cues.length === 0 || !Number.isFinite(currentTimeSec)) return [];
  const t = currentTimeSec + (Number.isFinite(offsetSec) ? offsetSec : 0);

  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startSeconds <= t) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate === -1) return [];

  const active: SubtitleCue[] = [];
  for (let i = candidate; i >= 0; i -= 1) {
    const cue = cues[i];
    if (cue.startSeconds <= t && t <= cue.endSeconds) {
      active.push(cue);
    } else if (t - cue.startSeconds > 60 && cue.endSeconds < t) {
      break;
    }
  }

  active.reverse();
  return active;
}

function formatVttTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const whole = Math.floor(clamped);
  const ms = Math.round((clamped - whole) * 1000);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

/**
 * Serialize parsed cues back into a standard WebVTT document.
 */
export function cuesToVtt(cues: readonly SubtitleCue[]): string {
  const out: string[] = ['WEBVTT', ''];
  for (const cue of cues) {
    out.push(`${formatVttTimestamp(cue.startSeconds)} --> ${formatVttTimestamp(cue.endSeconds)}`);
    out.push(cue.text);
    out.push('');
  }
  return out.join('\n');
}
