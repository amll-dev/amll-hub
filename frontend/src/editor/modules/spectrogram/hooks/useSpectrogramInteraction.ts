import { useAtom, useAtomValue } from 'jotai';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { currentDurationAtom, loadedAudioAtom } from '$/modules/audio/states';
import { spectrogramScrollLeftAtom, spectrogramZoomAtom } from '$/modules/spectrogram/states';

const clampZoom = (z: number) => Math.max(50, Math.min(z, 10000));

/** 单指平移判定阈值：水平移动超过该像素才开始平移，否则视为轻点 */
const PAN_MOVE_THRESHOLD_PX = 6;

type TouchPanGesture = {
  pointerId: number;
  startX: number;
  startScrollLeft: number;
  moved: boolean;
};

export interface SpectrogramInteractionOptions {
  /** 单指轻点（未移动）时触发，用于设置时间字段 / BPM 打拍 */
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

  // ---- 触控手势：仅单指拖动平移 + 轻点，不提供触控缩放（桌面端仍可 Ctrl+滚轮缩放） ----

  const touchPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const touchGestureRef = useRef<TouchPanGesture | null>(null);

  const handleTouchPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === 'mouse') return;
      if (!currentDurationMs) return;

      const pointers = touchPointersRef.current;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      // 第二指及以后不参与手势，避免干扰第一指的平移
      if (pointers.size > 1) return;

      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // 个别环境不支持指针捕获，忽略即可
      }

      touchGestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startScrollLeft: targetScrollLeftRef.current,
        moved: false,
      };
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
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      const dx = event.clientX - gesture.startX;
      if (!gesture.moved && Math.abs(dx) <= PAN_MOVE_THRESHOLD_PX) return;
      gesture.moved = true;

      targetScrollLeftRef.current = clampScrollLeft(
        gesture.startScrollLeft - dx,
        targetZoomRef.current
      );
      startAnimation();
    },
    [clampScrollLeft, startAnimation]
  );

  const handleTouchPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      if (event.pointerType === 'mouse') return;
      const pointers = touchPointersRef.current;
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);

      const gesture = touchGestureRef.current;
      if (!gesture || gesture.pointerId !== event.pointerId) return;

      const isTap = !cancelled && !gesture.moved && pointers.size === 0;
      touchGestureRef.current = null;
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
