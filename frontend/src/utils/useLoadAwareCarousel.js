import { useCallback, useEffect, useState } from 'react';

/**
 * Load-aware carousel state hook.
 * - Progressively loads slides (starts with slide 0, preloads next slide after onLoad).
 * - Never auto-advances to an unloaded slide (prevents blank frames on slow networks).
 * - Falls back safely on image error and skips persistently failed slides without stalling.
 */
export function useLoadAwareCarousel(totalSlides, intervalMs = 3000) {
  const [slide, setSlide] = useState(0);
  const [paused, setPaused] = useState(false);
  const [loadedSlides, setLoadedSlides] = useState(() => new Set([0]));
  const [readySlides, setReadySlides] = useState(() => new Set());
  const [failedSlides, setFailedSlides] = useState(() => new Set());
  const [timerDue, setTimerDue] = useState(false);

  const requestSlideLoad = useCallback((index) => {
    setLoadedSlides((prev) => {
      if (prev.has(index)) return prev;
      const next = new Set(prev);
      next.add(index);
      return next;
    });
  }, []);

  useEffect(() => {
    requestSlideLoad(slide);
    if (totalSlides > 1) {
      requestSlideLoad((slide + 1) % totalSlides);
    }
  }, [slide, totalSlides, requestSlideLoad]);

  useEffect(() => {
    if (
      totalSlides <= 1 ||
      paused ||
      (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    ) {
      setTimerDue(false);
      return undefined;
    }
    setTimerDue(false);
    const timer = window.setTimeout(() => setTimerDue(true), intervalMs);
    return () => window.clearTimeout(timer);
  }, [slide, paused, totalSlides, intervalMs]);

  useEffect(() => {
    if (!timerDue || paused || totalSlides <= 1) return;
    for (let offset = 1; offset < totalSlides; offset++) {
      const candidate = (slide + offset) % totalSlides;
      if (failedSlides.has(candidate)) continue;
      requestSlideLoad(candidate);
      if (readySlides.has(candidate)) {
        setTimerDue(false);
        setSlide(candidate);
      }
      break;
    }
  }, [timerDue, paused, totalSlides, slide, readySlides, failedSlides, requestSlideLoad]);

  const markSlideLoaded = useCallback(
    (index) => {
      setReadySlides((prev) => {
        if (prev.has(index)) return prev;
        const next = new Set(prev);
        next.add(index);
        return next;
      });
      if (totalSlides > 1) {
        requestSlideLoad((index + 1) % totalSlides);
      }
    },
    [totalSlides, requestSlideLoad]
  );

  const markSlideError = useCallback(
    (index, event, fallbackSrc) => {
      const img = event?.currentTarget;
      if (img && fallbackSrc && !img.dataset.fallbackApplied) {
        img.dataset.fallbackApplied = '1';
        img.src = fallbackSrc;
        return;
      }
      setFailedSlides((prev) => {
        if (prev.has(index)) return prev;
        const next = new Set(prev);
        next.add(index);
        return next;
      });
      if (totalSlides > 1) {
        requestSlideLoad((index + 1) % totalSlides);
      }
    },
    [totalSlides, requestSlideLoad]
  );

  const goToSlide = useCallback(
    (targetIndex) => {
      const normalized = ((targetIndex % totalSlides) + totalSlides) % totalSlides;
      requestSlideLoad(normalized);
      setSlide(normalized);
    },
    [totalSlides, requestSlideLoad]
  );

  const changeSlide = useCallback(
    (direction) => {
      goToSlide(slide + direction);
    },
    [slide, goToSlide]
  );

  const shouldLoadSlide = useCallback(
    (index) => index === slide || loadedSlides.has(index),
    [slide, loadedSlides]
  );

  return {
    slide,
    paused,
    setPaused,
    shouldLoadSlide,
    markSlideLoaded,
    markSlideError,
    goToSlide,
    changeSlide,
  };
}
