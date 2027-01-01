import { useEffect, useRef } from 'react';
import type { PlatformLifecycleState } from '../../platform/types';

export interface AmbientEdgeCanvasProps {
  readonly videoElement: HTMLVideoElement | null;
  readonly enabled: boolean;
  readonly paused: boolean;
  readonly lifecycleState: PlatformLifecycleState;
  readonly dataSaverActive: boolean;
}

/**
 * Toggleable 60 fps downsampled `<canvas width="32" height="18">` cinema edge
 * illumination sampling real live video frames at restrained 11% opacity.
 * Automatically catches tainted CORS frames and pauses when hidden/minimized/Data Saver.
 */
export function AmbientEdgeCanvas({
  videoElement,
  enabled,
  paused,
  lifecycleState,
  dataSaverActive,
}: AmbientEdgeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const shouldRun =
    enabled &&
    !paused &&
    !dataSaverActive &&
    lifecycleState === 'active' &&
    videoElement !== null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false });
    if (!ctx) return;

    if (!shouldRun || !videoElement) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    let rafId = 0;
    let tainted = false;
    let isHidden = typeof document !== 'undefined' && document.hidden;

    const onVisibility = () => {
      isHidden = document.hidden;
    };
    document.addEventListener('visibilitychange', onVisibility);

    const drawFrame = () => {
      if (tainted) return;

      if (!isHidden && videoElement.readyState >= 2 && videoElement.videoWidth > 0) {
        try {
          ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
        } catch {
          // Cross-origin tainted media frame: disable cleanly without console noise
          tainted = true;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          return;
        }
      }

      rafId = window.requestAnimationFrame(drawFrame);
    };

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [shouldRun, videoElement]);

  if (!shouldRun) {
    return null;
  }

  return (
    <canvas
      ref={canvasRef}
      width={32}
      height={18}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 h-full w-full scale-110 select-none"
      style={{
        opacity: 0.12,
        filter: 'blur(38px) saturate(1.25)',
        transform: 'scale(1.12) translateZ(0)',
      }}
    />
  );
}
