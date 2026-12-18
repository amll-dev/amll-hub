import { useCallback, useEffect, useRef, useState } from 'react';
import { useAtom, useStore } from 'jotai';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { getToken } from '@/lib/auth';
import { openLogin } from '@/atoms/auth';
import { qmCoverProxy, qmToLyricLines } from '@/lib/qm';
import { normalizeNcmLevel } from '@/lib/quality';
import {
  resolveTranslationLanguage,
  TRANSLATION_LANGUAGE_AUTO,
  writeStoredTranslationAskDisabled,
  writeStoredTranslationLanguage,
} from '@/lib/lyricTranslation';
import type { ParsedTtmlLyrics } from '@/lib/ttmlTranslation';
import { useAuth } from '@/hooks/useAuth';
import { useUpdateUserPreferences, useUserPreferences } from '@/hooks/useUserPreferences';
import type { MusicPlatform, QmQuality, SearchHit } from '@/lib/types';
import {
  NCM_QUALITY_ORDER,
  trackAtom,
  playingAtom,
  currentAtom,
  durationAtom,
  loadingAtom,
  errorAtom,
  selectRequestAtom,
  shuffleAtom,
  repeatModeAtom,
  volumeAtom,
  mutedAtom,
  lyricDataAtom,
  lyricLoadingAtom,
  lyricErrorAtom,
  lyricTranslationLanguageAtom,
  lyricTranslationAskDisabledAtom,
  translationSelectRequestAtom,
  qualityAtom,
  actualQualityAtom,
  playlistAtom,
  currentIndexAtom,
  showPlaylistPanelAtom,
  type NcmQuality,
  type PlayerTrack,
  type PlaylistItem,
  type SelectChoice,
} from '@/atoms/player';

// ===== 代码级开关 =====
/** 背景鼓点跳动开关（true=低频能量驱动背景随音乐律动，false=完全关闭） */
const BEAT_ENABLED = true;

// ===== 无缝播放（Crossfade）常量 =====
/** 自然播完续播的交叉淡化秒数 */
const CROSSFADE_NATURAL = 6;
/** 手动切歌的快速淡化秒数 */
const CROSSFADE_MANUAL = 2;
/** 转场时旧轨送入混响的量（DJ "甩出去"的余韵） */
const REVERB_SEND_LEVEL = 0.3;
/** 转场前段保持透明的比例：此区间内纯 crossfade，扫频/混响之后才渐入，
 * 避免处理痕迹一开始就砸下来（听感"先自然重叠、后逐渐分离"） */
const TRANSITION_HOLD_RATIO = 0.4;
/** 预加载 URL 新鲜度阈值：超过该时长且距曲目结束不足 60s 时重新解析（网易云 CDN URL 会过期） */
const PRELOAD_REFRESH_MS = 10 * 60_000;

// ===== 音质可播性 =====
const DOLBY_HINT = '杜比全景声暂不支持播放，可改选其它音质；或下载后用本地播放器收听';

/** 该音质是否能在浏览器里直接播放 */
function isUnplayableQuality(quality: NcmQuality): boolean {
  return quality === 'dolby';
}

/** 把播放失败的原因翻译成用户能看懂的话 */
function describePlayError(e: unknown): string {
  const err = e as { name?: string; message?: string; code?: number };
  // MediaError: 1=ABORTED 2=NETWORK 3=DECODE 4=SRC_NOT_SUPPORTED
  if (err?.name === 'NotSupportedError' || err?.code === 4 || err?.code === 3) {
    return '浏览器无法解码该音频的编码，请改选其它音质';
  }
  return `播放失败：${err?.message || String(e)}`;
}

// 恒功率淡化曲线（cos/sin，同 SeamlessDJPlayer 的恒功率交叉淡化；
// 相比 linear 曲线中点不失真，总能量恒定）
const POWER_CURVE_STEPS = 64;
const POWER_DOWN_CURVE = new Float32Array(POWER_CURVE_STEPS);
const POWER_UP_CURVE = new Float32Array(POWER_CURVE_STEPS);
for (let i = 0; i < POWER_CURVE_STEPS; i++) {
  const angle = (i / (POWER_CURVE_STEPS - 1)) * (Math.PI / 2);
  POWER_DOWN_CURVE[i] = Math.cos(angle);
  POWER_UP_CURVE[i] = Math.sin(angle);
}

// 复位扫频滤波器为透明（lowpass@22050，人耳听感无衰减）
const resetFilterParam = (filter: BiquadFilterNode | null, ctx: AudioContext) => {
  if (!filter) return;
  filter.frequency.cancelScheduledValues(ctx.currentTime);
  filter.frequency.setValueAtTime(22050, ctx.currentTime);
  filter.type = 'lowpass';
};

// 程序生成混响脉冲响应（指数衰减噪声，同参考实现的 createReverbIR）
const createReverbIR = (ctx: AudioContext): AudioBuffer => {
  const rate = ctx.sampleRate;
  const length = Math.floor(rate * 2.5);
  const decay = 2.5;
  const impulse = ctx.createBuffer(2, length, rate);
  for (let c = 0; c < 2; c++) {
    const d = impulse.getChannelData(c);
    for (let i = 0; i < length; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
};

// 等待 audio 元素缓冲就绪（canplay / error / 超时），用于上一曲即时混音切换
const waitForReady = (el: HTMLAudioElement, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    if (el.readyState >= el.HAVE_FUTURE_DATA) {
      resolve(true);
      return;
    }
    const done = (ok: boolean) => {
      window.clearTimeout(timer);
      el.removeEventListener('canplay', onCanPlay);
      el.removeEventListener('error', onError);
      resolve(ok);
    };
    const onCanPlay = () => done(true);
    const onError = () => done(false);
    const timer = window.setTimeout(() => done(el.readyState >= el.HAVE_FUTURE_DATA), timeoutMs);
    el.addEventListener('canplay', onCanPlay);
    el.addEventListener('error', onError);
  });

// 扫描 AudioBuffer 首尾静音：以 50ms 窗口计算峰值，低于阈值视为静音
// （用于 DJ 转场：跳过新歌开头静音、旧歌提前转场盖过尾部静音）
const SILENCE_WIN = 0.05;
const SILENCE_THRESHOLD = 0.01; // ~-40dB
const SILENCE_MAX_SCAN = 15; // 最多扫描首/尾各 15 秒
const detectSilence = (buffer: AudioBuffer): { leading: number; trailing: number } => {
  const ch = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const win = Math.floor(sr * SILENCE_WIN);
  const isSilent = (from: number, to: number) => {
    let peak = 0;
    for (let i = from; i < to && i < ch.length; i++) {
      const v = Math.abs(ch[i] ?? 0);
      if (v > peak) peak = v;
    }
    return peak < SILENCE_THRESHOLD;
  };
  let leading = 0;
  const leadingLimit = Math.min(ch.length, sr * SILENCE_MAX_SCAN);
  for (let i = 0; i + win <= leadingLimit; i += win) {
    if (!isSilent(i, i + win)) break;
    leading = (i + win) / sr;
  }
  let trailing = 0;
  const trailingLimit = Math.max(0, buffer.length - sr * SILENCE_MAX_SCAN);
  for (let i = buffer.length; i - win >= trailingLimit; i -= win) {
    if (!isSilent(i - win, i)) break;
    trailing = (buffer.length - (i - win)) / sr;
  }
  return { leading, trailing };
};

/** 已预解析并缓冲到 standby 元素的下一首 */
interface PreloadedNext {
  /** 播放列表索引 */
  index: number;
  songId: string;
  quality: NcmQuality;
  /** 已解析完成的完整曲目信息 */
  track: PlayerTrack;
  /** 解析完成时间戳，用于新鲜度判断 */
  resolvedAt: number;
  /** 新歌开头静音秒数 */
  leadingSilence: number;
  /** 新歌结尾静音秒数 */
  trailingSilence: number;
}

/** 播放器命令式动作集合（由 PlayerBoot 每次渲染同步填充，usePlayer 展开给消费方） */
export interface PlayerActions {
  toggle: () => void;
  /** 仅暂停 */
  pause: () => void;
  seek: (sec: number) => void;
  playHit: (hit: SearchHit) => Promise<void>;
  playNcmSong: (
    songId: string,
    meta: {
      name?: string;
      artists?: string;
      cover?: string;
      skipTtml?: boolean;
      customTtml?: string;
      /** 来源平台 */
      platform?: MusicPlatform;
      /** QM 档位 */
      level?: string;
    }
  ) => Promise<void>;
  playDirect: (opts: {
    audioUrl: string;
    title: string;
    artists?: string;
    cover?: string;
    customTtml?: string;
  }) => void;
  close: () => void;
  resolveSelect: (choice: SelectChoice | null) => void;
  /** 翻译语言选择弹窗：null 表示本次不选；确定后按需保存并停止询问 */
  resolveTranslation: (choice: { language: string; dontAskAgain: boolean } | null) => void;
  toggleShuffle: () => void;
  cycleRepeatMode: () => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  openLyricsPage: () => void;
  setQuality: (q: NcmQuality) => void;
  cycleQuality: () => void;
  reloadWithQuality: (q: NcmQuality | QmQuality) => Promise<void>;
  togglePlaylistPanel: () => void;
  closePlaylistPanel: () => void;
  playAll: (items: PlaylistItem[]) => void;
  playNext: (auto?: boolean) => void;
  playPrev: () => void;
  playAtIndex: (index: number) => void;
  removeFromPlaylist: (index: number) => void;
  clearPlaylist: () => void;
}

/**
 * 播放器动作的模块级载体：Boot 渲染期间同步赋值。
 * usePlayer() 展开后消费方拿到的永远是最新引用，无需 Context。
 */
export const playerActions = {} as PlayerActions;

/**
 * 播放器引擎 Boot（替代原 PlayerProvider）：
 * 持有双 audio 元素、Web Audio 转场图、FFT 采集与全部播放动作。
 * 状态存放在 atoms/player（jotai 全局 store），本组件只承载引擎副作用，
 * 渲染 null，挂在 Layout 顶层一次即可。
 */
export function PlayerBoot() {
  const store = useStore();
  // 双 audio 元素 A/B 轮换：active 播放当前曲目，standby 预加载下一首，
  const audioARef = useRef<HTMLAudioElement | null>(null);
  const audioBRef = useRef<HTMLAudioElement | null>(null);
  const activeElRef = useRef<HTMLAudioElement | null>(null);
  const standbyElRef = useRef<HTMLAudioElement | null>(null);
  // Web Audio 图中与两个元素一一对应的 GainNode
  const activeGainRef = useRef<GainNode | null>(null);
  const standbyGainRef = useRef<GainNode | null>(null);
  // 转场扫频滤波器
  const activeFilterRef = useRef<BiquadFilterNode | null>(null);
  const standbyFilterRef = useRef<BiquadFilterNode | null>(null);
  // 转场混响 send
  const activeSendRef = useRef<GainNode | null>(null);
  const standbySendRef = useRef<GainNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  // 音频图绑定失败后不再重试（见 ensureAudioContext）
  const audioGraphFailedRef = useRef(false);
  const analyserRef = useRef<AnalyserNode | null>(null);
  // 用 ref 持有 audio，避免 effect 重建
  if (audioARef.current === null && typeof Audio !== 'undefined') {
    const createEl = () => {
      const el = new Audio();
      el.preload = 'auto';
      // 必须设置 crossOrigin：createMediaElementSource 会把 audio 输出
      el.crossOrigin = 'anonymous';
      return el;
    };
    audioARef.current = createEl();
    audioBRef.current = createEl();
    activeElRef.current = audioARef.current;
    standbyElRef.current = audioBRef.current;
  }

  const [track, setTrack] = useAtom(trackAtom);
  // track 的 ref 镜像
  const trackRef = useRef<PlayerTrack | null>(null);
  trackRef.current = track;
  const [, setPlaying] = useAtom(playingAtom);
  const [, setCurrent] = useAtom(currentAtom);
  const [, setDuration] = useAtom(durationAtom);
  const [, setLoading] = useAtom(loadingAtom);
  const [, setError] = useAtom(errorAtom);
  const [, setSelectRequest] = useAtom(selectRequestAtom);
  const [translationLanguagePref, setTranslationLanguagePref] = useAtom(
    lyricTranslationLanguageAtom
  );
  const [translationAskDisabled, setTranslationAskDisabled] = useAtom(
    lyricTranslationAskDisabledAtom
  );
  const [, setTranslationRequest] = useAtom(translationSelectRequestAtom);
  const { user, loading: authLoading } = useAuth();
  const { data: preferences, isError: preferencesFailed } = useUserPreferences();
  const { mutate: updatePreferences } = useUpdateUserPreferences();
  // 登录态 / 账号偏好都到位后再判断是否弹窗，避免语言未知时误弹；拉取失败按未设置处理
  const preferencesReady =
    !authLoading && (!user || preferences !== undefined || preferencesFailed);
  const [shuffle, setShuffle] = useAtom(shuffleAtom);
  const [repeatMode, setRepeatMode] = useAtom(repeatModeAtom);
  const [volume, setVolumeState] = useAtom(volumeAtom);
  const [muted, setMuted] = useAtom(mutedAtom);
  const [, setLyricData] = useAtom(lyricDataAtom);
  const [, setLyricLoading] = useAtom(lyricLoadingAtom);
  const [, setLyricError] = useAtom(lyricErrorAtom);
  const [quality, setQuality] = useAtom(qualityAtom);
  const [, setActualQuality] = useAtom(actualQualityAtom);
  const [playlist, setPlaylist] = useAtom(playlistAtom);
  const [currentIndex, setCurrentIndex] = useAtom(currentIndexAtom);
  const [, setShowPlaylistPanel] = useAtom(showPlaylistPanelAtom);
  // AMLL 整包是否已按需加载过
  const amllLoadedRef = useRef(false);
  // 保存 playHit 调用时的 resolver，弹窗选择后继续播放流程
  const selectResolverRef = useRef<((choice: SelectChoice | null) => void) | null>(null);
  // 当前曲目的 TTML 解析结果：切换翻译语言 / 偏好到位时复用，无需重新请求
  const ttmlLyricsRef = useRef<{ track: PlayerTrack; payload: ParsedTtmlLyrics } | null>(null);
  // 已就哪首曲目弹过翻译语言选择（用户取消后本次播放不再打扰）
  const translationAskedTrackRef = useRef<PlayerTrack | null>(null);
  // 歌词 effect 最近处理的曲目
  const lyricTrackRef = useRef<PlayerTrack | null>(null);
  // TTML 工具模块缓存
  const ttmlLibRef = useRef<typeof import('@/lib/ttmlTranslation') | null>(null);
  const translationPrefRef = useRef(translationLanguagePref);
  translationPrefRef.current = translationLanguagePref;
  const translationAskDisabledRef = useRef(translationAskDisabled);
  translationAskDisabledRef.current = translationAskDisabled;

  // refs：让 onEnd 闭包能读到最新值
  const playlistRef = useRef(playlist);
  playlistRef.current = playlist;
  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;
  const repeatModeRef = useRef(repeatMode);
  repeatModeRef.current = repeatMode;
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const playNextRef = useRef<(auto?: boolean) => void>(() => {});

  // 已预加载的下一首
  const preloadedRef = useRef<PreloadedNext | null>(null);
  // 预定的下一首索引
  const plannedNextIdxRef = useRef(-1);
  // crossfade 进行中标记
  const transitionRef = useRef(false);
  // 淡变结束清理旧元素的定时器
  const transitionCleanupRef = useRef<number | null>(null);
  // 预加载请求编号
  const preloadReqIdRef = useRef(0);
  // 主播放解析请求编号（连点切歌时丢弃迟到的旧响应）
  const playReqIdRef = useRef(0);
  // 跳过放不了的歌曲（依赖 resolveAndPlay，声明在其前、赋值在其后）
  const skipUnplayableRef = useRef<(reason: string, failedSongId?: string) => void>(() => {});
  // 同一首歌的失败可能同时来自 error 事件 / play() rejection / 回滚重试：按索引 + 请求号去重
  const failureSkipGuardRef = useRef<{ index: number; reqId: number } | null>(null);
  // 连续自动跳过的曲目数：真正播起来（playing 事件）后清零
  const consecutiveSkipRef = useRef(0);
  // 淡变期间挂起的预加载
  const pendingPreloadRef = useRef(false);
  // 上一曲即时混音加载进行中
  const manualLoadRef = useRef(false);
  // 当前 active 曲目的尾部静音秒数
  const currentTrailingSilenceRef = useRef(0);
  // timeupdate 驱动的交叉淡化检查
  const crossfadeCheckRef = useRef<(remaining: number) => void>(() => {});
  // 本次转场上下文：play() 失败 / 新 active 报错时据此回滚普通加载路径。
  // reqId 记录转场发起时的请求序号，回滚前比对，确保期间没有更新的请求被盖掉
  const transitionCtxRef = useRef<{
    el: HTMLAudioElement;
    track: PlayerTrack;
    quality: NcmQuality;
    reqId: number;
  } | null>(null);
  // 回滚中的失败标记：同一次失败会同时触发 error 事件与 play() rejection，只处理一次。
  // reqId 是回滚请求将占用的序号，期间出现更新的请求就说明不是这次失败的重放
  const rollbackTargetRef = useRef<{ el: HTMLAudioElement; reqId: number } | null>(null);
  // 转场失败回滚实现（依赖 resolveAndPlay，声明在其后赋值）
  const rollbackTransitionRef = useRef<(el: HTMLAudioElement, cause: unknown) => void>(() => {});

  // 绑定 audio 事件
  useEffect(() => {
    const els = [audioARef.current, audioBRef.current].filter((el): el is HTMLAudioElement => !!el);
    const onTime = (e: Event) => {
      const el = e.target as HTMLAudioElement;
      if (el !== activeElRef.current) return;
      setCurrent(el.currentTime || 0);
      const dur = el.duration;
      if (Number.isFinite(dur)) crossfadeCheckRef.current(dur - el.currentTime);
    };
    const onDur = (e: Event) => {
      const el = e.target as HTMLAudioElement;
      if (el !== activeElRef.current) return;
      setDuration(el.duration || 0);
    };
    const onEnd = (e: Event) => {
      const el = e.target as HTMLAudioElement;
      if (el !== activeElRef.current) return;
      setPlaying(false);
      // 单曲循环：重播当前
      if (repeatModeRef.current === 'one') {
        el.currentTime = 0;
        void el.play().catch(() => setPlaying(false));
        return;
      }
      // 否则交给 playNext
      playNextRef.current(true);
    };
    const onPlay = (e: Event) => {
      if (e.target !== activeElRef.current) return;
      setPlaying(true);
    };
    // 真正开始出声才清空连续跳过计数，避免「解析成功但解码失败」被误判为可播
    const onPlaying = (e: Event) => {
      if (e.target !== activeElRef.current) return;
      consecutiveSkipRef.current = 0;
      failureSkipGuardRef.current = null;
    };
    const onPause = (e: Event) => {
      if (e.target !== activeElRef.current) return;
      setPlaying(false);
    };
    // 两个元素都要认：转场交换角色后新 active 的错误不能被忽略
    const onError = (e: Event) => {
      const el = e.target as HTMLAudioElement;
      if (el === standbyElRef.current) {
        // standby 加载失败（如 URL 过期）：清空预加载，切歌时回退普通路径
        preloadedRef.current = null;
        return;
      }
      if (el === activeElRef.current) {
        // 无 src（close/abortTransition 后的 load()）不是播放失败，别误报
        if (!el.getAttribute('src')) return;
        // 转场失败（play() rejection 与 error 事件常成对触发）：回滚普通加载路径；
        // 非转场场景或已回滚过，则只做提示 + 复位
        rollbackTransitionRef.current(el, el.error ?? '音频加载失败');
      }
    };
    for (const el of els) {
      el.addEventListener('timeupdate', onTime);
      el.addEventListener('durationchange', onDur);
      el.addEventListener('ended', onEnd);
      el.addEventListener('play', onPlay);
      el.addEventListener('playing', onPlaying);
      el.addEventListener('pause', onPause);
      el.addEventListener('error', onError);
    }
    return () => {
      for (const el of els) {
        el.removeEventListener('timeupdate', onTime);
        el.removeEventListener('durationchange', onDur);
        el.removeEventListener('ended', onEnd);
        el.removeEventListener('play', onPlay);
        el.removeEventListener('playing', onPlaying);
        el.removeEventListener('pause', onPause);
        el.removeEventListener('error', onError);
      }
    };
    // jotai setter 引用稳定，列入 deps 无行为影响（满足 exhaustive-deps）
  }, [setCurrent, setDuration, setPlaying]);

  // 切换曲目时设置 src 并播放
  const pendingSeekRef = useRef<number | null>(null);
  useEffect(() => {
    const audio = activeElRef.current;
    if (!audio || !track) return;
    // crossfade 路径：standby 已设置好 src 且正在播放，重设 src 会中断淡化
    if (transitionRef.current) return;
    let cancelled = false;
    let onLoaded: (() => void) | null = null;
    const onPlayReject = (e: unknown) => {
      if (cancelled) return;
      const err = e as { name?: string } | null;
      // 替换 src 打断的 play() 是正常切歌，不是播放失败
      if (err?.name === 'AbortError') return;
      // 浏览器自动播放策略拦截：换下一首同样会被拦，不跳过，按原样提示
      if (err?.name === 'NotAllowedError') {
        setError(describePlayError(e));
        setPlaying(false);
        return;
      }
      skipUnplayableRef.current(describePlayError(e), track.ncmSongId);
    };
    audio.src = track.audioUrl;
    // 如果有挂起的进度恢复，恢复到该进度
    const seekTo = pendingSeekRef.current;
    pendingSeekRef.current = null;
    if (seekTo !== null && Number.isFinite(seekTo) && seekTo > 0) {
      onLoaded = () => {
        if (cancelled) return;
        try {
          audio.currentTime = Math.min(seekTo, audio.duration || seekTo);
        } catch {
          // 忽略 seek 失败
        }
        setCurrent(audio.currentTime || seekTo);
        audio.play().catch(onPlayReject);
      };
      audio.addEventListener('loadedmetadata', onLoaded, { once: true });
    } else {
      audio.currentTime = 0;
      setCurrent(0);
      audio.play().catch(onPlayReject);
    }
    setDuration(0);
    // 常规切歌
    currentTrailingSilenceRef.current = 0;
    const ctx = audioContextRef.current;
    if (ctx) {
      const now = ctx.currentTime;
      activeGainRef.current?.gain.cancelScheduledValues(now);
      activeGainRef.current?.gain.setValueAtTime(1, now);
      standbyGainRef.current?.gain.cancelScheduledValues(now);
      standbyGainRef.current?.gain.setValueAtTime(0, now);
      resetFilterParam(activeFilterRef.current, ctx);
      resetFilterParam(standbyFilterRef.current, ctx);
      activeSendRef.current?.gain.cancelScheduledValues(ctx.currentTime);
      activeSendRef.current?.gain.setValueAtTime(0, ctx.currentTime);
      standbySendRef.current?.gain.cancelScheduledValues(ctx.currentTime);
      standbySendRef.current?.gain.setValueAtTime(0, ctx.currentTime);
    }
    return () => {
      cancelled = true;
      if (onLoaded) audio.removeEventListener('loadedmetadata', onLoaded);
    };
  }, [track, setCurrent, setDuration, setError, setPlaying]);

  // 初始化 AudioContext + AnalyserNode
  const [analyserReady, setAnalyserReady] = useState(false);
  const ensureAudioContext = useCallback(() => {
    // createMediaElementSource 一旦绑定就无法解绑：绑定失败后每次重试都会
    // InvalidStateError，交叉淡化和频谱永久失效且没有任何提示。失败一次就不再试。
    if (audioGraphFailedRef.current) return;
    if (audioContextRef.current || !audioARef.current || !audioBRef.current) return;
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      const srcA = ctx.createMediaElementSource(audioARef.current);
      const srcB = ctx.createMediaElementSource(audioBRef.current);
      const gainA = ctx.createGain();
      const gainB = ctx.createGain();
      const mkFilter = () => {
        const f = ctx.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = 22050;
        return f;
      };
      const filterA = mkFilter();
      const filterB = mkFilter();
      const sendA = ctx.createGain();
      const sendB = ctx.createGain();
      sendA.gain.value = 0;
      sendB.gain.value = 0;
      const reverb = ctx.createConvolver();
      reverb.buffer = createReverbIR(ctx);
      srcA.connect(gainA);
      srcB.connect(gainB);
      gainA.connect(filterA);
      gainB.connect(filterB);
      filterA.connect(analyser);
      filterB.connect(analyser);
      filterA.connect(sendA);
      filterB.connect(sendB);
      sendA.connect(reverb);
      sendB.connect(reverb);
      reverb.connect(analyser);
      analyser.connect(ctx.destination);
      audioContextRef.current = ctx;
      analyserRef.current = analyser;
      // 按当前角色关联 GainNode / Filter / Send
      const aIsA = activeElRef.current === audioARef.current;
      activeGainRef.current = aIsA ? gainA : gainB;
      standbyGainRef.current = aIsA ? gainB : gainA;
      activeFilterRef.current = aIsA ? filterA : filterB;
      standbyFilterRef.current = aIsA ? filterB : filterA;
      activeSendRef.current = aIsA ? sendA : sendB;
      standbySendRef.current = aIsA ? sendB : sendA;
      activeGainRef.current.gain.value = 1;
      standbyGainRef.current.gain.value = 0;
      setAnalyserReady(true);
    } catch (e) {
      console.warn('[PlayerBoot] AudioContext 初始化失败，背景跳动与交叉淡化将不可用:', e);
      if ((e as Error)?.name === 'InvalidStateError') audioGraphFailedRef.current = true;
    }
  }, []);

  // 卸载清理：dev HMR 或上层 Layout 重挂载时，旧的两个 <audio> 还在播、
  // 旧 AudioContext 不 close，表现为两首歌叠着响，且再没有引用能 pause。
  useEffect(
    () => () => {
      audioARef.current?.pause();
      audioBRef.current?.pause();
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      analyserRef.current = null;
      if (ctx && ctx.state !== 'closed') {
        void ctx.close().catch(() => {
          // 已经关掉 / 正在关闭时忽略
        });
      }
    },
    []
  );

  const toggle = useCallback(() => {
    const audio = activeElRef.current;
    if (!audio || !track) return;
    if (audio.paused) {
      ensureAudioContext();
      audioContextRef.current?.resume().catch(() => {});
      audio.play().catch((e) => {
        setError(describePlayError(e));
        setPlaying(false);
      });
      // 淡变中恢复：standby 出声失败也要反馈，别空 catch
      if (transitionRef.current)
        standbyElRef.current?.play().catch((e) => {
          setError(describePlayError(e));
          setPlaying(false);
        });
    } else {
      audio.pause();
      // 淡变中暂停
      if (transitionRef.current) standbyElRef.current?.pause();
    }
  }, [track, ensureAudioContext, setError, setPlaying]);

  // 静音式暂停
  const pause = useCallback(() => {
    const audio = activeElRef.current;
    if (audio && !audio.paused) audio.pause();
    // 淡变中 standby 也在出声，一并暂停
    if (transitionRef.current) standbyElRef.current?.pause();
  }, []);

  // 预解析并预加载预定下一首到 standby 元素
  const preloadNext = useCallback(async () => {
    const standby = standbyElRef.current;
    const idx = plannedNextIdxRef.current;
    const item = playlistRef.current[idx];
    if (!standby || idx < 0 || !item) {
      preloadedRef.current = null;
      return;
    }
    // 淡变进行中 standby 是旧元素，延迟到淡变结束后再预加载
    if (transitionRef.current) {
      pendingPreloadRef.current = true;
      return;
    }
    // 上一曲即时混音加载进行中：standby 被占用，跳过
    if (manualLoadRef.current) return;
    // 杜比全景声播不了，没必要预载
    if (isUnplayableQuality(qualityRef.current)) {
      preloadedRef.current = null;
      return;
    }
    if (item.platform === 'qq') {
      preloadedRef.current = null;
      return;
    }
    const reqId = ++preloadReqIdRef.current;
    try {
      const info = await api.parseNcmMusic(item.songId, qualityRef.current);
      if (reqId !== preloadReqIdRef.current) return;
      // await 期间「上一曲即时混音」可能已占用 standby，放弃本次预加载
      if (manualLoadRef.current) return;
      if (!info.url) {
        preloadedRef.current = null;
        return;
      }
      const nextTrack: PlayerTrack = {
        title: info.name || item.name || '未知歌曲',
        artists: info.artists || item.artists || '未知歌手',
        cover: info.cover || item.cover,
        audioUrl: info.url,
        ncmSongId: item.songId,
        ncmLyric: info.lyric,
        ncmTLyric: info.tlyric,
      };
      // 后台解码检测首尾静音
      let leadingSilence = 0;
      let trailingSilence = 0;
      const ctx = audioContextRef.current;
      if (ctx) {
        try {
          const res = await fetch(info.url);
          if (manualLoadRef.current) return;
          const ab = await res.arrayBuffer();
          if (reqId !== preloadReqIdRef.current) return;
          if (manualLoadRef.current) return;
          const decoded = await ctx.decodeAudioData(ab);
          if (reqId !== preloadReqIdRef.current) return;
          if (manualLoadRef.current) return;
          const silence = detectSilence(decoded);
          leadingSilence = silence.leading;
          trailingSilence = silence.trailing;
        } catch {
          // 解码失败（格式/内存）：跳过静音检测
        }
      }
      // 解码可能失败/被跳过，写 src 前最后复查一次，绝不覆盖即时混音占用的 standby
      if (manualLoadRef.current) return;
      // preload='auto'：设置 src 后浏览器即开始缓冲
      standby.src = info.url;
      preloadedRef.current = {
        index: idx,
        songId: item.songId,
        quality: qualityRef.current,
        track: nextTrack,
        resolvedAt: Date.now(),
        leadingSilence,
        trailingSilence,
      };
    } catch {
      preloadedRef.current = null;
    }
  }, []);

  // 立即中止进行中的 crossfade：硬停旧元素、增益包络复位
  const abortTransition = useCallback(() => {
    if (!transitionRef.current) return;
    if (transitionCleanupRef.current !== null) {
      window.clearTimeout(transitionCleanupRef.current);
      transitionCleanupRef.current = null;
    }
    const oldEl = standbyElRef.current;
    if (oldEl) {
      oldEl.pause();
      oldEl.removeAttribute('src');
      oldEl.load();
    }
    const ctx = audioContextRef.current;
    if (ctx) {
      const now = ctx.currentTime;
      activeGainRef.current?.gain.cancelScheduledValues(now);
      activeGainRef.current?.gain.setValueAtTime(1, now);
      standbyGainRef.current?.gain.cancelScheduledValues(now);
      standbyGainRef.current?.gain.setValueAtTime(0, now);
      resetFilterParam(activeFilterRef.current, ctx);
      resetFilterParam(standbyFilterRef.current, ctx);
      activeSendRef.current?.gain.cancelScheduledValues(ctx.currentTime);
      activeSendRef.current?.gain.setValueAtTime(0, ctx.currentTime);
      standbySendRef.current?.gain.cancelScheduledValues(ctx.currentTime);
      standbySendRef.current?.gain.setValueAtTime(0, ctx.currentTime);
    }
    transitionRef.current = false;
    // 转场已被中止：旧转场的失败不应再触发回滚
    transitionCtxRef.current = null;
    // 补执行淡变期间挂起的预加载
    if (pendingPreloadRef.current) {
      pendingPreloadRef.current = false;
      void preloadNext();
    }
  }, [preloadNext]);

  // 恒功率交叉淡化 + 双向扫频
  // 跳过新歌开头静音；dur 秒完成过渡
  const startCrossfade = useCallback(
    (dur: number) => {
      const pre = preloadedRef.current;
      const active = activeElRef.current;
      const standby = standbyElRef.current;
      if (!pre || !active || !standby || transitionRef.current) return;
      transitionRef.current = true;
      preloadedRef.current = null;
      plannedNextIdxRef.current = -1;

      const ctx = audioContextRef.current;
      if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => {});
      if (ctx && activeGainRef.current && standbyGainRef.current) {
        const now = ctx.currentTime;
        // 恒功率曲线（cos/sin）：中点两轨各 -3dB
        const outGain = activeGainRef.current.gain;
        const inGain = standbyGainRef.current.gain;
        outGain.cancelScheduledValues(now);
        inGain.cancelScheduledValues(now);
        outGain.setValueCurveAtTime(POWER_DOWN_CURVE, now, dur);
        inGain.setValueCurveAtTime(POWER_UP_CURVE, now, dur);
        if (dur >= CROSSFADE_NATURAL) {
          const hold = now + dur * TRANSITION_HOLD_RATIO;
          const outFilter = activeFilterRef.current;
          const inFilter = standbyFilterRef.current;
          if (outFilter && inFilter) {
            outFilter.type = 'highpass';
            outFilter.frequency.cancelScheduledValues(now);
            outFilter.frequency.setValueAtTime(20, now);
            outFilter.frequency.setValueAtTime(20, hold);
            outFilter.frequency.exponentialRampToValueAtTime(4000, now + dur);
            inFilter.type = 'lowpass';
            inFilter.frequency.cancelScheduledValues(now);
            inFilter.frequency.setValueAtTime(1200, now);
            inFilter.frequency.setValueAtTime(1200, hold);
            inFilter.frequency.exponentialRampToValueAtTime(22050, now + dur);
          }
          // 混响余韵：send 渐入，half 处爬到目标值；
          // convolver 接在扫频后，被滤掉的低频不进混响，湿声拖尾 2.5s
          const send = activeSendRef.current?.gain;
          if (send) {
            send.cancelScheduledValues(now);
            send.setValueAtTime(0, now);
            send.linearRampToValueAtTime(REVERB_SEND_LEVEL, now + dur * 0.5);
          }
        }
      } else {
        // 无 AudioContext：降级为硬切
        active.pause();
      }
      // 跳过新歌开头静音
      if (pre.leadingSilence > 0.3) {
        try {
          standby.currentTime = pre.leadingSilence;
        } catch {
          // 忽略 seek 失败，从头播放
        }
      }
      // 记录本次转场上下文：play() 失败 / 新 active 报错时据此回滚普通加载路径
      transitionCtxRef.current = {
        el: standby,
        track: pre.track,
        quality: pre.quality,
        reqId: playReqIdRef.current,
      };
      // 转场 play 失败（URL 过期 / 编码不支持 / 音频焦点）：提示 + 回滚普通加载
      standby.play().catch((e) => rollbackTransitionRef.current(standby, e));

      // 立即交换角色：此后事件与 UI 状态跟踪新曲目
      const oldEl = active;
      activeElRef.current = standby;
      standbyElRef.current = oldEl;
      const oldGain = activeGainRef.current;
      activeGainRef.current = standbyGainRef.current;
      standbyGainRef.current = oldGain;
      const oldFilter = activeFilterRef.current;
      activeFilterRef.current = standbyFilterRef.current;
      standbyFilterRef.current = oldFilter;
      const oldSend = activeSendRef.current;
      activeSendRef.current = standbySendRef.current;
      standbySendRef.current = oldSend;
      // 新歌的尾部静音：它成为旧轨时据此提前转场
      currentTrailingSilenceRef.current = pre.trailingSilence;

      // UI/歌词立即切换到新歌
      // duration 直接取自 standby 元素
      setTrack(pre.track);
      setCurrentIndex(pre.index);
      currentIndexRef.current = pre.index;
      setCurrent(standby.currentTime || 0);
      setDuration(standby.duration || 0);
      setPlaying(true);

      // 淡变结束后清理旧元素、复位滤波器，并补执行挂起的预加载
      if (transitionCleanupRef.current !== null) {
        window.clearTimeout(transitionCleanupRef.current);
      }
      transitionCleanupRef.current = window.setTimeout(
        () => {
          const c = audioContextRef.current;
          if (c) {
            resetFilterParam(activeFilterRef.current, c);
            resetFilterParam(standbyFilterRef.current, c);
            // send 归零
            activeSendRef.current?.gain.setValueAtTime(0, c.currentTime);
            standbySendRef.current?.gain.setValueAtTime(0, c.currentTime);
          }
          oldEl.pause();
          oldEl.removeAttribute('src');
          oldEl.load();
          transitionRef.current = false;
          // 转场窗口结束：后续的报错走普通提示，不再回滚
          transitionCtxRef.current = null;
          transitionCleanupRef.current = null;
          if (pendingPreloadRef.current) {
            pendingPreloadRef.current = false;
            void preloadNext();
          }
        },
        dur * 1000 + 100
      );
    },
    [preloadNext, setCurrent, setCurrentIndex, setDuration, setPlaying, setTrack]
  );

  // timeupdate 驱动：临近结束触发转场
  const crossfadeCheck = useCallback(
    (remaining: number) => {
      if (transitionRef.current) return;
      // 单曲循环：不淡化，由 ended 原地重播
      if (repeatModeRef.current === 'one') return;
      const pre = preloadedRef.current;
      // 长曲目场景：预加载 URL 可能过期，临近结束时刷新一次
      if (pre && remaining <= 60 && Date.now() - pre.resolvedAt > PRELOAD_REFRESH_MS) {
        // 乐观更新时间戳，避免 timeupdate 连续触发重复刷新
        pre.resolvedAt = Date.now();
        void preloadNext();
      }
      // 尾部静音提前
      if (remaining > CROSSFADE_NATURAL + currentTrailingSilenceRef.current) return;
      if (!pre || pre.index !== plannedNextIdxRef.current) return;
      const standby = standbyElRef.current;
      if (!standby || standby.readyState < standby.HAVE_FUTURE_DATA) return;
      startCrossfade(CROSSFADE_NATURAL);
    },
    [preloadNext, startCrossfade]
  );
  crossfadeCheckRef.current = crossfadeCheck;

  const seek = useCallback(
    (sec: number) => {
      const audio = activeElRef.current;
      if (!audio) return;
      // 淡变中拖进度：立即中止淡变
      abortTransition();
      audio.currentTime = sec;
      setCurrent(sec);
    },
    [abortTransition, setCurrent]
  );

  // FFT 数据采集 + 低频能量提取
  useEffect(() => {
    // 首屏不加载 AMLL 整包：只有真正开始播放（AudioContext 就绪）后才拉起频谱链路
    if (!analyserReady) return;
    let rafId = 0;
    let cancelled = false;
    void (async () => {
      const [{ fftDataAtom, lowFreqVolumeAtom }, { SoundProcessor }] = await Promise.all([
        import('@applemusic-like-lyrics/react-full'),
        import('sound-processor'),
      ]);
      amllLoadedRef.current = true;
      if (cancelled) return;
      // 开关关闭：固定输出 0，不启动 RAF 循环
      if (!BEAT_ENABLED) {
        store.set(lowFreqVolumeAtom, 0);
        return;
      }
      const analyser = analyserRef.current;
      if (!analyser) return;
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      // 鼓点区频带数：前 9 个 band 对应 50~250Hz
      const DRUM_BANDS = 9;
      const sp = new SoundProcessor({
        sampleRate: analyser.context.sampleRate,
        fftSize: analyser.fftSize,
        // 倍频程对数分割为 64 个频带；起止频率使前 9 个 band 恰好覆盖
        // 50~250Hz 鼓点区
        outBandsQty: 64,
        startFrequency: 50,
        endFrequency: 50 * Math.pow(250 / 50, 64 / DRUM_BANDS),
        // 高斯滤波：sigma=1、radius=2 滤频谱毛刺
        filterParams: { sigma: 1, radius: 2 },
        // 时间计权：前 5 帧历史平均；A 计权默认开启
        tWeight: true,
      });
      const onFrame = () => {
        analyser.getByteFrequencyData(buffer);
        store.set(fftDataAtom, Array.from(buffer));
        const bands = sp.process(buffer);
        let sum = 0;
        for (let i = 0; i < DRUM_BANDS; i++) sum += bands[i] ?? 0;
        const volume = Math.min(1, (sum / DRUM_BANDS / 255) * 6);
        store.set(lowFreqVolumeAtom, volume);
        rafId = requestAnimationFrame(onFrame);
      };
      rafId = requestAnimationFrame(onFrame);
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      void import('@applemusic-like-lyrics/react-full').then((m) =>
        store.set(m.lowFreqVolumeAtom, 0)
      );
    };
  }, [store, analyserReady]);

  // 当前歌曲无法播放（解析失败 / 无链接 / 音频报错）时自动跳下一首
  const skipUnplayable = useCallback(
    (reason: string, failedSongId?: string) => {
      const list = playlistRef.current;
      const idx = currentIndexRef.current;
      const item = list[idx];
      const targetSongId = failedSongId ?? trackRef.current?.ncmSongId ?? '';
      // 不在播放列表内（搜索单曲 / 单曲解析 / 直接 URL 播放）或列表过短：保持原样只提示
      if (list.length <= 1 || idx < 0 || !item) {
        setError(reason);
        setPlaying(false);
        return;
      }
      if (item.songId !== targetSongId) {
        // 自动跳过 / 切歌途中旧曲目的迟到错误直接忽略，别误报成新曲目失败
        if (
          failureSkipGuardRef.current &&
          playReqIdRef.current !== failureSkipGuardRef.current.reqId
        ) {
          return;
        }
        // 新曲目已经就位（track 已更新）：同样是旧曲目的迟到错误
        if (trackRef.current?.ncmSongId === item.songId) return;
        setError(reason);
        setPlaying(false);
        return;
      }
      // 同一次失败可能同时触发 error 事件与 play() rejection / 回滚重试：只跳过一首
      const reqId = playReqIdRef.current;
      const guard = failureSkipGuardRef.current;
      if (guard && guard.index === idx && guard.reqId === reqId) return;
      failureSkipGuardRef.current = { index: idx, reqId };

      // 一整张歌单都放不了：停止跳过，避免无限循环
      if (consecutiveSkipRef.current >= list.length) {
        consecutiveSkipRef.current = 0;
        failureSkipGuardRef.current = null;
        setError(`连续 ${list.length} 首无法播放：${reason}`);
        setPlaying(false);
        return;
      }
      consecutiveSkipRef.current += 1;
      setError(null);
      setPlaying(false);
      toast.error(`《${item.name || '未知歌曲'}》无法播放，已自动跳过`);
      playNextRef.current(true);
    },
    [setError, setPlaying]
  );
  skipUnplayableRef.current = skipUnplayable;

  // 实际执行解析+播放
  const resolveAndPlay = useCallback(
    async (
      songId: string,
      opts: {
        hit?: SearchHit;
        meta?: {
          name?: string;
          artists?: string;
          cover?: string;
          skipTtml?: boolean;
          customTtml?: string;
          /** 来源平台 */
          platform?: MusicPlatform;
          /** QM 档位 */
          level?: string;
        };
        q?: NcmQuality;
        /** 解析失败时自动跳下一首（播放队列推进场景用） */
        autoSkip?: boolean;
      } = {}
    ) => {
      if (!getToken()) {
        openLogin(undefined, '登录后即可播放音乐');
        return false;
      }

      const platform = opts.meta?.platform ?? 'ncm';
      const isQQ = platform === 'qq';
      const qmLevel = opts.meta?.level || 'hq';
      const useQ = opts.q ?? quality;
      if (!isQQ && isUnplayableQuality(useQ)) {
        toast.error(DOLBY_HINT);
        return false;
      }
      setLoading(true);
      setError(null);
      // 常规切歌路径：中止进行中的淡变
      abortTransition();
      ensureAudioContext();
      audioContextRef.current?.resume().catch(() => {});
      // 连点切歌时给每次解析编号：迟到的旧响应必须整段丢弃，
      // 否则会 setTrack 覆盖新歌，并用自己的 finally 关掉新请求的 loading。
      const reqId = ++playReqIdRef.current;
      try {
        const info = isQQ
          ? await api.parseQmMusic(songId, qmLevel).then((m) => ({
              url: m.url,
              name: m.name,
              artists: m.artistName,
              cover: qmCoverProxy(m.cover, 800),
              level: m.actualLevel,
              lyric: m.lyric,
              tlyric: m.translation,
              lines: qmToLyricLines(m.lyrics),
            }))
          : await api.parseNcmMusic(songId, useQ);
        if (reqId !== playReqIdRef.current) return false;
        if (!info.url) {
          throw new Error('未能获取播放链接（可能无版权）');
        }
        const hit = opts.hit;
        // 记录实际拿到的音质：上游拿不到用户所选音质时会自动降级，
        // 播放器据此提示「已降级」（见 Player.tsx 的 QualityControl）
        setActualQuality(isQQ ? null : normalizeNcmLevel(info.level));
        setTrack({
          title: info.name || opts.meta?.name || hit?.musicNames[0] || '未知歌曲',
          artists: opts.meta?.artists || hit?.artists.join(' / ') || info.artists || '未知歌手',
          cover: info.cover || opts.meta?.cover,
          audioUrl: info.url,
          hit,
          ncmSongId: songId,
          platform,
          level: isQQ ? qmLevel : undefined,
          actualLevel: isQQ ? info.level : undefined,
          customLyricLines: isQQ && 'lines' in info ? (info.lines ?? undefined) : undefined,
          ncmLyric: info.lyric,
          ncmTLyric: info.tlyric,
          skipTtml: isQQ ? true : opts.meta?.skipTtml,
          customTtml: opts.meta?.customTtml,
        });
        // 切歌时清空旧歌词
        setLyricData(null);
        setLyricError(null);
        // 播放的曲目在当前播放列表中时同步 currentIndex
        const list = playlistRef.current;
        const curIdx = currentIndexRef.current;
        if (list.length > 0 && list[curIdx]?.songId !== songId) {
          const idx = list.findIndex((it) => it.songId === songId);
          if (idx >= 0) {
            setCurrentIndex(idx);
            currentIndexRef.current = idx;
          }
        }
        return true;
      } catch (e) {
        if (reqId === playReqIdRef.current) {
          const msg = e instanceof Error ? e.message : '解析失败';
          if (opts.autoSkip) skipUnplayableRef.current(msg, songId);
          else setError(msg);
        }
        return false;
      } finally {
        if (reqId === playReqIdRef.current) setLoading(false);
      }
    },
    [
      quality,
      ensureAudioContext,
      abortTransition,
      setActualQuality,
      setCurrentIndex,
      setError,
      setLoading,
      setLyricData,
      setLyricError,
      setTrack,
    ]
  );

  // 转场播放失败 → 回滚普通加载路径：重新解析（拿新鲜 URL）后在 active 元素上按常规方式播放。
  // 回滚本身调用 resolveAndPlay，占一个新的 playReqId：期间用户再切歌，这次回滚的迟到响应仍被丢弃。
  const rollbackTransition = useCallback(
    (el: HTMLAudioElement, cause: unknown) => {
      // 元素已不是 active（转场被中止 / 又换了角色）：这次失败已过期，不再提示
      if (el !== activeElRef.current) return;
      const err = cause as { name?: string } | null;
      // AbortError：src 被替换 / pause 打断了 play()，不是真正的播放失败
      if (err?.name === 'AbortError') return;
      const ctx = transitionCtxRef.current;
      const songId = ctx?.track.ncmSongId ?? '';
      // 同一次失败常同时触发 error 事件与 play() rejection：回滚请求落地前只处理一次
      const target = rollbackTargetRef.current;
      if (target && target.el === el && playReqIdRef.current <= target.reqId) return;
      // 自动播放被浏览器拦截是用户手势策略问题，换 URL 重试也没用
      const blocked = err?.name === 'NotAllowedError';
      const canRollback =
        !!ctx &&
        ctx.el === el &&
        !!songId &&
        !blocked &&
        // 转场之后没有更新的请求，否则回滚会盖掉用户刚点的歌
        ctx.reqId === playReqIdRef.current;
      if (!canRollback || !ctx) {
        const staleTransition = !!ctx && ctx.reqId !== playReqIdRef.current;
        if (blocked || staleTransition) {
          setError(describePlayError(cause));
          setPlaying(false);
        } else {
          skipUnplayableRef.current(
            describePlayError(cause),
            ctx?.track.ncmSongId ?? trackRef.current?.ncmSongId
          );
        }
        return;
      }
      // 回滚请求会占用的序号：期间再出现更新的请求，说明用户已自己切歌
      const marker = { el, reqId: playReqIdRef.current + 1 };
      rollbackTargetRef.current = marker;
      console.warn('[PlayerBoot] 转场播放失败，回滚普通加载路径:', cause);
      // 复位播放态；回滚成功后由常规路径的 play 事件重新置 true
      setPlaying(false);
      const isQQ = ctx.track.platform === 'qq';
      void resolveAndPlay(songId, {
        meta: {
          name: ctx.track.title,
          artists: ctx.track.artists,
          cover: ctx.track.cover,
          platform: ctx.track.platform,
          level: isQQ ? ctx.track.level : undefined,
        },
        q: isQQ ? undefined : ctx.quality,
        autoSkip: true,
      }).then(() => {
        // 回滚请求已落地（成功或失败）：解除去重，后续真实失败照常提示
        if (rollbackTargetRef.current === marker) rollbackTargetRef.current = null;
      });
    },
    [resolveAndPlay, setError, setPlaying]
  );
  rollbackTransitionRef.current = rollbackTransition;

  // 网易云解析页播放
  const playNcmSong = useCallback(
    async (
      songId: string,
      meta: {
        name?: string;
        artists?: string;
        cover?: string;
        skipTtml?: boolean;
        customTtml?: string;
        /** 来源平台 */
        platform?: MusicPlatform;
        /** QM 档位 */
        level?: string;
      }
    ) => {
      await resolveAndPlay(songId, { meta });
    },
    [resolveAndPlay]
  );

  // 直接播放指定 URL 的音频
  const playDirect = useCallback(
    (opts: {
      audioUrl: string;
      title: string;
      artists?: string;
      cover?: string;
      customTtml?: string;
    }) => {
      abortTransition();
      setCurrent(0);
      setDuration(0);
      setError(null);
      setLoading(false);
      // 非网易云曲目没有音质概念，清掉降级提示
      setActualQuality(null);
      setTrack({
        title: opts.title,
        artists: opts.artists || '未知歌手',
        cover: opts.cover,
        audioUrl: opts.audioUrl,
        customTtml: opts.customTtml,
        skipTtml: true,
      });
      setPlaying(true);
    },
    [
      abortTransition,
      setActualQuality,
      setCurrent,
      setDuration,
      setError,
      setLoading,
      setPlaying,
      setTrack,
    ]
  );

  // 切换到下一个音质
  const cycleQuality = useCallback(() => {
    setQuality((q) => {
      const idx = NCM_QUALITY_ORDER.indexOf(q);
      const next = NCM_QUALITY_ORDER[(idx + 1) % NCM_QUALITY_ORDER.length];
      return next ?? q;
    });
  }, [setQuality]);

  // 用指定音质重新加载当前曲目，保持当前播放进度
  const reloadWithQuality = useCallback(
    async (q: NcmQuality | QmQuality) => {
      if (!track) return;
      // 记录当前进度，track 更新后由「切换曲目」effect 消费恢复
      pendingSeekRef.current = activeElRef.current?.currentTime ?? null;

      // QQ 曲目按 qm 档位重新解析，ncm 走全局音质
      let ok: boolean;
      if (track.platform === 'qq') {
        ok = await resolveAndPlay(track.ncmSongId ?? '', {
          meta: {
            name: track.title,
            artists: track.artists,
            cover: track.cover,
            platform: 'qq',
            level: q,
            customTtml: track.customTtml,
          },
        });
      } else {
        const ncmQuality = q as NcmQuality;
        setQuality(ncmQuality);
        ok = await resolveAndPlay(
          track.ncmSongId ?? '',
          track.hit
            ? { hit: track.hit, q: ncmQuality }
            : {
                meta: {
                  name: track.title,
                  artists: track.artists,
                  cover: track.cover,
                  platform: track.platform,
                },
                q: ncmQuality,
              }
        );
      }
      // resolveAndPlay 内部吞掉错误后正常返回：失败时 track 不更新，
      // pendingSeek 不会被消费，残留会让下一首从中途开播 —— 清掉
      if (!ok) pendingSeekRef.current = null;
    },
    [track, resolveAndPlay, setQuality]
  );

  // 对外入口
  const playHit = useCallback(
    async (hit: SearchHit) => {
      const choices: SelectChoice[] = [];
      for (const platform of ['ncm', 'qq'] as const) {
        for (const id of hit.platformIds[platform] ?? []) {
          if (id) choices.push({ platform, id });
        }
      }
      if (choices.length === 0) {
        setError('该歌曲没有关联的网易云或 QQ 音乐 ID，无法播放');
        return;
      }
      const playChoice = (choice: SelectChoice) =>
        resolveAndPlay(choice.id, { hit, meta: { platform: choice.platform } });
      const only = choices[0];
      if (choices.length === 1 && only) {
        await playChoice(only);
        return;
      }
      // 多个 ID 或跨平台：弹窗让用户选择
      await new Promise<void>((resolve) => {
        selectResolverRef.current = (choice) => {
          setSelectRequest(null);
          // 异步解析，不阻塞 promise
          if (choice) {
            void playChoice(choice);
          }
          resolve();
        };
        setSelectRequest({ choices, hit });
      });
    },
    [resolveAndPlay, setError, setSelectRequest]
  );

  const resolveSelect = useCallback((choice: SelectChoice | null) => {
    const resolver = selectResolverRef.current;
    selectResolverRef.current = null;
    resolver?.(choice);
  }, []);

  // 播放下一首
  const playNext = useCallback(
    (auto?: boolean) => {
      const isAuto = auto === true;
      const list = playlistRef.current;
      const idx = currentIndexRef.current;
      if (list.length === 0) return;
      const pre = preloadedRef.current;
      if (
        pre &&
        pre.index === plannedNextIdxRef.current &&
        standbyElRef.current &&
        !transitionRef.current
      ) {
        startCrossfade(isAuto ? CROSSFADE_NATURAL : CROSSFADE_MANUAL);
        return;
      }
      if (list.length === 1) {
        // 只有一首：all 则重播，off 则停止
        if (repeatModeRef.current === 'all' && activeElRef.current) {
          activeElRef.current.currentTime = 0;
          void activeElRef.current.play().catch(() => setPlaying(false));
        }
        return;
      }
      let nextIdx: number;
      if (plannedNextIdxRef.current >= 0) {
        // 与预加载一致的预定下一首（shuffle 时为当前歌开始播放时随机选定的结果）
        nextIdx = plannedNextIdxRef.current;
      } else if (shuffleRef.current) {
        do {
          nextIdx = Math.floor(Math.random() * list.length);
        } while (nextIdx === idx);
      } else {
        nextIdx = idx + 1;
        if (nextIdx >= list.length) {
          if (repeatModeRef.current === 'all') nextIdx = 0;
          else {
            setPlaying(false);
            return;
          }
        }
      }
      setCurrentIndex(nextIdx);
      currentIndexRef.current = nextIdx;
      const item = list[nextIdx];
      if (!item) return;
      void resolveAndPlay(item.songId, {
        meta: {
          name: item.name,
          artists: item.artists,
          cover: item.cover,
          platform: item.platform,
          level: item.level,
        },
        autoSkip: true,
      });
    },
    [resolveAndPlay, startCrossfade, setCurrentIndex, setPlaying]
  );
  // 同步到 ref，供 onEnd 闭包调用（auto=true 表示自然续播）
  playNextRef.current = (auto = false) => playNext(auto);

  // 即时加载指定索引曲目并混音切换（用于上一曲：standby 预加载的是下一首，不含上一曲）。
  // 加载期间旧歌继续播放不中断；解析失败/缓冲超时/期间用户切歌则回退普通路径
  const crossfadeToIndex = useCallback(
    async (index: number) => {
      const list = playlistRef.current;
      const item = list[index];
      const standby = standbyElRef.current;
      // 竞态基准：加载期间用户切歌（track/active 变化）或自动转场则放弃
      const startTrack = trackRef.current;
      const startEl = activeElRef.current;
      if (!item) return;
      if (!standby || transitionRef.current) {
        void resolveAndPlay(item.songId, {
          meta: {
            name: item.name,
            artists: item.artists,
            cover: item.cover,
            platform: item.platform,
            level: item.level,
          },
          autoSkip: true,
        });
        return;
      }
      // 杜比全景声播不了，直接走普通路径（会在 resolveAndPlay 里被拦住并提示）
      if (isUnplayableQuality(qualityRef.current) || item.platform === 'qq') {
        void resolveAndPlay(item.songId, {
          meta: {
            name: item.name,
            artists: item.artists,
            cover: item.cover,
            platform: item.platform,
            level: item.level,
          },
          autoSkip: true,
        });
        return;
      }
      // 占用 standby，阻止预加载 effect 抢占；立即反馈 UI（解析+缓冲需 1-2s）
      // 作废旧预加载：其 in-flight 结果不得覆盖本次 standby.src
      ++preloadReqIdRef.current;
      manualLoadRef.current = true;
      try {
        const info = await api.parseNcmMusic(item.songId, qualityRef.current);
        if (trackRef.current !== startTrack || activeElRef.current !== startEl) return;
        if (!info.url) throw new Error('no url');
        if (transitionRef.current) throw new Error('transition started');
        const nextTrack: PlayerTrack = {
          title: info.name || item.name || '未知歌曲',
          artists: info.artists || item.artists || '未知歌手',
          cover: info.cover || item.cover,
          audioUrl: info.url,
          ncmSongId: item.songId,
          ncmLyric: info.lyric,
          ncmTLyric: info.tlyric,
        };
        standby.src = info.url;
        const ok = await waitForReady(standby, 2500);
        if (trackRef.current !== startTrack || activeElRef.current !== startEl) return;
        if (!ok || transitionRef.current) throw new Error('standby not ready');
        preloadedRef.current = {
          index,
          songId: item.songId,
          quality: qualityRef.current,
          track: nextTrack,
          resolvedAt: Date.now(),
          // 即时路径跳过静音检测
          leadingSilence: 0,
          trailingSilence: 0,
        };
        startCrossfade(CROSSFADE_MANUAL);
      } catch {
        // 回退普通切歌路径
        void resolveAndPlay(item.songId, {
          meta: {
            name: item.name,
            artists: item.artists,
            cover: item.cover,
            platform: item.platform,
            level: item.level,
          },
          autoSkip: true,
        });
      } finally {
        manualLoadRef.current = false;
      }
    },
    [resolveAndPlay, startCrossfade]
  );
  // crossfadeToIndex 体内未直接调用 jotai setter（经 startCrossfade 间接），deps 已完整

  // 播放上一首：即时混音切换
  const playPrev = useCallback(() => {
    const list = playlistRef.current;
    const idx = currentIndexRef.current;
    if (list.length === 0) return;
    if (list.length === 1) {
      if (activeElRef.current) activeElRef.current.currentTime = 0;
      return;
    }
    let prevIdx: number;
    if (shuffleRef.current) {
      do {
        prevIdx = Math.floor(Math.random() * list.length);
      } while (prevIdx === idx);
    } else {
      prevIdx = idx - 1;
      if (prevIdx < 0) prevIdx = repeatModeRef.current === 'all' ? list.length - 1 : 0;
    }
    setCurrentIndex(prevIdx);
    currentIndexRef.current = prevIdx;
    const item = list[prevIdx];
    if (!item) return;
    void crossfadeToIndex(prevIdx);
  }, [crossfadeToIndex, setCurrentIndex]);

  // 播放整个列表：设置列表并从第一首开始
  const playAll = useCallback(
    (items: PlaylistItem[]) => {
      if (items.length === 0) return;
      // 补稳定 uid：列表渲染用 uid 作 key，删中间条目时不会让后面所有项重挂
      const normalized = items.map((item) => ({
        ...item,
        uid: item.uid ?? crypto.randomUUID(),
      }));
      setPlaylist(normalized);
      setCurrentIndex(0);
      // 立即同步 ref，避免 onEnd 在 state 更新前读到旧值
      playlistRef.current = normalized;
      currentIndexRef.current = 0;
      consecutiveSkipRef.current = 0;
      failureSkipGuardRef.current = null;
      const first = normalized[0];
      if (!first) return;
      void resolveAndPlay(first.songId, {
        meta: {
          name: first.name,
          artists: first.artists,
          cover: first.cover,
          platform: first.platform,
          level: first.level,
        },
        autoSkip: true,
      });
    },
    [resolveAndPlay, setCurrentIndex, setPlaylist]
  );

  // 播放列表中指定索引
  const playAtIndex = useCallback(
    (index: number) => {
      const list = playlistRef.current;
      if (index < 0 || index >= list.length) return;
      setCurrentIndex(index);
      currentIndexRef.current = index;
      consecutiveSkipRef.current = 0;
      failureSkipGuardRef.current = null;
      const item = list[index];
      if (!item) return;
      void resolveAndPlay(item.songId, {
        meta: {
          name: item.name,
          artists: item.artists,
          cover: item.cover,
          platform: item.platform,
          level: item.level,
        },
        autoSkip: true,
      });
    },
    [resolveAndPlay, setCurrentIndex]
  );

  // 从列表移除
  const removeFromPlaylist = useCallback(
    (index: number) => {
      const list = playlistRef.current;
      if (index < 0 || index >= list.length) return;
      const newList = list.filter((_, i) => i !== index);
      setPlaylist(newList);
      playlistRef.current = newList;
      const curIdx = currentIndexRef.current;
      if (index < curIdx) {
        setCurrentIndex(curIdx - 1);
        currentIndexRef.current = curIdx - 1;
      } else if (index === curIdx) {
        setCurrentIndex(-1);
        currentIndexRef.current = -1;
      }
    },
    [setPlaylist, setCurrentIndex]
  );

  const clearPlaylist = useCallback(() => {
    setPlaylist([]);
    setCurrentIndex(-1);
    playlistRef.current = [];
    currentIndexRef.current = -1;
  }, [setPlaylist, setCurrentIndex]);

  // 预加载预定下一首：曲目/列表/模式/音质变化时重算并失效旧预加载
  useEffect(() => {
    const list = playlistRef.current;
    const idx = currentIndexRef.current;
    // 计算预定下一首（与 playNext 索引逻辑一致；单曲循环/列表过短不预加载）
    let nextIdx = -1;
    if (list.length > 1 && idx >= 0 && repeatModeRef.current !== 'one') {
      if (shuffleRef.current) {
        do {
          nextIdx = Math.floor(Math.random() * list.length);
        } while (nextIdx === idx);
      } else {
        nextIdx = idx + 1;
        if (nextIdx >= list.length) nextIdx = repeatModeRef.current === 'all' ? 0 : -1;
      }
    }
    plannedNextIdxRef.current = nextIdx;
    preloadedRef.current = null;
    // 使任何在途预加载结果失效
    ++preloadReqIdRef.current;
    if (nextIdx >= 0) void preloadNext();
  }, [track, playlist, currentIndex, shuffle, repeatMode, quality, preloadNext]);

  const togglePlaylistPanel = useCallback(
    () => setShowPlaylistPanel((v) => !v),
    [setShowPlaylistPanel]
  );
  const closePlaylistPanel = useCallback(() => setShowPlaylistPanel(false), [setShowPlaylistPanel]);

  // 音量或静音变化时同步到两个 audio 元素
  useEffect(() => {
    const vol = muted ? 0 : volume;
    for (const el of [audioARef.current, audioBRef.current]) {
      if (el) el.volume = vol;
    }
  }, [volume, muted]);

  const toggleShuffle = useCallback(() => setShuffle((v) => !v), [setShuffle]);

  const cycleRepeatMode = useCallback(() => {
    setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'));
  }, [setRepeatMode]);

  const setVolume = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(1, v));
      setVolumeState(clamped);
      // 调高音量时自动取消静音
      if (clamped > 0 && muted) setMuted(false);
    },
    [muted, setMuted, setVolumeState]
  );

  const toggleMute = useCallback(() => setMuted((v) => !v), [setMuted]);

  // TTML 解析器按需加载：只有多语言翻译歌词才需要完整的 x-translation 信息
  const ensureTtmlLib = useCallback(async () => {
    if (!ttmlLibRef.current) {
      ttmlLibRef.current = await import('@/lib/ttmlTranslation');
    }
    return ttmlLibRef.current;
  }, []);

  // 把 TTML 解析结果落到播放器；多语言且未关闭询问时弹出翻译语言选择窗
  const applyTtmlLyrics = useCallback(
    (
      lyricTrack: PlayerTrack,
      payload: ParsedTtmlLyrics,
      lib: typeof import('@/lib/ttmlTranslation')
    ) => {
      const target = resolveTranslationLanguage(
        translationPrefRef.current,
        payload.languages.map((item) => item.code)
      );
      setLyricData(lib.buildTtmlLyricLines(payload.result, target));
      const shouldAsk =
        payload.languages.length > 1 &&
        !translationAskDisabledRef.current &&
        preferencesReady &&
        translationAskedTrackRef.current !== lyricTrack;
      if (shouldAsk) {
        // 同一首曲目只问一次；换歌后继续询问
        translationAskedTrackRef.current = lyricTrack;
        setTranslationRequest({
          languages: payload.languages,
          // 预选当前设置：跟随系统保留「自动」，具体语言取实际生效项
          defaultCode:
            translationPrefRef.current === TRANSLATION_LANGUAGE_AUTO
              ? TRANSLATION_LANGUAGE_AUTO
              : (target ?? payload.languages[0]?.code ?? ''),
        });
      }
    },
    [preferencesReady, setLyricData, setTranslationRequest]
  );

  // 翻译语言变化（弹窗选择 / 个性化页修改 / 账号偏好同步）：用缓存重新生成歌词行
  useEffect(() => {
    // 已选择「不再询问」时，关掉可能残留的选择窗
    if (translationAskDisabled) setTranslationRequest(null);
    const cached = ttmlLyricsRef.current;
    if (!cached || cached.track !== trackRef.current) return;
    let cancelled = false;
    void ensureTtmlLib().then((lib) => {
      if (cancelled) return;
      const target = resolveTranslationLanguage(
        translationLanguagePref,
        cached.payload.languages.map((item) => item.code)
      );
      setLyricData(lib.buildTtmlLyricLines(cached.payload.result, target));
    });
    return () => {
      cancelled = true;
    };
  }, [
    translationLanguagePref,
    translationAskDisabled,
    ensureTtmlLib,
    setLyricData,
    setTranslationRequest,
  ]);

  // 自动获取歌词
  useEffect(() => {
    if (!track) return;
    let cancelled = false;
    // 真正切歌：清掉上一首的 TTML 缓存与弹窗状态
    if (lyricTrackRef.current !== track) {
      lyricTrackRef.current = track;
      translationAskedTrackRef.current = null;
      setTranslationRequest(null);
    }
    setLyricLoading(true);
    setLyricError(null);

    (async () => {
      try {
        const { parseLrc } = await import('@applemusic-like-lyrics/lyric');
        if (cancelled) return;
        // 解析并应用 TTML；解析器按需加载，纯 LRC 曲目不会拉这份 chunk
        const applyTtml = async (ttml: string) => {
          const lib = await ensureTtmlLib();
          if (cancelled) return;
          const payload = lib.parseTtmlLyrics(ttml);
          ttmlLyricsRef.current = { track, payload };
          applyTtmlLyrics(track, payload, lib);
        };
        // 同一首曲目重跑（如账号偏好加载完成）：复用已解析的 TTML，不再请求
        const cached = ttmlLyricsRef.current;
        if (cached && cached.track === track) {
          const lib = await ensureTtmlLib();
          if (cancelled) return;
          applyTtmlLyrics(track, cached.payload, lib);
          return;
        }
        if (track.customTtml) {
          await applyTtml(track.customTtml);
          return;
        }
        // QQ 曲目优先用库内已校对过的 qq-lyrics TTML
        if (track.platform === 'qq' && track.ncmSongId) {
          const ttml = await api.getQqLyricTtml(track.ncmSongId);
          if (cancelled) return;
          if (ttml !== null) {
            await applyTtml(ttml);
            return;
          }
        }
        // 库内没有时用 QRC 逐字，避免回退成 LRC 丢掉逐字时间轴
        if (track.customLyricLines && track.customLyricLines.length > 0) {
          ttmlLyricsRef.current = null;
          setLyricData(track.customLyricLines);
          return;
        }
        const rawLyricFile = track.hit?.rawLyricFile;
        if (rawLyricFile && !track.skipTtml) {
          const ttml = await api.getRawLyricTtml(rawLyricFile);
          if (cancelled) return;
          await applyTtml(ttml);
          return;
        }
        if (track.ncmSongId && !track.skipTtml) {
          const ttml = await api.getNcmLyricTtml(track.ncmSongId);
          if (cancelled) return;
          if (ttml !== null) {
            await applyTtml(ttml);
            return;
          }
        }
        if (track.ncmLyric) {
          ttmlLyricsRef.current = null;
          const lines = parseLrc(track.ncmLyric);
          if (track.ncmTLyric) {
            const transLines = parseLrc(track.ncmTLyric);
            const transMap = new Map<number, string>();
            for (const t of transLines) {
              transMap.set(Math.round(t.startTime), t.words[0]?.word ?? '');
            }
            for (const m of lines) {
              m.translatedLyric = transMap.get(Math.round(m.startTime)) ?? '';
            }
          }
          if (cancelled) return;
          setLyricData(lines);
          return;
        }
        // 无任何歌词来源
        ttmlLyricsRef.current = null;
        setLyricData(null);
      } catch (e) {
        if (cancelled) return;
        setLyricError(e instanceof Error ? e.message : '获取歌词失败');
      } finally {
        if (!cancelled) setLyricLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    track,
    preferencesReady,
    applyTtmlLyrics,
    ensureTtmlLib,
    setLyricData,
    setLyricError,
    setLyricLoading,
    setTranslationRequest,
  ]);

  // 翻译语言选择：保存语言（本地 + 账号）；勾选「不再询问」时同时关闭后续弹窗
  const resolveTranslation = useCallback(
    (choice: { language: string; dontAskAgain: boolean } | null) => {
      setTranslationRequest(null);
      if (!choice) return;
      const { language, dontAskAgain } = choice;
      setTranslationLanguagePref(language);
      writeStoredTranslationLanguage(language);
      if (dontAskAgain) {
        setTranslationAskDisabled(true);
        writeStoredTranslationAskDisabled(true);
      }
      // 账号偏好尚未加载时，交给 PreferencesBoot 在拿到数据后回写本地选择
      if (user && preferences) {
        updatePreferences({
          amll: {
            ...preferences.amll,
            translationLanguage: language,
            translationAskDisabled: dontAskAgain || preferences.amll.translationAskDisabled,
          },
        });
      }
    },
    [
      preferences,
      setTranslationAskDisabled,
      setTranslationLanguagePref,
      setTranslationRequest,
      updatePreferences,
      user,
    ]
  );

  // 打开歌词页面
  const openLyricsPage = useCallback(() => {
    if (!track) return;
    void import('@applemusic-like-lyrics/react-full').then((m) => {
      amllLoadedRef.current = true;
      store.set(m.isLyricPageOpenedAtom, true);
    });
  }, [track, store]);

  const close = useCallback(() => {
    abortTransition();
    for (const el of [audioARef.current, audioBRef.current]) {
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
    }
    setTrack(null);
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
    setError(null);
    setShuffle(false);
    setRepeatMode('off');
    setVolumeState(1);
    setMuted(false);
    // 歌词页从未打开过时不要为了复位状态而下载 AMLL 整包
    if (amllLoadedRef.current) {
      void import('@applemusic-like-lyrics/react-full').then((m) =>
        store.set(m.isLyricPageOpenedAtom, false)
      );
    }
    setLyricData(null);
    setLyricLoading(false);
    setLyricError(null);
    // 关掉可能残留的翻译语言弹窗并释放 TTML 缓存
    setTranslationRequest(null);
    ttmlLyricsRef.current = null;
    lyricTrackRef.current = null;
    setPlaylist([]);
    setCurrentIndex(-1);
    setShowPlaylistPanel(false);
    playlistRef.current = [];
    currentIndexRef.current = -1;
    currentTrailingSilenceRef.current = 0;
  }, [
    store,
    abortTransition,
    setCurrent,
    setCurrentIndex,
    setDuration,
    setError,
    setLyricData,
    setLyricError,
    setLyricLoading,
    setMuted,
    setPlaying,
    setPlaylist,
    setRepeatMode,
    setShowPlaylistPanel,
    setShuffle,
    setTrack,
    setTranslationRequest,
    setVolumeState,
  ]);

  // 暴露动作到模块级对象：usePlayer() 展开读取，消费方无需 Context。
  // 渲染期间同步赋值（先于同级消费组件的渲染），始终写入最新闭包
  Object.assign(playerActions, {
    toggle,
    pause,
    seek,
    playHit,
    playNcmSong,
    playDirect,
    close,
    resolveSelect,
    resolveTranslation,
    toggleShuffle,
    cycleRepeatMode,
    setVolume,
    toggleMute,
    openLyricsPage,
    setQuality,
    cycleQuality,
    reloadWithQuality,
    togglePlaylistPanel,
    closePlaylistPanel,
    playAll,
    playNext,
    playPrev,
    playAtIndex,
    removeFromPlaylist,
    clearPlaylist,
  });

  return null;
}
