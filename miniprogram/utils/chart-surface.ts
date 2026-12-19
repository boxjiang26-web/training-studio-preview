import { resolveSystemTheme } from './canvas-charts';

type Host = Pick<WechatMiniprogram.ComponentInstance<object, object>, 'createSelectorQuery' | 'createIntersectionObserver'>;

interface Surface {
  node: WechatMiniprogram.Canvas;
  animation?: { frame: number; timeout: number; draw: (progress: number) => void };
  context: WechatMiniprogram.Canvas2DContext;
  width: number;
  height: number;
  theme: WechatMiniprogram.Theme;
}

interface Binding {
  render: (animate: boolean) => void;
  listener: WechatMiniprogram.ThemeListener;
  surface?: Surface;
  observer?: WechatMiniprogram.IntersectionObserver;
  fallback?: number;
}

const bindings = new WeakMap<Host, Binding>();

function stopObserving(binding: Binding): void {
  if (binding.fallback != null) clearTimeout(binding.fallback);
  binding.fallback = undefined;
  binding.observer?.disconnect();
  binding.observer = undefined;
}

export function detachSurface(host: Host): void {
  const binding = bindings.get(host);
  if (binding) stopObserving(binding);
  if (binding?.surface) stopAnimation(binding.surface);
  if (binding) wx.offThemeChange?.(binding.listener);
  bindings.delete(host);
}

export function findCanvas(
  host: Host,
  current: () => boolean,
  ready: (result: WechatMiniprogram.CanvasNode) => void,
  failed: () => void,
): void {
  function query(attempt: number): void {
    if (!current()) return;
    host.createSelectorQuery().select('#drawing').fields({ node: true, size: true }, result => {
      if (!current()) return;
      if (result?.node && result.width > 0 && result.height > 0) {
        try {
          ready(result);
        } catch {
          failed();
        }
      } else if (attempt < 3) {
        setTimeout(() => query(attempt + 1), 80 * (attempt + 1));
      } else {
        failed();
      }
    }).exec();
  }
  query(0);
}

export function attachSurface(host: Host, render: (animate: boolean) => void, failed: () => void): void {
  detachSurface(host);
  const binding: Binding = {
    render,
    listener({ theme }) {
      if (binding.surface) {
        stopObserving(binding);
        binding.surface.theme = theme;
        render(false);
      }
    },
  };
  bindings.set(host, binding);
  wx.onThemeChange?.(binding.listener);
  findCanvas(host, () => bindings.get(host) === binding, result => {
    const { node, width, height } = result;
    const dpr = wx.getWindowInfo?.().pixelRatio || 1;
    node.width = Math.round(width * dpr);
    node.height = Math.round(height * dpr);
    const context = node.getContext('2d');
    context.scale(dpr, dpr);
    binding.surface = { node, context, width, height, theme: resolveSystemTheme() };
    if (!host.createIntersectionObserver || !node.requestAnimationFrame) {
      render(true);
      return;
    }

    // Start once on entry, including charts below the fold.
    try {
      const observer = host.createIntersectionObserver();
      binding.observer = observer;
      binding.fallback = setTimeout(() => {
        stopObserving(binding);
        render(false);
      }, 350);
      observer.relativeToViewport().observe('#drawing', ({ intersectionRatio }) => {
        if (bindings.get(host) !== binding || !binding.observer) return;
        if (intersectionRatio <= 0) {
          if (binding.fallback != null) clearTimeout(binding.fallback);
          binding.fallback = undefined;
          render(false);
          return;
        }
        stopObserving(binding);
        render(true);
      });
    } catch {
      stopObserving(binding);
      render(false);
    }
  }, failed);
}

function stopAnimation(surface: Surface): void {
  const animation = surface.animation;
  surface.animation = undefined;
  if (animation) {
    clearTimeout(animation.timeout);
    surface.node.cancelAnimationFrame?.(animation.frame);
  }
}

export function finishAnimation(host: Host): void {
  const binding = bindings.get(host);
  if (binding?.observer) {
    stopObserving(binding);
    binding.render(false);
  }
  const surface = binding?.surface;
  if (!surface?.animation) return;
  const { draw } = surface.animation;
  stopAnimation(surface);
  draw(1);
}

export function animateSurface(surface: Surface, duration: number, draw: (progress: number) => void): void {
  stopAnimation(surface);
  const { node } = surface;
  const schedule = node.requestAnimationFrame?.bind(node);
  if (!duration || !schedule) {
    draw(1);
    return;
  }

  const timeout = setTimeout(() => {
    if (surface.animation !== animation) return;
    stopAnimation(surface);
    draw(1);
  }, duration + 120);
  const animation = { frame: 0, timeout, draw };
  surface.animation = animation;
  const start = Date.now();
  const tick = (): void => {
    if (surface.animation !== animation) return;
    const elapsed = Math.max(0, Date.now() - start);
    if (elapsed >= duration) {
      clearTimeout(animation.timeout);
      surface.animation = undefined;
      draw(1);
      return;
    }
    draw(1 - (1 - elapsed / duration) ** 2);
    animation.frame = schedule(tick);
  };
  tick();
}

export function surfaceFor(host: Host): Surface | undefined {
  return bindings.get(host)?.surface;
}
