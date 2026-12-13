/** 播放器侧的 TTML 多语言翻译处理 */
import type { LyricLine } from '@applemusic-like-lyrics/lyric';
import { TTMLParser, toAmllLyrics, type TTMLResult } from '@applemusic-like-lyrics/ttml';
import {
  formatTranslationLanguage,
  TRANSLATION_LANGUAGE_UND,
  type TranslationLanguageOption,
} from './lyricTranslation';

/** 解析后的 TTML：原始结果（用于切换语言时重新降级）+ 可选翻译语言 */
export interface ParsedTtmlLyrics {
  result: TTMLResult;
  languages: TranslationLanguageOption[];
}

/** 收集 TTML 里实际出现过、且至少有一句非空文本的翻译语言（按首次出现排序） */
function collectTranslationLanguages(result: TTMLResult): TranslationLanguageOption[] {
  const samples = new Map<string, string>();
  const collect = (translations: { language?: string; text: string }[] | undefined) => {
    for (const item of translations ?? []) {
      const text = item.text?.trim();
      if (!text) continue;
      const code = item.language?.trim() || TRANSLATION_LANGUAGE_UND;
      if (!samples.has(code)) samples.set(code, text);
    }
  };

  for (const line of result.lines) {
    collect(line.translations);
    collect(line.backgroundVocal?.translations);
  }

  return Array.from(samples, ([code, sample]) => ({
    code,
    label: formatTranslationLanguage(code),
    // 示例只保留一小段，弹窗里一行展示
    sample: sample.length > 42 ? `${sample.slice(0, 42)}…` : sample,
  }));
}

/** 解析 TTML 文本，保留多语言翻译信息 */
export function parseTtmlLyrics(ttml: string): ParsedTtmlLyrics {
  const result = TTMLParser.parse(ttml);
  return { result, languages: collectTranslationLanguages(result) };
}

/**
 * 按指定语言生成播放器歌词行。
 * `language` 为空或该语言不存在时，交给解析器取第一个翻译。
 */
export function buildTtmlLyricLines(result: TTMLResult, language: string | null): LyricLine[] {
  const amll = toAmllLyrics(result, language ? { translationLanguage: language } : undefined);
  // ttml 的 AmllLyricLine 与 lyric 的 LyricLine 结构一致，仅类型声明来源不同
  return amll.lines as unknown as LyricLine[];
}
