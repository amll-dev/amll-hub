import { useAtom, useAtomValue } from 'jotai';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { currentDurationAtom, loadedAudioAtom } from '$/modules/audio/states';
import { spectrogramScrollLeftAtom, spectrogramZoomAtom } from '$/modules/spectrogram/states';

const clampZoom = (z: number) => Math.max(50, Math.min(z, 10000));

type TouchPanGesture = {
  mode: 'pan';
  pointerId: number;
  startX: number;
  startY: number;
  startScrollLeft: number;
  moved: boolean;
};

type TouchPinchGesture = {
  mode: 'pinch';
  startDistance: number;
  startZoom: number;
  /** 双指中点按下时对应的时间（秒），捏合缩放期间保持该时间点跟手 */
  anchorTimeSec: number;
};

type TouchGesture = TouchPanGesture | TouchPinchGesture;

export interface SpectrogramInteractionOptions {
  /** 单指轻点（未移动、非双指）时触发，用于设置时间字段 / BPM 打拍 */
  onTap?: (clientX: number, clientY: number) => void;
}

export function useSpectrogramInteraction(
  scrollContainerRef: React.RefObject<HTMLDivElement | null>,
  containerWidth: number,
  isReady: boolean,
  options?: SpectrogramInteractionOptions
) {
  const currentDurationMs = useAtomValue(currentDurationAtom);
  const loadedAudio = useAtomValue(loadedAudioAtom);

  const [zoom, setZoom] = useAtom(spectrogramZoomAtom);
  const [scrollLeft, setScrollLeft] = useAtom(spectrogramScrollLeftAtom);

  const targetScrollLeftRef = useRef(scrollLeft);
  const targetZoomRef = useRef(zoom);
  const animationFrameRef = useRef<number | null>(null);
  const currentScrollLeftRef = useRef(scrollLeft);
  const currentZoomRef = useRef(zoom);

  const onTapRef = useRef(options?.onTap);
  useLayoutEffect(() => {
    onTapRef.current = options?.onTap;
  }, [options?.onTap]);

  const cancelAnimation = useCallback(() => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => cancelAnimation();
  }, [cancelAnimation]);

  const animationLoop = useCallback(() => {
    const targetScroll = targetScrollLeftRef.current;
    const targetZoom = targetZoomRef.current;
    const currentScroll = currentScrollLeftRef.current;
    const currentZoom = currentZoomRef.current;

    const lerpFactor = 0.35;
    const nextScroll = (1 - lerpFactor) * currentScroll + lerpFactor * targetScroll;
    const nextZoom = (1 - lerpFactor) * currentZoom + lerpFactor * targetZoom;

    const scrollDiff = Math.abs(nextScroll - targetScroll);
    const zoomDiff = Math.abs(nextZoom - targetZoom);

    if (scrollDiff < 1 && zoomDiff < 2) {
      setScrollLeft(targetScroll);
      setZoom(targetZoom);
      animationFrameRef.current = null;
    } else {
      setScrollLeft(nextScroll);
      setZoom(nextZoom);
      animationFrameRef.current = requestAnimationFrame(animationLoop);
    }
  }, [setScrollLeft, setZoom]);

  const startAnimation = useCallback(() => {
    if (animationFrameRef.current === null) {
      animationFrameRef.current = requestAnimationFrame(animationLoop);
    }
  }, [animationLoop]);

  const clampScrollLeft = useCallback(
    (value: number, targetZoom: number) => {
      const durationSec = currentDurationMs / 1000;
      const maxScrollLeft = Math.max(0, durationSec * targetZoom - containerWidth);
      return Math.max(0, Math.min(value, maxScrollLeft));
    },
    [currentDurationMs, containerWidth]
  );

  const handleWheelScroll = useCallback(
    (event: WheelEvent) => {
      if (!scrollContainerRef.current || !currentDurationMs) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();

      const container = scrollContainerRef.current;
      const rect = container.getBoundingClientRect();
      const mouseX = event.clientX - rect.left;
      const durationSec = currentDurationMs / 1000;

      if (event.ctrlKey) {
        const currentZoom = targetZoomRef.current;
        const currentScroll = targetScrollLeftRef.current;

        const timeAtCursor = (currentScroll + mouseX) / currentZoom;
        const zoomFactor = event.deltaY < 0 ? 1.15 : 0.85;
        const newZoom = clampZoom(currentZoom * zoomFactor);
        if (newZoom === currentZoom) return;

        const newScrollLeft = timeAtCursor * newZoom - mouseX;

        const totalWidth = durationSec * newZoom;
        const maxScrollLeft = Math.max(0, totalWidth - containerWidth);
        const clampedScrollLeft = Math.max(0, Math.min(newScrollLeft, maxScrollLeft));

        targetZoomRef.current = newZoom;
        targetScrollLeftRef.current = clampedScrollLeft;
      } else {
        const scrollAmount = event.deltaY + event.deltaX;
        if (scrollAmount !== 0) {
          const newScrollLeft = targetScrollLeftRef.current + scrollAmount;

          const totalWidth = durationSec * targetZoomRef.current;
          const maxScrollLeft = Math.max(0, totalWidth - containerWidth);
          const clampedScrollLeft = Math.max(0, Math.min(newScrollLeft, maxScrollLeft));

          targetScrollLeftRef.current = clampedScrollLeft;
        }
      }

      startAnimation();
    },
    [startAnimation, currentDurationMs, containerWidth, scrollContainerRef]
  );

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !isReady) return;

    container.addEventListener('wheel', handleWheelScroll, { passive: false });

    return () => {
      container.removeEventListener('wheel', handleWheelScroll);
    };
  }, [handleWheelScroll, scrollContainerRef, isReady]);

  useEffect(() => {
    currentScrollLeftRef.current = scrollLeft;
    if (animationFrameRef.current === null) {
      targetScrollLeftRef.current = scrollLeft;
    }
  }, [scrollLeft]);

  useEffect(() => {
    currentZoomRef.current = zoom;
    if (animationFrameRef.current === null) {
      targetZoomRef.current = zoom;
    }
  }, [zoom]);

  useEffect(() => {
    if (loadedAudio) {
      cancelAnimation();
      setScrollLeft(0);
      targetScrollLeftRef.current = 0;
      currentScrollLeftRef.current = 0;
    }
  }, [loadedAudio, setScrollLeft, cancelAnimation]);

  // ---- 触控手势：单指拖动平移，双指捏合缩放 ----

  const touchPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const touchGestureRef = useRef<TouchGesture | null>(null);

  const handleTouchPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse') return;
      if (!currentDurationMs) return;

      const pointers = touchPointersRef.current;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 个别环境不支持指针捕获，忽略即可
      }

      if (pointers.size === 1) {
        touchGestureRef.current = {
          mode: 'pan',
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          startScrollLeft: targetScrollLeftRef.current,
          moved: false,
        };
        return;
      }

      if (pointers.size === 2) {
        const [first, second] = Array.from(pointers.values());
        if (!first || !second) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const midX = (first.x + second.x) / 2 - rect.left;
        const distance = Math.hypot(first.x - second.x, first.y - second.y);
        const startZoom = targetZoomRef.current;
        const startScrollLeft = targetScrollLeftRef.current;
        touchGestureRef.current = {
          mode: 'pinch',
          startDistance: Math.max(distance, 1),
          startZoom,
          anchorTimeSec: (startScrollLeft + midX) / startZoom,
        };
      }
    },
    [currentDurationMs]
  );

  const handleTouchPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse') return;
      const pointers = touchPointersRef.current;
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      const gesture = touchGestureRef.current;
      if (!gesture) return;

      if (gesture.mode === 'pan') {
        if (gesture.pointerId !== event.pointerId) return;
        const dx = event.clientX - gesture.startX;
        const dy = event.clientY - gesture.startY;
        if (!gesture.moved && Math.hypot(dx, dy) > 6) {
          gesture.moved = true;
        }
        if (!gesture.moved) return;

        targetScrollLeftRef.current = clampScrollLeft(
          gesture.startScrollLeft - dx,
          targetZoomRef.current
        );
        startAnimation();
        return;
      }

      // 双指捏合：以双指中点为锚点缩放，同时跟随中点平移
      if (pointers.size < 2) return;
      const rect = scrollContainerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const [first, second] = Array.from(pointers.values());
      if (!first || !second) return;
      const midX = (first.x + second.x) / 2 - rect.left;
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      const nextZoom = clampZoom(gesture.startZoom * (distance / gesture.startDistance));
      const nextScrollLeft = clampScrollLeft(gesture.anchorTimeSec * nextZoom - midX, nextZoom);
      targetZoomRef.current = nextZoom;
      targetScrollLeftRef.current = nextScrollLeft;
      startAnimation();
    },
    [clampScrollLeft, scrollContainerRef, startAnimation]
  );

  const handleTouchPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      if (event.pointerType === 'mouse') return;
      const pointers = touchPointersRef.current;
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);

      const gesture = touchGestureRef.current;
      if (!gesture) return;

      if (gesture.mode === 'pinch') {
        if (pointers.size === 1) {
          const entry = Array.from(pointers.entries())[0];
          if (entry) {
            const [pointerId, point] = entry;
            touchGestureRef.current = {
              mode: 'pan',
              pointerId,
              startX: point.x,
              startY: point.y,
              startScrollLeft: targetScrollLeftRef.current,
              moved: true,
            };
          }
        } else if (pointers.size === 0) {
          touchGestureRef.current = null;
        }
        return;
      }

      if (gesture.pointerId !== event.pointerId) return;

      const isTap = !cancelled && !gesture.moved && pointers.size === 0;
      if (pointers.size > 0) {
        const entry = Array.from(pointers.entries())[0];
        if (entry) {
          const [pointerId, point] = entry;
          touchGestureRef.current = {
            mode: 'pan',
            pointerId,
            startX: point.x,
            startY: point.y,
            startScrollLeft: targetScrollLeftRef.current,
            moved: true,
          };
        }
      } else {
        touchGestureRef.current = null;
      }

      if (isTap) {
        onTapRef.current?.(event.clientX, event.clientY);
      }
    },
    []
  );

  const pointerHandlers = {
    onPointerDown: handleTouchPointerDown,
    onPointerMove: handleTouchPointerMove,
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => handleTouchPointerEnd(event, false),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) =>
      handleTouchPointerEnd(event, true),
  };

  useEffect(
    () => () => {
      touchPointersRef.current.clear();
      touchGestureRef.current = null;
    },
    []
  );

  return {
    zoom,
    scrollLeft,
    isZooming: Math.abs(zoom - targetZoomRef.current) > 0.01,
    targetZoomRef,
    pointerHandlers,
  };
}
