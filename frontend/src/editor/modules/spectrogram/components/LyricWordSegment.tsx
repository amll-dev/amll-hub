import { useAtomValue, useSetAtom } from 'jotai';
import {
  type KeyboardEvent,
  memo,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from 'react';
import { audioEngine } from '$/modules/audio/audio-engine.ts';
import { bpmTapModeAtom } from '$/modules/audio/states';
import type { WordSegment } from '$/modules/segmentation/utils/segment-processing.ts';
import { displayRomanizationInSyncAtom } from '$/modules/settings/states/index.ts';
import { selectedWordIdAtom, timelineDragAtom } from '$/modules/spectrogram/states/dnd.ts';
import type { WordVisualState } from '$/modules/spectrogram/utils/timeline-boundary.ts';
import { editingTimeFieldAtom } from '$/states/main.ts';
import { hapticFeedback, LONG_PRESS_MS, LONG_PRESS_MOVE_TOLERANCE } from '$/utils/touch.ts';
import styles from './LyricWordSegment.module.css';
import { SpectrogramContext } from './SpectrogramContext.ts';

interface LyricWordSegmentProps {
  lineId: string;
  segment: WordSegment;
  lineStartTime: number;
  visualState: WordVisualState;
  onPointerEnter: (id: string) => void;
  onPointerLeave: (id: string) => void;
  onFocus: (id: string) => void;
  onBlur: (id: string) => void;
}

export const LyricWordSegment = memo(function LyricWordSegment({
  lineId,
  segment,
  lineStartTime,
  visualState,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
}: LyricWordSegmentProps) {
  const setSelectedWordId = useSetAtom(selectedWordIdAtom);
  const setTimelineDrag = useSetAtom(timelineDragAtom);
  const { zoom, scrollLeft, scrollContainerRef } = useContext(SpectrogramContext);
  const showPerWordRomanization = useAtomValue(displayRomanizationInSyncAtom);
  const editingTimeField = useAtomValue(editingTimeFieldAtom);
  const bpmTapMode = useAtomValue(bpmTapModeAtom);
  const isSpectrogramTapMode = bpmTapMode === 'spectrogram';

  const touchRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    timer: number | null;
    armed: boolean;
    dragging: boolean;
    cancelled: boolean;
    abort: AbortController | null;
  } | null>(null);
  const touchPressingRef = useRef(false);
  const lastTouchAtRef = useRef(0);

  const cleanupTouch = useCallback(() => {
    const state = touchRef.current;
    if (!state) return;
    if (state.timer !== null) window.clearTimeout(state.timer);
    state.abort?.abort();
    touchRef.current = null;
    touchPressingRef.current = false;
  }, []);

  useEffect(() => cleanupTouch, [cleanupTouch]);

  const handlePointerEnter = useCallback(
    () => onPointerEnter(segment.id),
    [onPointerEnter, segment.id]
  );
  const handlePointerLeave = useCallback(
    () => onPointerLeave(segment.id),
    [onPointerLeave, segment.id]
  );
  const handleFocus = useCallback(() => onFocus(segment.id), [onFocus, segment.id]);
  const handleBlur = useCallback(() => onBlur(segment.id), [onBlur, segment.id]);

  const { startTime, endTime, word, romanWord } = segment;

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (editingTimeField) return;
    e.stopPropagation();
    setSelectedWordId(segment.id);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (editingTimeField) return;
    if (isSpectrogramTapMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    e.preventDefault();
    e.stopPropagation();

    setSelectedWordId(segment.id);

    const scrollContainer = scrollContainerRef.current;
    if (!scrollContainer) return;

    if (e.pointerType === 'mouse') {
      const rect = scrollContainer.getBoundingClientRect();
      const mouseXPx = e.clientX - rect.left;
      const initialMouseTimeMS = ((scrollLeft + mouseXPx) / zoom) * 1000;

      setTimelineDrag({
        type: 'word-pan',
        lineId: lineId,
        wordId: segment.id,
        initialMouseTimeMS,
        initialWordStartMS: segment.startTime,
      });
      return;
    }

    // 触控：单击播放；长按后拖动调整该词时间
    cleanupTouch();
    lastTouchAtRef.current = performance.now();
    touchPressingRef.current = true;

    const abort = new AbortController();
    const { signal } = abort;
    const state = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      timer: null as number | null,
      armed: false,
      dragging: false,
      cancelled: false,
      abort,
    };
    touchRef.current = state;

    const finish = (upEvent: PointerEvent | null, cancelled: boolean) => {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
      state.abort?.abort();
      if (touchRef.current === state) touchRef.current = null;
      touchPressingRef.current = false;
      lastTouchAtRef.current = performance.now();

      if (cancelled || !upEvent) return;
      if (!state.armed && !state.cancelled) {
        // 单击：与鼠标右键一致，试听该词
        if (startTime != null && endTime != null) {
          audioEngine.auditionRange(startTime / 1000, endTime / 1000);
        }
      }
    };

    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== state.pointerId) return;
      const dx = moveEvent.clientX - state.startX;
      const dy = moveEvent.clientY - state.startY;
      const dist = Math.hypot(dx, dy);

      if (!state.armed) {
        // 长按激活前的移动视为放弃点击/长按
        if (dist > LONG_PRESS_MOVE_TOLERANCE) {
          state.cancelled = true;
          if (state.timer !== null) {
            window.clearTimeout(state.timer);
            state.timer = null;
          }
        }
        return;
      }

      if (!state.dragging && dist > 4) {
        state.dragging = true;
        const container = scrollContainerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        const mouseXPx = moveEvent.clientX - rect.left;
        const initialMouseTimeMS = ((scrollLeft + mouseXPx) / zoom) * 1000;
        setTimelineDrag({
          type: 'word-pan',
          lineId: lineId,
          wordId: segment.id,
          initialMouseTimeMS,
          initialWordStartMS: segment.startTime,
        });
      }
    };

    window.addEventListener('pointermove', handleMove, { signal });
    window.addEventListener(
      'pointerup',
      (upEvent) => {
        if (upEvent.pointerId === state.pointerId) finish(upEvent, false);
      },
      { signal }
    );
    window.addEventListener(
      'pointercancel',
      (cancelEvent) => {
        if (cancelEvent.pointerId === state.pointerId) finish(null, true);
      },
      { signal }
    );

    state.timer = window.setTimeout(() => {
      if (touchRef.current !== state || state.cancelled) return;
      state.timer = null;
      state.armed = true;
      hapticFeedback(15);
    }, LONG_PRESS_MS);
  };

  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (editingTimeField) return;
    e.preventDefault();
    e.stopPropagation();
    setSelectedWordId(segment.id);
    // 触控长按过程中屏蔽浏览器自带的 contextmenu（试听只保留给鼠标右键）
    if (touchPressingRef.current || performance.now() - lastTouchAtRef.current < 700) return;
    if (startTime != null && endTime != null) {
      audioEngine.auditionRange(startTime / 1000, endTime / 1000);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      setSelectedWordId(segment.id);
      if (startTime != null && endTime != null) {
        audioEngine.auditionRange(startTime / 1000, endTime / 1000);
      }
    }
  };

  if (startTime == null || endTime == null) {
    return null;
  }

  // 零时长词保留最小可点击宽度，否则渲染成 0px 后用户完全点不到
  const zeroDuration = endTime <= startTime;
  const invalidTiming = segment.isInvalidTiming === true || endTime < startTime;
  const left = ((startTime - lineStartTime) / 1000) * zoom;
  const rawWidth = ((endTime - startTime) / 1000) * zoom;
  const width = zeroDuration ? Math.max(rawWidth, 3) : rawWidth;

  const hasRoman = showPerWordRomanization && romanWord && romanWord.trim() !== '';

  return (
    <div
      className={styles.wordSegment}
      style={{ left: `${left}px`, width: `${width}px` }}
      data-visual-state={visualState}
      data-invalid-timing={invalidTiming ? 'true' : undefined}
      title={
        invalidTiming
          ? '该词结束时间早于开始时间，请修复后再导出'
          : zeroDuration
            ? '该词起始时间与结束时间相同'
            : undefined
      }
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onContextMenu={handleContextMenu}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      role="button"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      {hasRoman ? (
        <>
          <span className={styles.romanText}>{romanWord}</span>
          <span className={styles.originText}>{word}</span>
        </>
      ) : (
        word
      )}
    </div>
  );
});
