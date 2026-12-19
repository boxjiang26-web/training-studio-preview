import { useLayoutEffect, useRef } from 'react';

type ChartElement = SVGSVGElement | HTMLImageElement;

export function useChartMotion<T extends ChartElement>(series: string, duration: number, percent?: number) {
  const ref = useRef<T>(null);
  const counter = useRef<SVGTextElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !series) return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (preference.matches || !window.IntersectionObserver) {
      if (counter.current && percent != null) counter.current.textContent = percent + '%';
      return;
    }

    const text = counter.current;
    let frame = 0;
    let finished = false;
    const events = element.getAttribute('role') === 'slider'
      ? ['pointerdown', 'pointermove', 'focus', 'keydown', 'click']
      : [];

    function paint(progress: number): void {
      element.style.setProperty('--chart-progress', String(progress));
      if (text && percent != null) {
        text.textContent = (progress === 1 ? percent : Math.round(percent * progress)) + '%';
      }
    }

    function finish(): void {
      if (finished) return;
      finished = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      for (const event of events) element.removeEventListener(event, finish);
      preference.removeEventListener('change', finish);
      window.removeEventListener('beforeprint', finish);
      document.removeEventListener('visibilitychange', finish);
      paint(1);
      element.style.removeProperty('--chart-progress');
    }

    const observer = new IntersectionObserver(entries => {
      if (finished || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const start = performance.now();
      function tick(now: number): void {
        if (finished) return;
        const elapsed = Math.max(0, now - start);
        if (elapsed >= duration) return finish();
        paint(1 - (1 - elapsed / duration) ** 2);
        frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    });

    paint(0);
    observer.observe(element);
    for (const event of events) element.addEventListener(event, finish);
    preference.addEventListener('change', finish);
    window.addEventListener('beforeprint', finish);
    document.addEventListener('visibilitychange', finish);
    return finish;
  }, [series, duration, percent]);

  return { ref, counter };
}
