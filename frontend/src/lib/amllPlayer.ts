import { DomLyricPlayer } from '@applemusic-like-lyrics/core';

/** core 里弹簧参数的可选子集（对应 Spring.updateParams 的入参） */
export interface SpringPatch {
  mass?: number;
  damping?: number;
  stiffness?: number;
  soft?: boolean;
}

type SpringSync = (isInterludeActive: boolean, isSeeking: boolean, isEndOfSong: boolean) => void;
type GetElement = () => HTMLElement;

/** 用户自定义的弹簧参数；为 null 时沿用 AMLL 按歌词间隔自动调整的策略 */
let posYParams: SpringPatch | null = null;
let scaleParams: SpringPatch | null = null;

/** 已经创建过的播放器实例。构造阶段拿不到引用，只能在方法调用时顺便登记 */
const players = new Set<DomLyricPlayer>();

let installed = false;

function applySprings(player: DomLyricPlayer) {
  try {
    if (scaleParams) player.setLineScaleSpringParams(scaleParams);
    if (posYParams) player.setLinePosYSpringParams(posYParams);
  } catch {
    // 实例已销毁等异常情况下直接移除，避免反复失败
    players.delete(player);
  }
}

function register(player: DomLyricPlayer) {
  if (players.has(player)) return;
  players.add(player);
  applySprings(player);
}

/**
 * 拦截 AMLL 播放器的弹簧逻辑。
 *
 * 弹簧参数没有对应的 atom，只能拿到 LyricPlayer 实例后调用
 * `setLinePosYSpringParams` / `setLineScaleSpringParams`；而 `updateSpringParams`
 * 是 private 方法（运行时仍是普通方法），在这里覆盖一次即可：
 * 登记实例、并在用户自定义了纵向弹簧时跳过 AMLL 的自动改写。
 */
export function installLyricSpringHook(): void {
  if (installed) return;
  installed = true;

  const proto = Object.getPrototypeOf(DomLyricPlayer.prototype) as Record<string, unknown> | null;
  if (!proto) return;

  const originalUpdate = proto['updateSpringParams'] as SpringSync | undefined;
  const originalGetElement = proto['getElement'] as GetElement | undefined;
  const originalDispose = proto['dispose'] as (() => void) | undefined;
  if (typeof originalUpdate !== 'function') return;

  // 组件挂载时会取一次元素，借这个时机登记实例，让设置不用等下一次时间轴同步
  if (typeof originalGetElement === 'function') {
    proto['getElement'] = function (this: DomLyricPlayer) {
      register(this);
      return originalGetElement.call(this);
    };
  }

  proto['updateSpringParams'] = function (this: DomLyricPlayer, ...args: Parameters<SpringSync>) {
    register(this);
    if (posYParams) {
      this.setLinePosYSpringParams(posYParams);
      return;
    }
    originalUpdate.apply(this, args);
  };

  if (typeof originalDispose === 'function') {
    proto['dispose'] = function (this: DomLyricPlayer) {
      players.delete(this);
      originalDispose.apply(this);
    };
  }
}

/** 下发弹簧参数；传 null 表示交回 AMLL 自动调整 */
export function setLyricSpringParams(posY: SpringPatch | null, scale: SpringPatch | null): void {
  posYParams = posY;
  scaleParams = scale;
  for (const player of players) applySprings(player);
}
