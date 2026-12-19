import { useAtomValue } from 'jotai';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { resolvedThemeAtom } from '@/atoms/theme';

export const DEFAULT_RULER_HEIGHT = 30;

export interface TimelineRulerHandle {
  draw: (scrollLeft: number) => void;
}

const TICK_INTERVALS = [
  0.05, 0.1, 0.2, 0.5, 1, 2, 4, 8, 15, 30, 60, 120, 240, 480, 900, 1800,
] as const;
/** 最大的刻度间隔（zoom 最低时用）。单独命名，避免 `arr[arr.length-1]` 的 undefined。 */
const MIN_TICK_INTERVAL = 1800;

interface TimelineRulerProps {
  zoom: number;
  duration: number;
  containerWidth: number;
  height?: number;
  onSeek: (timeInSeconds: number) => void;
}

function getTickInterval(zoom: number) {
  const minPxPerTick = 65;
  const minSecondsPerTick = minPxPerTick / zoom;
  const majorInterval = TICK_INTERVALS.find((i) => i >= minSecondsPerTick) ?? MIN_TICK_INTERVAL;
  return {
    major: majorInterval,
    minor: majorInterval / (majorInterval > 2 ? 5 : 2),
  };
}

/*
 * 刻度尺专用的**短格式**时间标签（`5.000` / `05.000` / `1:05.000`）。
 *
 * 故意不复用 `@/lib/format` 的 `msToTimestamp`：那个在不足 1 分钟时
 * 固定输出 `00:05.000`（补零），而刻度尺要的是尽量短、且不补零，
 * 否则密集刻度上的标签会互相挤占。
 *
 * 两者对 >= 1 小时的输出格式一致（`h:mm:ss.SSS`）。
 */
function msToTimestamp(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const milliseconds = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);

  const msStr = String(milliseconds).padStart(3, '0');

  if (hours > 0) {
    const mStr = String(minutes).padStart(2, '0');
    const sStr = String(seconds).padStart(2, '0');
    return `${hours}:${mStr}:${sStr}.${msStr}`;
  }

  if (minutes > 0) {
    const sStr = String(seconds).padStart(2, '0');
    return `${minutes}:${sStr}.${msStr}`;
  }

  return `${seconds}.${msStr}`;
}

export const TimelineRuler = forwardRef<TimelineRulerHandle, TimelineRulerProps>(
  ({ zoom, duration, containerWidth, height = DEFAULT_RULER_HEIGHT, onSeek }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const lastScrollLeft = useRef(0);
    // 主题切换时 canvas 位图不会自动重画，把主题作为依赖触发重绘，
    // 让刻度文字 / 线条取到对应主题的 --gray-11 / --gray-9。
    const resolvedTheme = useAtomValue(resolvedThemeAtom);

    const drawRuler = useCallback(
      (scrollLeft: number) => {
        lastScrollLeft.current = scrollLeft;
        const canvas = canvasRef.current;
        if (!canvas || containerWidth === 0) return;

        const dpr = window.devicePixelRatio || 1;
        const canvasWidth = containerWidth * dpr;
        const canvasHeight = height * dpr;

        if (canvas.width !== canvasWidth) canvas.width = canvasWidth;
        if (canvas.height !== canvasHeight) canvas.height = canvasHeight;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, containerWidth, height);

        const styles = getComputedStyle(canvas);
        const textColor = styles.getPropertyValue('--gray-11').trim();
        const lineColor = styles.getPropertyValue('--gray-9').trim();
        const fontFamily =
          styles.getPropertyValue('--default-font-family-mono').trim() || 'monospace';

        ctx.fillStyle = textColor;
        ctx.strokeStyle = lineColor;
        ctx.textAlign = 'center';
        ctx.font = `12px ${fontFamily}`;

        const { major, minor } = getTickInterval(zoom);

        const startTime = scrollLeft / zoom;
        const endTime = (scrollLeft + containerWidth) / zoom;
        const firstMajorTick = Math.ceil(startTime / major) * major;

        ctx.beginPath();
        const firstMinorTick = Math.ceil(startTime / minor) * minor;
        for (let time = firstMinorTick; time <= endTime; time += minor) {
          const x = time * zoom - scrollLeft;
          ctx.moveTo(x, height - 5);
          ctx.lineTo(x, height);
        }
        ctx.stroke();

        ctx.beginPath();
        for (let time = firstMajorTick; time <= endTime; time += major) {
          if (time < 0 || time > duration) continue;
          const x = time * zoom - scrollLeft;

          ctx.moveTo(x, height - 10);
          ctx.lineTo(x, height);

          const label = msToTimestamp(time * 1000);
          ctx.fillText(label, x, height - 12);
        }
        ctx.stroke();
      },
      [containerWidth, duration, height, zoom]
    );

    useImperativeHandle(
      ref,
      () => ({
        draw(scrollLeft: number) {
          drawRuler(scrollLeft);
        },
      }),
      [drawRuler]
    );

    useEffect(() => {
      drawRuler(lastScrollLeft.current);
      // resolvedTheme 变化会重新执行本 effect，让 canvas 位图按新主题的
      // --gray-11 / --gray-9 重绘（canvas 不会随 CSS 变量变化自动重画）
    }, [drawRuler, resolvedTheme]);

    const getTimeAtClientX = useCallback(
      (clientX: number) => {
        const canvas = canvasRef.current;
        if (!canvas) return null;

        const rect = canvas.getBoundingClientRect();
        const clickX = clientX - rect.left;
        const scrollLeft = lastScrollLeft.current;

        const timeInSeconds = (scrollLeft + clickX) / zoom;

        if (timeInSeconds < 0 || timeInSeconds > duration) return null;
        return timeInSeconds;
      },
      [duration, zoom]
    );

    const handleScrubMove = useCallback(
      (event: PointerEvent) => {
        const time = getTimeAtClientX(event.clientX);
        if (time !== null) onSeek(time);
      },
      [getTimeAtClientX, onSeek]
    );

    const stopScrub = useCallback(() => {
      window.removeEventListener('pointermove', handleScrubMove);
      window.removeEventListener('pointerup', stopScrub);
      window.removeEventListener('pointercancel', stopScrub);
    }, [handleScrubMove]);

    const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      const time = getTimeAtClientX(event.clientX);
      if (time === null) return;
      onSeek(time);
      window.addEventListener('pointermove', handleScrubMove);
      window.addEventListener('pointerup', stopScrub, { once: true });
      window.addEventListener('pointercancel', stopScrub, { once: true });
    };

    useEffect(() => stopScrub, [stopScrub]);

    return (
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: `${height}px`,
          // --gray-2 深色下为近黑、浅色下为浅灰，跟随主题；与频谱容器底色一致
          backgroundColor: 'var(--gray-2)',
          touchAction: 'none',
        }}
        onPointerDown={handlePointerDown}
        onContextMenu={(e) => e.preventDefault()}
      />
    );
  }
);
