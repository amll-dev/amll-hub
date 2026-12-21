/**
 * 触控交互公共工具。
 *
 * 统一用 Pointer Events 处理鼠标/触摸/触控笔；这里的判断只用于区分「触控类指针」，
 * 桌面鼠标保持原有交互（即时拖动、右键菜单），触控改为长按后再拖动/弹菜单。
 */

/** 长按触发阈值（毫秒）：按住不动超过该时间后进入「可拖动 / 松手弹菜单」状态 */
export const LONG_PRESS_MS = 420;

/** 长按判定允许的抖动半径（像素），超过视为滚动/拖动而不是长按 */
export const LONG_PRESS_MOVE_TOLERANCE = 8;

export const isTouchPointer = (event: { pointerType?: string }): boolean =>
  event.pointerType === 'touch' || event.pointerType === 'pen';

/** 主指针是否为粗指针（手机 / 平板等触屏设备） */
export const isCoarsePointer = (): boolean => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(pointer: coarse)').matches;
};

/** 是否为触屏设备：粗指针或存在多点触控（覆盖 iPad 桌面模式 UA 的情况） */
export const isTouchDevice = (): boolean => {
  if (isCoarsePointer()) return true;
  if (typeof navigator === 'undefined') return false;
  return navigator.maxTouchPoints > 0 && !window.matchMedia?.('(hover: hover)').matches;
};

/** 轻微震动反馈（不支持的浏览器直接忽略） */
export const hapticFeedback = (durationMs = 12): void => {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(durationMs);
  } catch {
    // 部分浏览器在无用户手势/省电模式下会抛错，忽略即可
  }
};

/**
 * 在指定元素上派发一次合成的 contextmenu 事件，用于触控长按后打开 Radix ContextMenu。
 * Radix 的 Trigger 监听 onContextMenu 并按事件坐标定位菜单。
 */
export const openContextMenuAt = (element: Element, clientX: number, clientY: number): void => {
  element.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 2,
      buttons: 2,
    })
  );
};

/**
 * Radix ContextMenu 的 Trigger 在触控 pointerdown 后会挂一个 700ms 的长按定时器。
 * 我们自己的长按逻辑激活（准备拖动）时派发一次合成的 pointermove，
 * 让 Trigger 的 onPointerMove 清掉它自己的定时器，避免拖到一半弹出菜单。
 */
export const cancelRadixLongPress = (
  target: Element,
  pointerId: number,
  clientX: number,
  clientY: number
): void => {
  target.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      cancelable: true,
      pointerId,
      pointerType: 'touch',
      clientX,
      clientY,
    })
  );
};
