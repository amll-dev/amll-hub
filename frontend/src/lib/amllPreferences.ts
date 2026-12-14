import type { BaseRenderer } from '@applemusic-like-lyrics/core';
import {
  LYRIC_BACKGROUND_RENDERER_STORAGE_KEY,
  LyricSizePreset,
  enableLyricLineBlurEffectAtom,
  enableLyricLineScaleEffectAtom,
  enableLyricLineSpringAnimationAtom,
  enableLyricRomanLineAtom,
  enableLyricSwapTransRomanLineAtom,
  enableLyricTranslationLineAtom,
  isolationRendererOptionsAtom,
  lyricBackgroundFPSAtom,
  lyricBackgroundRenderScaleAtom,
  lyricBackgroundRendererAtom,
  lyricBackgroundStaticModeAtom,
  lyricFontFamilyAtom,
  lyricFontWeightAtom,
  lyricLetterSpacingAtom,
  lyricSizePresetAtom,
  lyricWordFadeWidthAtom,
  resolveBackgroundRenderer,
  titaniumRendererOptionsAtom,
} from '@applemusic-like-lyrics/react-full';
import { createStore } from 'jotai';
import { lyricTranslationAskDisabledAtom, lyricTranslationLanguageAtom } from '@/atoms/player';
import {
  writeStoredTranslationAskDisabled,
  writeStoredTranslationLanguage,
} from './lyricTranslation';
import { installLyricSpringHook, setLyricSpringParams } from './amllPlayer';
import { DEFAULT_USER_PREFERENCES, isDefaultSpringParams } from './preferences';
import type {
  AmllBackgroundRendererId,
  AmllLyricSizePreset,
  AmllPreferences,
  AmllSpringParams,
} from './types';

/** 与 react-full 共享同一个 jotai store 类型 */
type AppStore = ReturnType<typeof createStore>;

type RendererConstructor = new (canvas: HTMLCanvasElement) => BaseRenderer;

/** 字号预设：字符串联合 → AMLL 枚举 */
const SIZE_PRESET_MAP: Record<AmllLyricSizePreset, LyricSizePreset> = {
  tiny: LyricSizePreset.Tiny,
  'extra-small': LyricSizePreset.ExtraSmall,
  small: LyricSizePreset.Small,
  medium: LyricSizePreset.Medium,
  large: LyricSizePreset.Large,
  'extra-large': LyricSizePreset.ExtraLarge,
  huge: LyricSizePreset.Huge,
};

/**
 * PrebuiltLyricPlayer 没有把流动速度暴露成 atom，只能通过包装渲染器类，
 * 在实例化时调用 setFlowSpeed。
 *
 * 类按渲染器 id 缓存（而不是 id+速度）：拖动速度滑块时不再每帧生成新类，
 * 当前实例通过 currentRenderer 直接更新速度。
 */
const rendererCache = new Map<string, RendererConstructor>();
const flowSpeedById = new Map<string, number>();

/**
 * 当前渲染器实例（单引用）。
 *
 * 原来用 Map<实例, id> 记录所有历史实例，只在构造时写入、从不删除：
 * 播放器每次重建都会 new 一个新实例并永久留在 Map 里，而每个实例都持有
 * canvas 与 WebGL 上下文，歌词页开久了会持续涨内存直至上下文丢失。
 * 这里只保留最新实例，旧的随播放器卸载被回收。
 */
let currentRenderer: { id: AmllBackgroundRendererId; instance: BaseRenderer } | null = null;

function resolveRenderer(
  id: AmllBackgroundRendererId,
  flowSpeed: number
): RendererConstructor | 'css-bg' {
  const resolved = resolveBackgroundRenderer(id);
  if (resolved === 'css-bg') return 'css-bg';

  flowSpeedById.set(id, flowSpeed);
  const cached = rendererCache.get(id);
  if (cached) return cached;

  // BaseRenderer 是抽象类，直接继承会要求实现全部抽象成员；
  // resolveBackgroundRenderer 返回的其实是具体渲染器，这里用构造签名绕过类型检查
  const Base = resolved as unknown as new (canvas: HTMLCanvasElement) => object;
  class FlowSpeedRenderer extends Base {
    constructor(canvas: HTMLCanvasElement) {
      super(canvas);
      const instance = this as unknown as BaseRenderer;
      currentRenderer = { id, instance };
      instance.setFlowSpeed(flowSpeedById.get(id) ?? flowSpeed);
    }
  }
  rendererCache.set(id, FlowSpeedRenderer as unknown as RendererConstructor);
  return FlowSpeedRenderer as unknown as RendererConstructor;
}

/** 把最新流动速度同步到当前实例（无需重建渲染器类） */
function updateFlowSpeed(id: AmllBackgroundRendererId, flowSpeed: number): void {
  flowSpeedById.set(id, flowSpeed);
  if (currentRenderer && currentRenderer.id === id) {
    currentRenderer.instance.setFlowSpeed(flowSpeed);
  }
}

/**
 * 应用歌词翻译语言偏好：写入全局 atom 并记忆到本地。
 * 账号侧持久化由调用方决定（弹窗选择 / 个性化页保存 / 登录同步）。
 */
export function applyLyricTranslationPreference(store: AppStore, value: string): void {
  store.set(lyricTranslationLanguageAtom, value);
  writeStoredTranslationLanguage(value);
}

/** 应用「播放时不再询问翻译版本」开关并记忆到本地 */
export function applyLyricTranslationAskPreference(store: AppStore, value: boolean): void {
  store.set(lyricTranslationAskDisabledAtom, value);
  writeStoredTranslationAskDisabled(value);
}

/** 把账号偏好写入 AMLL 全局 atoms，歌词页下次渲染即生效 */
export function applyAmllPreferences(store: AppStore, prefs: AmllPreferences): void {
  // AMLL 的渲染器 atom 不落 localStorage，这里同步一份，
  // 让下次启动在接口返回前也能直接用上次的渲染器（值没变时不重复写）
  try {
    if (localStorage.getItem(LYRIC_BACKGROUND_RENDERER_STORAGE_KEY) !== prefs.renderer) {
      localStorage.setItem(LYRIC_BACKGROUND_RENDERER_STORAGE_KEY, prefs.renderer);
    }
  } catch {
    // localStorage 不可用时忽略
  }

  // 速度是数值项：直接更新实例，避免每帧重建渲染器类 / 重设 atom
  updateFlowSpeed(prefs.renderer, prefs.flowSpeed);

  store.set(lyricBackgroundRendererAtom, {
    renderer: resolveRenderer(prefs.renderer, prefs.flowSpeed),
  });
  store.set(lyricBackgroundStaticModeAtom, prefs.staticMode);
  store.set(lyricBackgroundFPSAtom, prefs.fps);
  store.set(lyricBackgroundRenderScaleAtom, prefs.renderScale);
  store.set(lyricSizePresetAtom, SIZE_PRESET_MAP[prefs.sizePreset] ?? LyricSizePreset.Medium);
  store.set(lyricFontFamilyAtom, prefs.fontFamily);
  store.set(lyricFontWeightAtom, prefs.fontWeight);
  store.set(lyricLetterSpacingAtom, prefs.letterSpacing || 'normal');
  store.set(enableLyricLineBlurEffectAtom, prefs.enableBlur);
  store.set(enableLyricLineScaleEffectAtom, prefs.enableScale);
  store.set(enableLyricLineSpringAnimationAtom, prefs.enableSpring);
  store.set(lyricWordFadeWidthAtom, prefs.wordFadeWidth);
  store.set(enableLyricTranslationLineAtom, prefs.showTranslation);
  store.set(enableLyricRomanLineAtom, prefs.showRoman);
  store.set(enableLyricSwapTransRomanLineAtom, prefs.swapTransRoman);

  // 渲染器专属选项：取色算法对 Isolation / Titanium 都生效，其余按渲染器各管各的
  store.set(isolationRendererOptionsAtom, (prev) => ({
    ...prev,
    lightWave: prefs.isolation.lightWave,
    dithering: prefs.isolation.dithering,
    paletteAlgorithm: prefs.paletteAlgorithm,
  }));
  store.set(titaniumRendererOptionsAtom, (prev) => ({
    ...prev,
    grain: prefs.titanium.grain,
    sparkle: prefs.titanium.sparkle,
    sheen: prefs.titanium.sheen,
    metalness: prefs.titanium.metalness,
    crestShiftMs: prefs.titanium.crestShiftMs,
    dithering: prefs.titanium.dithering,
    paletteAlgorithm: prefs.paletteAlgorithm,
  }));

  // 弹簧参数只能下发给播放器实例；参数仍是默认值时交回 AMLL 按歌词间隔自动调整
  installLyricSpringHook();
  const pickSpring = (params: AmllSpringParams, preset: AmllSpringParams) =>
    prefs.enableSpring && !isDefaultSpringParams(params, preset) ? params : null;
  setLyricSpringParams(
    pickSpring(prefs.posYSpring, DEFAULT_USER_PREFERENCES.amll.posYSpring),
    pickSpring(prefs.scaleSpring, DEFAULT_USER_PREFERENCES.amll.scaleSpring)
  );
}
