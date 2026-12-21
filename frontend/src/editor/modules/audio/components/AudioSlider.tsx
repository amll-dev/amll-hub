import { useAtomValue } from 'jotai';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioEngine } from '$/modules/audio/audio-engine';
import {
  audioEngineStateAtom,
  audioLoadProgressAtom,
  currentDurationAtom,
} from '$/modules/audio/states';
import { lineTimelineAtom, selectedLinesAtom } from '$/states/main';
import { useHoverGuide } from '../hooks';
import { useWaveformAnalyzer } from '../hooks/useWaveformAnalyzer';
import { AudioRegion } from './AudioRegion';
import styles from './AudioSlider.module.css';
import { HoverGuide } from './HoverGuide';

export const AudioSlider = () => {
  const currentDuration = useAtomValue(currentDurationAtom);
  const engineState = useAtomValue(audioEngineStateAtom);
  const loadProgress = useAtomValue(audioLoadProgressAtom);
  const lineTimeline = useAtomValue(lineTimelineAtom);
  const selectedLines = useAtomValue(selectedLinesAtom);

  const wsContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const maskRef = useRef<HTMLDivElement>(null);

  const isScrubbingRef = useRef(false);
  const scrubProgressRef = useRef(0);
  const [sliderWidthPx, setSliderWidthPx] = useState(0);

  const { hoverState, handleContainerMouseMove, handleContainerMouseLeave, isDraggingRef } =
    useHoverGuide(sliderWidthPx);

  useWaveformAnalyzer({
    wsContainerRef,
    canvasRef,
    sliderWidthPx,
    engineState,
  });

  useEffect(() => {
    const container = wsContainerRef.current;
    if (!container) return;

    const observer = new ResizeObserver((entries) => {
      if (entries[0]) {
        setSliderWidthPx(entries[0].contentRect.width);
      }
    });
    observer.observe(container);
    setSliderWidthPx(container.clientWidth);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let rafId: number;
    const renderCursor = () => {
      if (currentDuration > 0 && cursorRef.current && sliderWidthPx > 0) {
        // 两个分支都会赋值，初值 0 永远读不到（no-useless-assignment）
        let progress: number;

        if (isScrubbingRef.current) {
          progress = scrubProgressRef.current;
        } else {
          progress = audioEngine.musicCurrentTime / (currentDuration / 1000);
        }

        const xPos = progress * sliderWidthPx;
        cursorRef.current.style.transform = `translateX(${xPos}px)`;

        if (maskRef.current) {
          maskRef.current.style.transform = `scaleX(${progress})`;
        }
      }
      rafId = requestAnimationFrame(renderCursor);
    };
    rafId = requestAnimationFrame(renderCursor);
    return () => cancelAnimationFrame(rafId);
  }, [currentDuration, sliderWidthPx]);

  const selectedRegions = useMemo(() => {
    if (currentDuration <= 0 || sliderWidthPx <= 0) return [];

    const pixelsPerMs = sliderWidthPx / currentDuration;
    const regions: { id: string; left: number; width: number }[] = [];

    for (const line of lineTimeline) {
      if (selectedLines.has(line.id)) {
        const left = line.startTime * pixelsPerMs;
        const width = (line.endTime - line.startTime) * pixelsPerMs;
        regions.push({ id: line.id, left, width });
      }
    }
    return regions;
  }, [lineTimeline, selectedLines, currentDuration, sliderWidthPx]);

  const handleTimelinePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (currentDuration <= 0 || sliderWidthPx <= 0) return;
      if (isDraggingRef.current) return;

      e.preventDefault();

      const rect = e.currentTarget.getBoundingClientRect();

      const calculateProgress = (clientX: number) => {
        const x = clientX - rect.left;
        return Math.max(0, Math.min(x / rect.width, 1));
      };

      isScrubbingRef.current = true;
      scrubProgressRef.current = calculateProgress(e.clientX);

      const handleScrubMove = (moveEvent: PointerEvent) => {
        scrubProgressRef.current = calculateProgress(moveEvent.clientX);
      };

      const handleScrubEnd = (upEvent: PointerEvent) => {
        isScrubbingRef.current = false;
        const finalProgress = calculateProgress(upEvent.clientX);
        audioEngine.seekMusic((finalProgress * currentDuration) / 1000);

        window.removeEventListener('pointermove', handleScrubMove);
        window.removeEventListener('pointerup', handleScrubEnd);
        window.removeEventListener('pointercancel', handleScrubEnd);
      };

      window.addEventListener('pointermove', handleScrubMove);
      window.addEventListener('pointerup', handleScrubEnd);
      window.addEventListener('pointercancel', handleScrubEnd);
    },
    [currentDuration, sliderWidthPx, isDraggingRef]
  );

  return (
    <div
      className="w-full self-center overflow-hidden rounded-lg border border-line bg-card"
      style={{ height: '2.5em', padding: 0 }}
    >
      <section
        className={styles.waveformContainer}
        aria-label="Audio Waveform"
        ref={wsContainerRef}
        onPointerMove={handleContainerMouseMove}
        onPointerLeave={handleContainerMouseLeave}
        onPointerCancel={handleContainerMouseLeave}
        onPointerDown={handleTimelinePointerDown}
      >
        <canvas ref={canvasRef} className={styles.waveformCanvas} />

        <HoverGuide hoverState={hoverState} />

        {selectedRegions.map((region) => (
          <div
            key={region.id}
            className={styles.selectedLyricRegion}
            style={{
              left: `${region.left}px`,
              width: `${region.width}px`,
            }}
          />
        ))}

        {currentDuration > 0 && (
          <>
            <div ref={maskRef} className={styles.playbackMask} />
            <div ref={cursorRef} className={styles.playbackCursor} />
          </>
        )}

        <AudioRegion
          sliderWidthPx={sliderWidthPx}
          containerRef={wsContainerRef}
          isDraggingRef={isDraggingRef}
        />

        {engineState === 'loading' && (
          <div className={styles.loadProgressOverlay} role="status" aria-live="polite">
            <div
              className={styles.loadProgressFill}
              style={{ width: `${Math.max(0, loadProgress)}%` }}
            />
            <span className={styles.loadProgressLabel}>
              {loadProgress > 0 ? `正在加载音频 ${loadProgress}%` : '正在加载音频…'}
            </span>
          </div>
        )}
      </section>
    </div>
  );
};
