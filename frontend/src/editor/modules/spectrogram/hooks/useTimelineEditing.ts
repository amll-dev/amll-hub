import { atom, useAtomValue, useSetAtom } from 'jotai';
import { useSetImmerAtom } from 'jotai-immer';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  adjustLineEndTime,
  shiftLineStartTime,
  tryFixPartialInitialization,
  tryInitializeZeroTimestampLine,
} from '$/modules/spectrogram/utils/timeline-mutations';
import {
  editingTimeFieldAtom,
  lyricLinesAtom,
  requestFocusAtom,
  selectedLinesAtom,
  selectionMaxStartTimeAtom,
} from '$/states/main.ts';
import { spectrogramHoverTimeMsAtom } from '../states';

export function useTimelineEditing(scrollLeft: number, zoom: number) {
  const editingTimeField = useAtomValue(editingTimeFieldAtom);
  const editLyricLines = useSetImmerAtom(lyricLinesAtom);
  const selectedLines = useAtomValue(selectedLinesAtom);
  // 选中行的最大开始时间由派生 atom 提供：只有当这个数字真的变化时才重渲染
  const selectedMaxStartTime = useAtomValue(selectionMaxStartTimeAtom);
  const setRequestFocus = useSetAtom(requestFocusAtom);
  const [pendingStartTime, setPendingStartTime] = useState<number | null>(null);
  // 只有「编辑结束时间」时才需要跟随 hover 时间；其余场景派生 atom 返回常量 0，
  // Jotai 用 Object.is 比较，值不变就不通知订阅者，避免每次 mousemove 都让这个 hook
  // （以及调用它的 AudioSpectrogram）重渲染。
  const hoverTimeMsAtom = useMemo(
    () =>
      atom((get) =>
        get(editingTimeFieldAtom)?.field === 'endTime' ? get(spectrogramHoverTimeMsAtom) : 0
      ),
    []
  );
  const hoverTimeMs = useAtomValue(hoverTimeMsAtom);

  const referenceStartTime = pendingStartTime !== null ? pendingStartTime : selectedMaxStartTime;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingStartTime !== null || editingTimeField) {
          setPendingStartTime(null);
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pendingStartTime, editingTimeField]);

  const applyTimeFieldAt = useCallback(
    (clientX: number, rect: DOMRect) => {
      if (!editingTimeField || editingTimeField.isWord) return;

      const x = clientX - rect.left;
      const clickX = scrollLeft + x;
      const timeMs = (clickX / zoom) * 1000;

      if (editingTimeField.field === 'startTime') {
        setPendingStartTime(timeMs);
        setTimeout(() => {
          setRequestFocus('endTime');
        }, 0);
      } else if (editingTimeField.field === 'endTime') {
        if (timeMs <= referenceStartTime) {
          return;
        }

        editLyricLines((draft) => {
          for (const line of draft.lyricLines) {
            if (selectedLines.has(line.id)) {
              const newStartTime = pendingStartTime ?? line.startTime;
              const newEndTime = timeMs;

              if (newEndTime <= newStartTime) continue;

              if (tryInitializeZeroTimestampLine(line, newStartTime, newEndTime)) {
                continue;
              }

              tryFixPartialInitialization(line);

              shiftLineStartTime(line, newStartTime);

              adjustLineEndTime(line, newEndTime);
            }
          }
        });

        setPendingStartTime(null);
        setTimeout(() => {
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }, 0);
      }
    },
    [
      editingTimeField,
      scrollLeft,
      zoom,
      editLyricLines,
      selectedLines,
      setRequestFocus,
      pendingStartTime,
      referenceStartTime,
    ]
  );

  /** 鼠标按下：立即按当前时间字段设置时间 */
  const handleContainerPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!editingTimeField || editingTimeField.isWord) return;
      event.preventDefault();
      applyTimeFieldAt(event.clientX, event.currentTarget.getBoundingClientRect());
    },
    [editingTimeField, applyTimeFieldAt]
  );

  /** 触控轻点（抬手且未移动）：按当前时间字段设置时间 */
  const handleContainerTap = useCallback(
    (clientX: number, rect: DOMRect) => {
      applyTimeFieldAt(clientX, rect);
    },
    [applyTimeFieldAt]
  );

  const isInvalidEndTime =
    editingTimeField?.field === 'endTime' && hoverTimeMs <= referenceStartTime;

  const pendingCursorPosition = pendingStartTime !== null ? (pendingStartTime / 1000) * zoom : null;

  const showRangePreview =
    editingTimeField?.field === 'endTime' && pendingStartTime !== null && !isInvalidEndTime;

  let previewStyle: React.CSSProperties | undefined;
  if (showRangePreview && pendingStartTime !== null) {
    const startPx = (pendingStartTime / 1000) * zoom;
    const endPx = (hoverTimeMs / 1000) * zoom;
    const width = endPx - startPx;

    if (width > 0) {
      previewStyle = {
        left: `${startPx}px`,
        width: `${width}px`,
      };
    }
  }

  return {
    handleContainerPointerDown,
    handleContainerTap,
    isInvalidEndTime,
    pendingCursorPosition,
    showRangePreview,
    previewStyle,
    editingTimeField,
    referenceStartTime,
  };
}
