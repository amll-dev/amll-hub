// 打轴设置

import { atom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';
import { isTouchDevice } from '$/utils/touch.ts';

export interface Callback<Args extends unknown[], Result = void> {
  onEmit?: (...args: Args) => Result;
}

const c = <Args extends unknown[], Result = void>(
  _onEmit: (...args: Args) => Result
): Callback<Args, Result> => ({});

// 触屏设备默认开启触控打轴面板，仍可通过开关手动关闭
export const showTouchSyncPanelAtom = atomWithStorage('touchSyncPanel', isTouchDevice());
export const visualizeTimestampUpdateAtom = atomWithStorage('visualizeTimestampUpdate', false);
export const syncTimeOffsetAtom = atomWithStorage('syncTimeOffset', 0);
export const syncNextDualModeAtom = atomWithStorage('syncNextDualMode', false);

export const currentEmptyBeatAtom = atom(0);
export const smartFirstWordActiveIdAtom = atom<string | null>(null);

export const callbackSyncStartAtom = atom(c(() => {}));
export const callbackSyncNextAtom = atom(c(() => {}));
export const callbackSyncEndAtom = atom(c(() => {}));
