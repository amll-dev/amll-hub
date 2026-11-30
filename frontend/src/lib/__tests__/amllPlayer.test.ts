import { afterEach, describe, expect, it, vi } from 'vitest';
import { DomLyricPlayer } from '@applemusic-like-lyrics/core';
import { installLyricSpringHook, setLyricSpringParams } from '@/lib/amllPlayer';

class StubObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

/** 弹簧参数没有公开的读取接口，测试里直接看实例上的私有字段 */
interface PlayerInternals {
  posYSpringParams: { mass: number; damping: number; stiffness: number; soft?: boolean };
  scaleSpringParams: { mass: number; damping: number; stiffness: number; soft?: boolean };
  updateSpringParams: (
    isInterludeActive: boolean,
    isSeeking: boolean,
    isEndOfSong: boolean
  ) => void;
}

function createPlayer(): DomLyricPlayer {
  vi.stubGlobal('ResizeObserver', StubObserver);
  vi.stubGlobal('IntersectionObserver', StubObserver);
  installLyricSpringHook();
  const player = new DomLyricPlayer();
  // 组件挂载时会取元素，钩子借这个时机登记实例
  player.getElement();
  return player;
}

describe('amllPlayer 弹簧钩子', () => {
  afterEach(() => {
    setLyricSpringParams(null, null);
    vi.unstubAllGlobals();
  });

  it('重复安装只包裹一次基类方法', () => {
    const proto = Object.getPrototypeOf(DomLyricPlayer.prototype) as Record<string, unknown>;
    const before = proto['updateSpringParams'];
    expect(typeof before).toBe('function');

    installLyricSpringHook();
    const after = proto['updateSpringParams'];
    expect(after).not.toBe(before);

    installLyricSpringHook();
    expect(proto['updateSpringParams']).toBe(after);
  });

  it('自定义参数下发到实例，且纵向弹簧不再被自动策略改写', () => {
    const player = createPlayer();
    const internals = player as unknown as PlayerInternals;

    const posY = { mass: 1, damping: 16, stiffness: 110, soft: true };
    const scale = { mass: 2, damping: 26, stiffness: 120, soft: false };
    setLyricSpringParams(posY, scale);

    expect(internals.posYSpringParams).toEqual(posY);
    expect(internals.scaleSpringParams).toEqual(scale);

    // 模拟一次时间轴同步：没有自定义参数时 AMLL 会按歌词间隔改写 stiffness
    internals.updateSpringParams(false, false, false);
    expect(internals.posYSpringParams).toEqual(posY);
  });

  it('传 null 时交回 AMLL 自动策略', () => {
    const player = createPlayer();
    const internals = player as unknown as PlayerInternals;

    setLyricSpringParams(null, null);
    internals.updateSpringParams(false, false, false);
    expect(internals.posYSpringParams.stiffness).not.toBe(110);
  });
});
