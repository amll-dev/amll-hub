import type {
  AmllBackgroundRendererId,
  AmllLyricSizePreset,
  AmllPaletteAlgorithm,
  AmllSpringParams,
  UserPreferences,
} from './types';
import { TRANSLATION_LANGUAGE_AUTO, TRANSLATION_LANGUAGE_PRESETS } from './lyricTranslation';

/** AMLL 背景渲染器选项（与 react-full 的 BACKGROUND_RENDERERS 对齐） */
export const AMLL_RENDERER_OPTIONS: {
  value: AmllBackgroundRendererId;
  label: string;
  description: string;
}[] = [
  {
    value: 'mesh',
    label: 'Mesh Gradient 渲染器',
    description: '跟随封面取色的流动网格，AMLL 默认',
  },
  { value: 'pixi', label: 'Pixi 渲染器', description: '基于 PixiJS 的流体效果，显卡占用略高' },
  {
    value: 'isolation',
    label: 'Isolation 渲染器',
    description: '大色块渐变，画面更安静',
  },
  {
    value: 'titanium',
    label: 'Titanium 流沙渲染器',
    description: '金属质感的流沙效果',
  },
];

/** 歌词字号预设选项（与 AMLL LyricSizePreset 枚举一致） */
export const AMLL_SIZE_PRESET_OPTIONS: { value: AmllLyricSizePreset; label: string }[] = [
  { value: 'tiny', label: '极小' },
  { value: 'extra-small', label: '很小' },
  { value: 'small', label: '小' },
  { value: 'medium', label: '标准' },
  { value: 'large', label: '大' },
  { value: 'extra-large', label: '很大' },
  { value: 'huge', label: '极大' },
];

/** 背景取色算法选项（Isolation / Titanium 渲染器共用） */
export const AMLL_PALETTE_ALGORITHM_OPTIONS: { value: AmllPaletteAlgorithm; label: string }[] = [
  { value: 'auto', label: '自动择优（K-Means / 八叉树）' },
  { value: 'kmeans', label: 'K-Means 聚类' },
  { value: 'octtree', label: '八叉树量化' },
];

/** 歌词翻译语言选项：未设置 / 跟随系统 / 常见语言 */
export const AMLL_TRANSLATION_LANGUAGE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: '未设置（默认显示第一个翻译）' },
  { value: TRANSLATION_LANGUAGE_AUTO, label: '跟随系统语言' },
  ...TRANSLATION_LANGUAGE_PRESETS.map((item) => ({ value: item.code, label: item.label })),
];

/** 常用字号预设之外的默认值都与 AMLL / 编辑器现有默认保持一致 */
export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  amll: {
    renderer: 'mesh',
    flowSpeed: 2,
    staticMode: false,
    fps: 60,
    renderScale: 1,
    paletteAlgorithm: 'auto',
    // 下面两组默认值与 core 里 IsolationRenderer / TitaniumRenderer.defaultOptions 一致
    titanium: {
      grain: 0.7,
      sparkle: 0.75,
      sheen: 0.5,
      metalness: 0.35,
      crestShiftMs: 2000,
      dithering: true,
    },
    isolation: {
      lightWave: false,
      dithering: true,
    },
    sizePreset: 'medium',
    fontFamily: '',
    fontWeight: 600,
    letterSpacing: 'normal',
    enableBlur: true,
    enableScale: true,
    enableSpring: true,
    // 默认值取自 LyricPlayerBase 构造函数里的初始弹簧参数
    posYSpring: { mass: 0.9, damping: 15, stiffness: 90, soft: false },
    scaleSpring: { mass: 2, damping: 25, stiffness: 100, soft: false },
    wordFadeWidth: 0.5,
    showTranslation: true,
    showRoman: true,
    swapTransRoman: false,
    translationLanguage: '',
    translationAskDisabled: false,
  },
  editor: {
    backgroundKey: '',
    opacity: 0.4,
    mask: 0.2,
    blur: 0,
    brightness: 1,
  },
};

/** 弹簧参数是否仍是默认值（默认值下交给 AMLL 自己按歌词间隔调整） */
export function isDefaultSpringParams(
  current: AmllSpringParams,
  preset: AmllSpringParams
): boolean {
  return (
    current.mass === preset.mass &&
    current.damping === preset.damping &&
    current.stiffness === preset.stiffness &&
    current.soft === preset.soft
  );
}

/** 用默认值补齐后端可能缺失的字段（老数据 / 局部更新回执） */
export function normalizeUserPreferences(data?: Partial<UserPreferences> | null): UserPreferences {
  if (!data) return DEFAULT_USER_PREFERENCES;
  const defaults = DEFAULT_USER_PREFERENCES;
  const amll = data.amll;
  return {
    amll: {
      ...defaults.amll,
      ...amll,
      // 嵌套对象要单独铺默认值，浅合并会把整组选项覆盖成 undefined
      titanium: { ...defaults.amll.titanium, ...amll?.titanium },
      isolation: { ...defaults.amll.isolation, ...amll?.isolation },
      posYSpring: { ...defaults.amll.posYSpring, ...amll?.posYSpring },
      scaleSpring: { ...defaults.amll.scaleSpring, ...amll?.scaleSpring },
    },
    editor: { ...defaults.editor, ...data.editor },
  };
}
