import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  formatTranslationLanguage,
  readStoredTranslationAskDisabled,
  readStoredTranslationLanguage,
  resolveTranslationLanguage,
  TRANSLATION_LANGUAGE_AUTO,
  writeStoredTranslationAskDisabled,
  writeStoredTranslationLanguage,
} from '@/lib/lyricTranslation';
import { buildTtmlLyricLines, parseTtmlLyrics } from '@/lib/ttmlTranslation';

/** 覆盖多语言翻译的最小 TTML（结构与上传的参考歌词一致） */
const SAMPLE_TTML = `<?xml version="1.0" encoding="utf-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal">
  <head><metadata><ttm:agent type="person" xml:id="v1" /></metadata></head>
  <body dur="00:10.000">
    <div begin="00:01.000" end="00:10.000">
      <p begin="00:01.000" end="00:03.000" ttm:agent="v1" itunes:key="L1">
        <span begin="00:01.000" end="00:03.000">Hello world</span>
        <span ttm:role="x-translation" xml:lang="de-DE">Hallo Welt</span>
        <span ttm:role="x-translation" xml:lang="zh-CN">你好世界</span>
        <span ttm:role="x-translation" xml:lang="zh-TW">你好世界</span>
      </p>
      <p begin="00:04.000" end="00:06.000" ttm:agent="v1" itunes:key="L2">
        <span begin="00:04.000" end="00:06.000">Second line</span>
        <span ttm:role="x-translation" xml:lang="de-DE">Zweite Zeile</span>
        <span ttm:role="x-translation" xml:lang="zh-CN">第二行</span>
      </p>
    </div>
  </body>
</tt>`;

function stubSystemLanguages(languages: string[]) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(languages[0] ?? '');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseTtmlLyrics', () => {
  it('收集 TTML 中出现过的翻译语言与示例', () => {
    const { languages } = parseTtmlLyrics(SAMPLE_TTML);
    expect(languages.map((item) => item.code)).toEqual(['de-DE', 'zh-CN', 'zh-TW']);
    expect(languages[1]?.label).toBe('简体中文');
    expect(languages[1]?.sample).toBe('你好世界');
  });
});

describe('buildTtmlLyricLines', () => {
  it('按所选语言输出翻译，缺该语言的行走解析器默认的第一个翻译', () => {
    const { result } = parseTtmlLyrics(SAMPLE_TTML);
    const zhLines = buildTtmlLyricLines(result, 'zh-CN');
    expect(zhLines.map((line) => line.translatedLyric)).toEqual(['你好世界', '第二行']);

    const deLines = buildTtmlLyricLines(result, 'de-DE');
    expect(deLines.map((line) => line.translatedLyric)).toEqual(['Hallo Welt', 'Zweite Zeile']);

    const frLines = buildTtmlLyricLines(result, 'fr-FR');
    expect(frLines.map((line) => line.translatedLyric)).toEqual(['Hallo Welt', 'Zweite Zeile']);
  });
});

describe('resolveTranslationLanguage', () => {
  it('未设置偏好时不自动选择', () => {
    expect(resolveTranslationLanguage('', ['zh-CN', 'en-US'])).toBeNull();
  });

  it('精确匹配优先，其次按主语言匹配', () => {
    expect(resolveTranslationLanguage('zh-CN', ['de-DE', 'zh-CN'])).toBe('zh-CN');
    expect(resolveTranslationLanguage('en-GB', ['de-DE', 'en-US'])).toBe('en-US');
  });

  it('中文按繁简选择变体', () => {
    expect(resolveTranslationLanguage('zh-HK', ['zh-CN', 'zh-TW'])).toBe('zh-TW');
    expect(resolveTranslationLanguage('zh-SG', ['zh-TW', 'zh-CN'])).toBe('zh-CN');
  });

  it('跟随系统语言时按浏览器语言顺序匹配', () => {
    stubSystemLanguages(['fr-FR', 'zh-CN']);
    expect(resolveTranslationLanguage(TRANSLATION_LANGUAGE_AUTO, ['zh-CN', 'zh-TW'])).toBe('zh-CN');
  });

  it('系统语言不在歌词内时返回 null（回退第一个翻译）', () => {
    stubSystemLanguages(['fr-FR']);
    expect(resolveTranslationLanguage(TRANSLATION_LANGUAGE_AUTO, ['zh-CN', 'zh-TW'])).toBeNull();
  });
});

describe('formatTranslationLanguage', () => {
  it('预设语言使用本地化名称', () => {
    expect(formatTranslationLanguage('zh-CN')).toBe('简体中文');
    expect(formatTranslationLanguage('ja-JP')).toBe('日本語');
  });

  it('未设置 / 跟随系统 / 未标注有明确文案', () => {
    expect(formatTranslationLanguage('')).toBe('未设置');
    expect(formatTranslationLanguage(TRANSLATION_LANGUAGE_AUTO)).toBe('跟随系统语言');
    expect(formatTranslationLanguage('und')).toBe('未标注语言');
  });
});

describe('翻译偏好本地记忆', () => {
  it('语言与「不再询问」开关可写入 / 清除', () => {
    writeStoredTranslationLanguage('zh-CN');
    expect(readStoredTranslationLanguage()).toBe('zh-CN');
    writeStoredTranslationLanguage('');
    expect(readStoredTranslationLanguage()).toBe('');

    writeStoredTranslationAskDisabled(true);
    expect(readStoredTranslationAskDisabled()).toBe(true);
    writeStoredTranslationAskDisabled(false);
    expect(readStoredTranslationAskDisabled()).toBe(false);
  });
});
