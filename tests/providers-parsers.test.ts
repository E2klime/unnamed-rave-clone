// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  createProviderRegistry,
  defaultProviderRegistry,
  parseProviderOverridesJson,
} from '../src/providers/registry';
import { youtubeProvider } from '../src/providers/youtube';
import { twitchProvider } from '../src/providers/twitch';
import { vkvideoProvider } from '../src/providers/vkvideo';
import { rutubeProvider } from '../src/providers/rutube';
import { directMediaProvider } from '../src/providers/direct-media';
import { localFileProvider } from '../src/providers/local-file';
import { vimeoProvider } from '../src/providers/vimeo';
import { okruProvider } from '../src/providers/okru';
import {
  createSubtitleTrackData,
  getActiveCues,
  parseSubtitles,
} from '../src/providers/direct-media/subtitles';
import {
  computeFileFingerprint,
  verifyFileFingerprint,
} from '../src/providers/local-file/fingerprint';

describe('Media Provider Parsers (All 8 Providers)', () => {
  describe('YouTube', () => {
    it('parses watch, youtu.be, shorts (9:16), live, embed, playlists, timecodes, and iframe snippets', () => {
      const watch = youtubeProvider.match('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s');
      expect(watch?.providerId).toBe('youtube');
      expect(watch?.sourceId).toBe('dQw4w9WgXcQ');
      expect(watch?.startSeconds).toBe(3723);
      expect(watch?.aspectHint).toBe('16:9');

      const shortLink = youtubeProvider.match('https://youtu.be/dQw4w9WgXcQ?start=95');
      expect(shortLink?.sourceId).toBe('dQw4w9WgXcQ');
      expect(shortLink?.startSeconds).toBe(95);

      const shorts = youtubeProvider.match('https://www.youtube.com/shorts/abcdefghijk');
      expect(shorts?.sourceId).toBe('abcdefghijk');
      expect(shorts?.aspectHint).toBe('9:16');

      const live = youtubeProvider.match('https://www.youtube.com/live/abcdefghijk');
      expect(live?.sourceId).toBe('abcdefghijk');
      expect(live?.isLive).toBe(true);

      const embed = youtubeProvider.match('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=42');
      expect(embed?.sourceId).toBe('dQw4w9WgXcQ');
      expect(embed?.startSeconds).toBe(42);

      const playlist = youtubeProvider.match('https://www.youtube.com/playlist?list=PL1234567890');
      expect(playlist?.sourceId).toBe('PL1234567890');
      expect(playlist?.playlistId).toBe('PL1234567890');

      const iframe = youtubeProvider.match(
        '<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ?start=15" frameborder="0"></iframe>'
      );
      expect(iframe?.sourceId).toBe('dQw4w9WgXcQ');
      expect(iframe?.startSeconds).toBe(15);
    });

    it('rejects malicious javascript:, XSS iframe snippets, and non-YouTube URLs', () => {
      expect(youtubeProvider.match('javascript:alert(1)')).toBeNull();
      expect(youtubeProvider.match('<iframe src="javascript:alert(1)"></iframe>')).toBeNull();
      expect(
        youtubeProvider.match('<iframe src="javascript:alert(\'youtube.com/watch?v=dQw4w9WgXcQ\')"></iframe>')
      ).toBeNull();
      expect(youtubeProvider.match('<img src=x onerror=alert(1)>')).toBeNull();
      expect(youtubeProvider.match('https://evil.com/watch?v=dQw4w9WgXcQ')).toBeNull();
      expect(youtubeProvider.match('https://www.youtube.com/watch?v=short')).toBeNull();
    });
  });

  describe('Twitch', () => {
    it('parses channels, VODs, clips, and advertises supportsStreamChat: true', () => {
      expect(twitchProvider.capabilities.supportsStreamChat).toBe(true);

      const channel = twitchProvider.match('https://www.twitch.tv/shroud');
      expect(channel?.providerId).toBe('twitch');
      expect(channel?.sourceId).toBe('shroud');
      expect(channel?.channelName).toBe('shroud');
      expect(channel?.isLive).toBe(true);

      const vod = twitchProvider.match('https://www.twitch.tv/videos/123456789?t=0h5m10s');
      expect(vod?.sourceId).toBe('123456789');
      expect(vod?.isLive).toBe(false);
      expect(vod?.startSeconds).toBe(310);

      const clipSubdomain = twitchProvider.match('https://clips.twitch.tv/AwkwardHelplessSalamanderSwiftRage');
      expect(clipSubdomain?.sourceId).toBe('AwkwardHelplessSalamanderSwiftRage');
      expect(clipSubdomain?.extra?.kind).toBe('clip');

      const clipPath = twitchProvider.match('https://www.twitch.tv/shroud/clip/FunnyClipSlug123');
      expect(clipPath?.sourceId).toBe('FunnyClipSlug123');
      expect(clipPath?.channelName).toBe('shroud');
      expect(clipPath?.extra?.kind).toBe('clip');

      expect(twitchProvider.match('https://www.twitch.tv/directory')).toBeNull();
      expect(twitchProvider.match('https://www.twitch.tv/settings')).toBeNull();
    });
  });

  describe('VK Video', () => {
    it('parses vkvideo.ru, negative community oid, clips, video_ext.php with hash, and z= params', () => {
      const vkvideo = vkvideoProvider.match('https://vkvideo.ru/video-12345_67890');
      expect(vkvideo?.providerId).toBe('vkvideo');
      expect(vkvideo?.sourceId).toBe('-12345_67890');
      expect(vkvideo?.extra?.oid).toBe('-12345');
      expect(vkvideo?.extra?.id).toBe('67890');
      expect(vkvideo?.aspectHint).toBe('16:9');

      const vkCom = vkvideoProvider.match('https://vk.com/video-12345_67890');
      expect(vkCom?.sourceId).toBe('-12345_67890');

      const clip = vkvideoProvider.match('https://vk.com/clip-123_456');
      expect(clip?.sourceId).toBe('-123_456');
      expect(clip?.aspectHint).toBe('9:16');

      const ext = vkvideoProvider.match(
        'https://vk.com/video_ext.php?oid=-123&id=456&hash=deadbeef&hd=2'
      );
      expect(ext?.sourceId).toBe('-123_456');
      expect(ext?.extra?.hash).toBe('deadbeef');

      const zParam = vkvideoProvider.match('https://vk.com/feed?z=video-123_456%2Fabc123');
      expect(zParam?.sourceId).toBe('-123_456');
      expect(zParam?.extra?.hash).toBe('abc123');
    });
  });

  describe('Rutube', () => {
    it('parses /video/, /shorts/ (9:16), /play/embed/, and private ?p= token', () => {
      const vid = rutubeProvider.match('https://rutube.ru/video/a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6/');
      expect(vid?.providerId).toBe('rutube');
      expect(vid?.sourceId).toBe('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6');
      expect(vid?.aspectHint).toBe('16:9');

      const shorts = rutubeProvider.match('https://rutube.ru/shorts/a1b2c3d4e5f6a7b8c9d0/');
      expect(shorts?.sourceId).toBe('a1b2c3d4e5f6a7b8c9d0');
      expect(shorts?.aspectHint).toBe('9:16');

      const embed = rutubeProvider.match(
        'https://rutube.ru/play/embed/a1b2c3d4e5f6a7b8c9d0?p=privToken99'
      );
      expect(embed?.sourceId).toBe('a1b2c3d4e5f6a7b8c9d0');
      expect(embed?.extra?.privateKey).toBe('privToken99');

      const privPath = rutubeProvider.match(
        'https://rutube.ru/video/private/a1b2c3d4e5f6a7b8c9d0/?p=secretKey123'
      );
      expect(privPath?.sourceId).toBe('a1b2c3d4e5f6a7b8c9d0');
      expect(privPath?.extra?.privateKey).toBe('secretKey123');
    });
  });

  describe('Direct Media', () => {
    it('parses .m3u8, .mpd, .mp4?token=abc, .webm, .mkv, .mp3, .flac and rejects javascript:', () => {
      const hls = directMediaProvider.match('https://cdn.example.com/live/master.m3u8');
      expect(hls?.providerId).toBe('direct-media');
      expect(hls?.extra?.ext).toBe('m3u8');
      expect(hls?.aspectHint).toBe('16:9');

      const dash = directMediaProvider.match('https://cdn.example.com/vod/stream.mpd');
      expect(dash?.extra?.ext).toBe('mpd');

      const mp4 = directMediaProvider.match('https://cdn.example.com/movie.mp4?token=abc&t=120');
      expect(mp4?.extra?.ext).toBe('mp4');
      expect(mp4?.startSeconds).toBe(120);

      expect(directMediaProvider.match('https://cdn.example.com/clip.webm')?.extra?.ext).toBe('webm');
      expect(directMediaProvider.match('https://cdn.example.com/film.mkv')?.extra?.ext).toBe('mkv');

      const mp3 = directMediaProvider.match('https://cdn.example.com/track.mp3');
      expect(mp3?.aspectHint).toBe('audio');
      expect(mp3?.extra?.kind).toBe('audio');

      const flac = directMediaProvider.match('https://cdn.example.com/lossless.flac');
      expect(flac?.aspectHint).toBe('audio');

      expect(directMediaProvider.match('javascript:alert("movie.mp4")')).toBeNull();
    });
  });

  describe('Local File', () => {
    it('parses local:// hash-match, webrtc-broadcast, and tab-share:// refs', () => {
      const hash = 'a'.repeat(64);
      const hm = localFileProvider.match(`local://hash-match/${hash}?size=1024&name=demo.mp4`);
      expect(hm?.providerId).toBe('local-file');
      expect(hm?.sourceId).toBe(hash);
      expect(hm?.localFingerprint?.byteLength).toBe(1024);
      expect(hm?.isLive).toBe(false);

      const tab = localFileProvider.match('tab-share://session-xyz');
      expect(tab?.providerId).toBe('local-file');
      expect(tab?.isLive).toBe(true);
    });
  });

  describe('Vimeo & OK.ru', () => {
    it('parses standard, embed, and live URLs', () => {
      const vimeoStd = vimeoProvider.match('https://vimeo.com/76979871#t=1m20s');
      expect(vimeoStd?.providerId).toBe('vimeo');
      expect(vimeoStd?.sourceId).toBe('76979871');
      expect(vimeoStd?.startSeconds).toBe(80);

      const vimeoEmbed = vimeoProvider.match(
        '<iframe src="https://player.vimeo.com/video/76979871/abcd1234"></iframe>'
      );
      expect(vimeoEmbed?.sourceId).toBe('76979871');
      expect(vimeoEmbed?.extra?.h).toBe('abcd1234');

      const okVideo = okruProvider.match('https://ok.ru/video/1234567890');
      expect(okVideo?.providerId).toBe('okru');
      expect(okVideo?.sourceId).toBe('1234567890');
      expect(okVideo?.isLive).toBe(false);

      const okLive = okruProvider.match('https://ok.ru/live/9876543210');
      expect(okLive?.sourceId).toBe('9876543210');
      expect(okLive?.isLive).toBe(true);

      const okEmbed = okruProvider.match(
        '<iframe src="https://ok.ru/videoembed/555666777"></iframe>'
      );
      expect(okEmbed?.sourceId).toBe('555666777');
    });

    it('rejects javascript: XSS and foreign-domain spoofed URLs for Vimeo', () => {
      expect(vimeoProvider.match("javascript:alert('vimeo.com/76979871')")).toBeNull();
      expect(
        vimeoProvider.match('<iframe src="javascript:alert(\'vimeo.com/76979871\')"></iframe>')
      ).toBeNull();
      expect(vimeoProvider.match('https://evil.com/?next=https://vimeo.com/76979871')).toBeNull();
    });

    it('rejects javascript: XSS and foreign-domain spoofed URLs for OK.ru', () => {
      expect(okruProvider.match("javascript:alert('ok.ru/video/12345')")).toBeNull();
      expect(
        okruProvider.match('<iframe src="javascript:alert(\'ok.ru/video/12345\')"></iframe>')
      ).toBeNull();
      expect(okruProvider.match('https://evil.com/ok.ru/video/12345')).toBeNull();
    });
  });

  describe('Provider Registry JSON Overrides', () => {
    it('supports enabling, disabling, and reordering providers via JSON overrides', () => {
      expect(defaultProviderRegistry.getEnabled().length).toBe(8);

      const overrides = parseProviderOverridesJson(
        JSON.stringify({
          enabled: { youtube: false, vimeo: false },
          order: ['rutube', 'vkvideo', 'twitch'],
        })
      );
      const customRegistry = createProviderRegistry(overrides);
      const enabledIds = customRegistry.getEnabled().map((p) => p.id);

      expect(enabledIds.slice(0, 3)).toEqual(['rutube', 'vkvideo', 'twitch']);
      expect(enabledIds).not.toContain('youtube');
      expect(enabledIds).not.toContain('vimeo');
      expect(customRegistry.resolve('https://youtu.be/dQw4w9WgXcQ')).toBeNull();
      expect(customRegistry.resolve('https://vkvideo.ru/video-123_456')?.providerId).toBe('vkvideo');

      // Malformed JSON degrades gracefully to empty overrides
      expect(parseProviderOverridesJson('{bad json')).toEqual({});
    });
  });
});

describe('Direct Media SRT & VTT Subtitle Parser', () => {
  it('parses SRT (comma timestamps), multiline cues, and strips HTML/ASS tags safely', () => {
    const srt = `\uFEFF1
00:00:01,500 --> 00:00:04,250
<i>Hello</i> <b>world</b>
{\\an8}Line <script>alert(1)</script>two &amp; more

2
00:00:05,000 --> 00:00:07,000
Second cue
`;
    const cues = parseSubtitles(srt);
    expect(cues).toHaveLength(2);
    expect(cues[0].startSeconds).toBeCloseTo(1.5, 3);
    expect(cues[0].endSeconds).toBeCloseTo(4.25, 3);
    expect(cues[0].text).toBe('Hello world\nLine alert(1)two & more');
    expect(cues[0].text).not.toContain('<script>');
    expect(cues[0].text).not.toContain('<i>');
    expect(cues[1].startSeconds).toBe(5);
    expect(cues[1].endSeconds).toBe(7);
  });

  it('parses WebVTT (dot timestamps, MM:SS.mmm, NOTE/STYLE blocks) and applies positive/negative offsets in getActiveCues', () => {
    const vtt = `WEBVTT

NOTE This is a comment block

STYLE
::cue { color: white; }

00:10.000 --> 00:14.500 align:center
<c.yellow>First VTT line</c>

00:14.000 --> 00:18.000
Overlapping cue
`;
    const track = createSubtitleTrackData({
      id: 'sub-1',
      label: 'English',
      rawContent: vtt,
      fileName: 'en.vtt',
    });

    expect(track.format).toBe('vtt');
    expect(track.cues).toHaveLength(2);

    // At t=14.2 with 0 offset, both overlapping cues are active
    const both = getActiveCues(track.cues, 14.2, 0);
    expect(both.map((c) => c.text)).toEqual(['First VTT line', 'Overlapping cue']);

    // Positive offset (+2s): at playback t=8.5, effective subtitle time is 10.5 -> first cue active
    const shiftedEarly = getActiveCues(track.cues, 8.5, 2.0);
    expect(shiftedEarly.map((c) => c.text)).toEqual(['First VTT line']);

    // Negative offset (-3s): at playback t=11.0, effective subtitle time is 8.0 -> no cue active
    const shiftedLate = getActiveCues(track.cues, 11.0, -3.0);
    expect(shiftedLate).toHaveLength(0);

    // At playback t=19.0 with -3s offset, effective subtitle time is 16.0 -> second cue active
    const shiftedLateActive = getActiveCues(track.cues, 19.0, -3.0);
    expect(shiftedLateActive.map((c) => c.text)).toEqual(['Overlapping cue']);
  });
});

describe('Local File Partial SHA-256 Fingerprinting', () => {
  it('computes deterministic fingerprint for small files (<2MB) and detects 1-byte tamper & byte-size mismatch', async () => {
    const originalBytes = new Uint8Array(4096);
    for (let i = 0; i < originalBytes.length; i += 1) {
      originalBytes[i] = (i * 31) & 0xff;
    }

    const blobOriginal = new Blob([originalBytes], { type: 'video/mp4' });
    const blobCopy = new Blob([new Uint8Array(originalBytes)], { type: 'video/mp4' });

    const fp = await computeFileFingerprint(blobOriginal, 'movie.mp4');
    expect(fp.byteLength).toBe(4096);
    expect(fp.partialSha256Hex).toMatch(/^[0-9a-f]{64}$/);

    // Exact match
    expect(await verifyFileFingerprint(blobCopy, fp)).toBe(true);

    // 1-byte tamper mismatch
    const tamperedBytes = new Uint8Array(originalBytes);
    tamperedBytes[2048] ^= 0x01;
    const blobTampered = new Blob([tamperedBytes], { type: 'video/mp4' });
    expect(await verifyFileFingerprint(blobTampered, fp)).toBe(false);

    // Different byte length mismatch
    const shorterBytes = originalBytes.slice(0, 4095);
    const blobShorter = new Blob([shorterBytes], { type: 'video/mp4' });
    expect(await verifyFileFingerprint(blobShorter, fp)).toBe(false);
  });

  it('samples first/middle/last slices independently when file exceeds sampleBytesPerSlice', async () => {
    const sliceSize = 1024;
    const data = new Uint8Array(sliceSize * 5);
    for (let i = 0; i < data.length; i += 1) {
      data[i] = i & 0xff;
    }

    const blob = new Blob([data], { type: 'video/mp4' });
    const fp = await computeFileFingerprint(blob, 'big.mp4', sliceSize);

    // Tamper inside the last slice
    const tamperedEnd = new Uint8Array(data);
    tamperedEnd[tamperedEnd.length - 10] ^= 0xff;
    expect(await verifyFileFingerprint(new Blob([tamperedEnd]), fp)).toBe(false);

    // Tamper inside the middle slice
    const tamperedMid = new Uint8Array(data);
    tamperedMid[Math.floor(data.length / 2)] ^= 0xff;
    expect(await verifyFileFingerprint(new Blob([tamperedMid]), fp)).toBe(false);
  });
});
