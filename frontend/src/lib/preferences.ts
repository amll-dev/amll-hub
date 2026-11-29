import type {
  AmllBackgroundRendererId,
  AmllLyricSizePreset,
  UserPreferences,
} from './types';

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

/** 常用字号预设之外的默认值都与 AMLL / 编辑器现有默认保持一致 */
export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  amll: {
    renderer: 'mesh',
    flowSpeed: 2,
    staticMode: false,
    fps: 60,
    renderScale: 1,
    sizePreset: 'medium',
    fontFamily: '',
    fontWeight: 600,
    letterSpacing: 'normal',
    enableBlur: true,
    enableScale: true,
    enableSpring: true,
    wordFadeWidth: 0.5,
    showTranslation: true,
    showRoman: true,
    swapTransRoman: false,
  },
  editor: {
    backgroundKey: '',
    opacity: 0.4,
    mask: 0.2,
    blur: 0,
    brightness: 1,
  },
};

/** 用默认值补齐后端可能缺失的字段（老数据 / 局部更新回执） */
export function normalizeUserPreferences(
  data?: Partial<UserPreferences> | null
): UserPreferences {
  if (!data) return DEFAULT_USER_PREFERENCES;
  return {
    amll: { ...DEFAULT_USER_PREFERENCES.amll, ...data.amll },
    editor: { ...DEFAULT_USER_PREFERENCES.editor, ...data.editor },
  };
}
