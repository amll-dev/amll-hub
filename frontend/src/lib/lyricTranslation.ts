/**
 * 歌词翻译语言偏好：取值约定、语言展示名、系统语言匹配与本地记忆。
 *
 * 语言偏好取值：
 * - `''`：尚未选择，播放时默认显示第一个翻译
 * - `'auto'`：跟随系统 / 浏览器语言
 * - 其他：BCP-47 语言标签（如 `zh-CN`）
 *
 * 是否弹窗询问由 `translationAskDisabled` 单独控制（默认每次都问）。
 */
export const TRANSLATION_LANGUAGE_AUTO = 'auto';

/** 未标注 xml:lang 的翻译在内部使用的占位标签 */
export const TRANSLATION_LANGUAGE_UND = 'und';

const STORAGE_KEY = 'amll-hub:lyric-translation-language';
const ASK_DISABLED_STORAGE_KEY = 'amll-hub:lyric-translation-ask-disabled';

/** 弹窗里展示的一种可用翻译语言 */
export interface TranslationLanguageOption {
  /** BCP-47 语言标签；未标注时为 `und` */
  code: string;
  /** 展示名，如「简体中文」 */
  label: string;
  /** 该语言的一句示例翻译，用于辅助选择 */
  sample: string;
}

/** 代表性的翻译语言集合（弹窗与个性化设置共用） */
export const TRANSLATION_LANGUAGE_PRESETS: { code: string; label: string }[] = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'ja-JP', label: '日本語' },
  { code: 'ko-KR', label: '한국어' },
  { code: 'en-US', label: 'English' },
  { code: 'de-DE', label: 'Deutsch' },
  { code: 'es-ES', label: 'Español' },
  { code: 'fr-FR', label: 'Français' },
  { code: 'it-IT', label: 'Italiano' },
  { code: 'pt-BR', label: 'Português' },
  { code: 'ru-RU', label: 'Русский' },
  { code: 'id-ID', label: 'Bahasa Indonesia' },
  { code: 'th-TH', label: 'ไทย' },
  { code: 'vi-VN', label: 'Tiếng Việt' },
  { code: 'tr-TR', label: 'Türkçe' },
  { code: 'ar-SA', label: 'العربية' },
  { code: 'hi-IN', label: 'हिन्दी' },
  { code: 'nl-NL', label: 'Nederlands' },
  { code: 'pl-PL', label: 'Polski' },
  { code: 'uk-UA', label: 'Українська' },
  { code: 'ms-MY', label: 'Bahasa Melayu' },
];

const PRIMARY_LANGUAGE_LABELS: Record<string, string> = {
  zh: '中文',
  en: '英语',
  ja: '日语',
  ko: '韩语',
  de: '德语',
  es: '西班牙语',
  fr: '法语',
  it: '意大利语',
  pt: '葡萄牙语',
  ru: '俄语',
  id: '印度尼西亚语',
  th: '泰语',
  vi: '越南语',
  tr: '土耳其语',
  ar: '阿拉伯语',
  hi: '印地语',
  nl: '荷兰语',
  pl: '波兰语',
  uk: '乌克兰语',
  ms: '马来语',
};

/** 读取本地保存的翻译语言偏好（未登录用户的记忆） */
export function readStoredTranslationLanguage(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    // 隐私模式 / 禁用存储时按未设置处理
    return '';
  }
}

/** 写入本地翻译语言偏好；空串表示清除 */
export function writeStoredTranslationLanguage(value: string): void {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, value);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // localStorage 不可用时忽略
  }
}

/** 读取本地「播放时不再询问翻译版本」开关 */
export function readStoredTranslationAskDisabled(): boolean {
  try {
    return localStorage.getItem(ASK_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 写入本地「播放时不再询问翻译版本」开关 */
export function writeStoredTranslationAskDisabled(value: boolean): void {
  try {
    if (value) localStorage.setItem(ASK_DISABLED_STORAGE_KEY, '1');
    else localStorage.removeItem(ASK_DISABLED_STORAGE_KEY);
  } catch {
    // localStorage 不可用时忽略
  }
}

/** 语言标签 → 展示名（优先预设的本地化名称，其次 Intl，最后回退主语言） */
export function formatTranslationLanguage(code: string): string {
  if (!code) return '未设置';
  if (code === TRANSLATION_LANGUAGE_AUTO) return '跟随系统语言';
  if (code === TRANSLATION_LANGUAGE_UND) return '未标注语言';

  const preset = TRANSLATION_LANGUAGE_PRESETS.find(
    (item) => item.code.toLowerCase() === code.toLowerCase()
  );
  if (preset) return preset.label;

  try {
    const displayNames = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
    const name = displayNames.of(code);
    if (name && name !== code) return name;
  } catch {
    // 老浏览器不支持 DisplayNames
  }

  const primary = code.split('-')[0]?.toLowerCase() ?? '';
  const primaryLabel = PRIMARY_LANGUAGE_LABELS[primary];
  return primaryLabel ? `${primaryLabel}（${code}）` : code;
}

/** 系统 / 浏览器按偏好排序的语言标签 */
function systemLanguageTags(): string[] {
  if (typeof navigator === 'undefined') return [];
  const tags = navigator.languages?.length ? navigator.languages : [navigator.language];
  return tags.filter((tag): tag is string => !!tag);
}

/** 在可用语言里找一个与 tag 最贴近的项 */
function matchAvailableLanguage(tag: string, available: string[]): string | null {
  const normalized = tag.replace(/_/g, '-').toLowerCase();
  if (!normalized) return null;

  const exact = available.find((item) => item.toLowerCase() === normalized);
  if (exact) return exact;

  const primary = normalized.split('-')[0];
  const samePrimary = available.filter((item) => item.toLowerCase().split('-')[0] === primary);
  if (samePrimary.length === 0) return null;

  // 中文繁简 / 日英混排等场景：优先同书写体系的变体
  if (primary === 'zh') {
    const traditional = ['tw', 'hk', 'mo', 'hant'];
    const simplified = ['cn', 'sg', 'hans'];
    const prefer = traditional.some((part) => normalized.includes(part)) ? traditional : simplified;
    const variant = samePrimary.find((item) => {
      const lower = item.toLowerCase();
      return prefer.some((part) => lower.includes(part));
    });
    if (variant) return variant;
  }

  return samePrimary[0] ?? null;
}

/** 按偏好解析出实际使用的语言标签；返回 null 表示交给解析器取第一个翻译 */
export function resolveTranslationLanguage(preference: string, available: string[]): string | null {
  if (!preference || available.length === 0) return null;
  if (preference === TRANSLATION_LANGUAGE_AUTO) {
    for (const tag of systemLanguageTags()) {
      const hit = matchAvailableLanguage(tag, available);
      if (hit) return hit;
    }
    return null;
  }
  return matchAvailableLanguage(preference, available);
}
