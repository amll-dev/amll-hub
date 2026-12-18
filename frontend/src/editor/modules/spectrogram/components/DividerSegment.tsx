import { useAtomValue, useSetAtom } from 'jotai';
import { type FC, useCallback, useContext, useEffect, useRef } from 'react';
import { bpmTapModeAtom } from '$/modules/audio/states';
import { processedLyricLinesAtom } from '$/modules/segmentation/utils/segment-processing.ts';
import { timelineDragAtom } from '$/modules/spectrogram/states/dnd.ts';
import type {
  BoundaryKind,
  BoundaryVisualState,
} from '$/modules/spectrogram/utils/timeline-boundary.ts';
import {
  commitUpdatedLine,
  getUpdatedLineForDivider,
} from '$/modules/spectrogram/utils/timeline-mutations';
import { editingTimeFieldAtom } from '$/states/main.ts';
import styles from './DividerSegment.module.css';
import { SpectrogramContext } from './SpectrogramContext';

interface DividerSegmentProps {
  lineId: string;
  segmentIndex: number;
  timeMs: number;
  lineStartTime: number;
  lineEndTime: number;
  kind: BoundaryKind;
  visualState: BoundaryVisualState;
  isShared: boolean;
  /** roving tabindex：一行只让一个边界进 Tab 序列 */
  tabIndex: number;
  onFocus: () => void;
}

const NUDGE_MS = 10;
const SHIFT_NUDGE_MS = 50;

export const DividerSegment: FC<DividerSegmentProps> = ({
  lineId,
  segmentIndex,
  timeMs,
  lineStartTime,
  lineEndTime,
  kind,
  visualState,
  isShared,
  tabIndex,
  onFocus,
}) => {
  const setTimelineDrag = useSetAtom(timelineDragAtom);
  const processedLines = useAtomValue(processedLyricLinesAtom);
  const editingTimeField = useAtomValue(editingTimeFieldAtom);
  const bpmTapMode = useAtomValue(bpmTapModeAtom);
  const { zoom } = useContext(SpectrogramContext);

  const touchRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    abort: AbortController | null;
  } | null>(null);

  const cleanupTouch = useCallback(() => {
    touchRef.current?.abort?.abort();
    touchRef.current = null;
  }, []);

  useEffect(() => cleanupTouch, [cleanupTouch]);

  const startDrag = useCallback(
    (e: React.PointerEvent) => {
      if (editingTimeField) return;
      if (bpmTapMode === 'spectrogram') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      e.preventDefault();
      e.stopPropagation();

      if (e.pointerType === 'mouse') {
        setTimelineDrag({
          type: 'divider',
          lineId: lineId,
          segmentIndex: segmentIndex,
          zoom: zoom,
          startX: e.clientX,
          isGapCreation: e.altKey,
        });
        return;
      }

      // 触控：移动超过阈值才拖动边界，原地轻点不触发拖动/播放
      cleanupTouch();
      const abort = new AbortController();
      const { signal } = abort;
      const state = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, abort };
      touchRef.current = state;
      let dragging = false;

      const finish = () => {
        abort.abort();
        if (touchRef.current === state) touchRef.current = null;
      };

      window.addEventListener(
        'pointermove',
        (moveEvent) => {
          if (moveEvent.pointerId !== state.pointerId || dragging) return;
          const dist = Math.hypot(
            moveEvent.clientX - state.startX,
            moveEvent.clientY - state.startY
          );
          if (dist <= 4) return;
          dragging = true;
          setTimelineDrag({
            type: 'divider',
            lineId: lineId,
            segmentIndex: segmentIndex,
            zoom: zoom,
            startX: state.startX,
            isGapCreation: false,
          });
        },
        { signal }
      );

      window.addEventListener(
        'pointerup',
        (upEvent) => {
          if (upEvent.pointerId !== state.pointerId) return;
          finish();
        },
        { signal }
      );

      window.addEventListener('pointercancel', finish, { signal });
    },
    [bpmTapMode, cleanupTouch, editingTimeField, lineId, segmentIndex, setTimelineDrag, zoom]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const lineBeingDragged = processedLines.find((l) => l.id === lineId);
      if (!lineBeingDragged) {
        return;
      }

      const nudgeAmount = event.shiftKey ? SHIFT_NUDGE_MS : NUDGE_MS;
      const newTime = event.key === 'ArrowRight' ? timeMs + nudgeAmount : timeMs - nudgeAmount;

      const updatedLine = getUpdatedLineForDivider(
        lineBeingDragged,
        segmentIndex,
        newTime,
        false,
        zoom
      );

      commitUpdatedLine(updatedLine);
    },
    [lineId, processedLines, segmentIndex, timeMs, zoom]
  );

  if (timeMs == null || timeMs < 0 || lineStartTime == null) return null;

  const timePx = ((timeMs - lineStartTime) / 1000) * zoom;

  return (
    <div
      className={styles.divider}
      style={{ left: `${timePx}px` }}
      data-kind={kind}
      data-shared={isShared}
      data-visual-state={visualState}
      onPointerDown={startDrag}
      onContextMenu={(e) => e.preventDefault()}
      // 时间轴上的边界本质是「可微调的数值」：用 slider 语义，
      // separator 配 aria-valuenow 是无效组合，读屏不会当控件处理。
      role="slider"
      tabIndex={tabIndex}
      onFocus={onFocus}
      aria-orientation="horizontal"
      aria-label={`第 ${segmentIndex + 1} 个词边界`}
      aria-valuemin={Math.round(lineStartTime)}
      aria-valuemax={Math.round(lineEndTime)}
      aria-valuenow={timeMs}
      onKeyDown={handleKeyDown}
    />
  );
};
