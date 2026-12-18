import { msToTimestamp } from '@/lib/format';
import { useAudioRegion } from '../hooks';
import styles from './AudioSlider.module.css';

interface AudioRegionProps {
  sliderWidthPx: number;
  containerRef: React.RefObject<HTMLDivElement | null>;
  isDraggingRef: React.RefObject<boolean>;
}

export const AudioRegion = ({ sliderWidthPx, containerRef, isDraggingRef }: AudioRegionProps) => {
  const {
    handlePointerDown,
    rectLeftPx,
    rectWidthPx,
    audioLoaded,
    startTimeS,
    endTimeS,
    durationS,
    viewDurationMs,
    startTimeMs,
  } = useAudioRegion(sliderWidthPx, containerRef, isDraggingRef);

  if (!audioLoaded || rectWidthPx <= 0) return null;

  return (
    <div
      className={styles.spectrogramRegion}
      style={{
        left: `${rectLeftPx}px`,
        width: `${rectWidthPx}px`,
      }}
    >
      <div
        role="slider"
        data-drag-type="resizeLeft"
        className={`${styles.regionHandle} ${styles.regionHandleLeft}`}
        onPointerDown={handlePointerDown}
        tabIndex={0}
        aria-valuenow={startTimeS}
        aria-valuemin={0}
        aria-valuemax={durationS}
        aria-valuetext={msToTimestamp(startTimeMs)}
      />
      <div
        role="slider"
        data-drag-type="drag"
        className={styles.regionBody}
        onPointerDown={handlePointerDown}
        tabIndex={0}
        aria-valuenow={startTimeS}
        aria-valuemin={0}
        aria-valuemax={durationS}
        aria-valuetext={msToTimestamp(startTimeMs)}
      />
      <div
        role="slider"
        data-drag-type="resizeRight"
        className={`${styles.regionHandle} ${styles.regionHandleRight}`}
        onPointerDown={handlePointerDown}
        tabIndex={0}
        aria-valuenow={endTimeS}
        aria-valuemin={0}
        aria-valuemax={durationS}
        aria-valuetext={msToTimestamp(startTimeMs + viewDurationMs)}
      />
    </div>
  );
};
