import { describe, expect, it } from 'vitest';
import { en, ru, formatNounCount, translate } from '../src/i18n';

function collectLeafEntries(
  obj: Record<string, unknown>,
  prefix = ''
): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      entries.push({ key: path, value: v });
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafEntries(v as Record<string, unknown>, path));
    }
  }
  return entries;
}

describe('i18n Dictionaries Parity & Anti-Slop Compliance', () => {
  const enLeaves = collectLeafEntries(en as unknown as Record<string, unknown>);
  const ruLeaves = collectLeafEntries(ru as unknown as Record<string, unknown>);
  const enMap = new Map(enLeaves.map((e) => [e.key, e.value]));
  const ruMap = new Map(ruLeaves.map((e) => [e.key, e.value]));

  it('maintains exact key parity between en and ru dictionaries with zero empty strings', () => {
    const enNonPlural = Array.from(enMap.keys())
      .filter((k) => !k.startsWith('plurals.'))
      .sort();
    const ruNonPlural = Array.from(ruMap.keys())
      .filter((k) => !k.startsWith('plurals.'))
      .sort();

    expect(ruNonPlural).toEqual(enNonPlural);
    expect(enNonPlural.length).toBeGreaterThan(200);

    // Exact plural noun key parity, with Russian defining full one/few/many/other forms
    const enPluralNouns = Object.keys(en.plurals).sort();
    const ruPluralNouns = Object.keys(ru.plurals).sort();
    expect(ruPluralNouns).toEqual(enPluralNouns);
    for (const noun of ruPluralNouns as Array<keyof typeof ru.plurals>) {
      expect(ru.plurals[noun].one.trim().length, `ru.plurals.${noun}.one`).toBeGreaterThan(0);
      expect(ru.plurals[noun].few?.trim().length ?? 0, `ru.plurals.${noun}.few`).toBeGreaterThan(0);
      expect(ru.plurals[noun].many?.trim().length ?? 0, `ru.plurals.${noun}.many`).toBeGreaterThan(0);
      expect(ru.plurals[noun].other.trim().length, `ru.plurals.${noun}.other`).toBeGreaterThan(0);
    }

    for (const { key, value } of enLeaves) {
      expect(value.trim().length, `en.${key} must not be empty`).toBeGreaterThan(0);
    }
    for (const { key, value } of ruLeaves) {
      expect(value.trim().length, `ru.${key} must not be empty`).toBeGreaterThan(0);
    }
  });

  it('preserves identical {placeholder} interpolation tokens across en and ru', () => {
    const placeholderRe = /\{([a-zA-Z0-9_]+)\}/g;
    for (const [key, enVal] of enMap.entries()) {
      const ruVal = ruMap.get(key) ?? '';
      const enTokens = Array.from(enVal.matchAll(placeholderRe), (m) => m[1]).sort();
      const ruTokens = Array.from(ruVal.matchAll(placeholderRe), (m) => m[1]).sort();
      expect(ruTokens, `placeholder mismatch on key "${key}"`).toEqual(enTokens);
    }
  });

  it('matches all 8 PROMPT_EN.md bilingual calibration pairs verbatim', () => {
    const calibrationPairs: ReadonlyArray<{ key: string; en: string; ru: string }> = [
      { key: 'hud.inSync', en: 'In sync', ru: 'Синхронно' },
      { key: 'hud.snapToHost', en: 'Snap to host', ru: 'Догнать хоста' },
      {
        key: 'queue.empty',
        en: 'Queue is empty — paste a link',
        ru: 'В очереди пусто — вставьте ссылку',
      },
      {
        key: 'voice.duckingTitle',
        en: 'Duck video when speaking',
        ru: 'Приглушать видео при голосе',
      },
      {
        key: 'options.bluetoothOffset',
        en: 'Bluetooth audio offset',
        ru: 'Задержка Bluetooth-наушников',
      },
      {
        key: 'options.waitOnBuffering',
        en: 'Wait on buffering peers',
        ru: 'Ожидать при буферизации',
      },
      {
        key: 'hud.nativeControls',
        en: 'Native player controls',
        ru: 'Контролы плеера',
      },
      {
        key: 'hud.joinLiveEnableAudio',
        en: 'Join Live · Enable Audio',
        ru: 'Войти в эфир · Включить звук',
      },
    ];

    for (const pair of calibrationPairs) {
      expect(translate(en, pair.key), `en ${pair.key}`).toBe(pair.en);
      expect(translate(ru, pair.key), `ru ${pair.key}`).toBe(pair.ru);
    }
  });

  it('contains zero forbidden AI-slop phrases and zero decorative emojis in en.ts and ru.ts', () => {
    const forbiddenEn = [
      /\bseamless\b/i,
      /\bunleash\b/i,
      /\bdive in\b/i,
      /\belevate\b/i,
      /\bawesome!/i,
      /\boperation completed successfully\b/i,
    ];
    const forbiddenRu = [
      /бесшовн(?:ым|ый|ое|ую|ого)\s+опыт/i,
      /инновационн(?:ое|ый|ая)\s+пространств/i,
      /успешно выполнено/i,
      /исследуйте функции/i,
    ];
    const forbiddenEmojis = /[\u{1F680}\u{2728}\u{1F525}\u{1F389}\u{1F38A}\u{1F4A1}\u{1F44B}]/u;

    for (const { key, value } of enLeaves) {
      for (const re of forbiddenEn) {
        expect(value, `Forbidden EN slop in ${key}: "${value}"`).not.toMatch(re);
      }
      expect(value, `Forbidden emoji in en.${key}: "${value}"`).not.toMatch(forbiddenEmojis);
    }

    for (const { key, value } of ruLeaves) {
      for (const re of forbiddenRu) {
        expect(value, `Forbidden RU slop in ${key}: "${value}"`).not.toMatch(re);
      }
      expect(value, `Forbidden emoji in ru.${key}: "${value}"`).not.toMatch(forbiddenEmojis);
    }
  });

  it('handles Russian Intl.PluralRules morphology across 0, 1, 2, 3, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111', () => {
    const expectedRuViewers: ReadonlyArray<[number, string]> = [
      [0, '0 зрителей'],
      [1, '1 зритель'],
      [2, '2 зрителя'],
      [3, '3 зрителя'],
      [4, '4 зрителя'],
      [5, '5 зрителей'],
      [11, '11 зрителей'],
      [12, '12 зрителей'],
      [14, '14 зрителей'],
      [21, '21 зритель'],
      [22, '22 зрителя'],
      [25, '25 зрителей'],
      [101, '101 зритель'],
      [111, '111 зрителей'],
    ];

    for (const [count, expected] of expectedRuViewers) {
      expect(formatNounCount('ru', count, 'viewer')).toBe(expected);
    }

    // Verify English pluralization as well
    expect(formatNounCount('en', 0, 'viewer')).toBe('0 viewers');
    expect(formatNounCount('en', 1, 'viewer')).toBe('1 viewer');
    expect(formatNounCount('en', 2, 'viewer')).toBe('2 viewers');
  });
});
