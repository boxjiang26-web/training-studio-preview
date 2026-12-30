import { notify } from './format';
import { getAppearancePref, onAppearanceChange, resolveEffectiveTheme } from './theme';
import type { AccentKey } from './theme';

type Host = Pick<WechatMiniprogram.ComponentInstance<object, object>, 'createSelectorQuery' | 'createIntersectionObserver'>;

interface Surface {
  node: WechatMiniprogram.Canvas;
  animation?: { frame: number; timeout: number; draw: (progress: number) => void };
  context: WechatMiniprogram.Canvas2DContext;
  width: number;
  height: number;
  theme: WechatMiniprogram.Theme;
  accent: AccentKey;
}

interface Binding {
  render: (animate: boolean) => void;
  unsubscribe: () => void;
  dirty: boolean;
  surface?: Surface;
  observer?: WechatMiniprogram.IntersectionObserver;
  fallback?: number;
}

const retries = new WeakMap<Host, () => void>();
const hidden = new WeakSet<Host>();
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
  binding?.unsubscribe();
  bindings.delete(host);
  retries.delete(host);
}

// setData can finish after a resize or a detached lifecycle.
export function retrySurface(host: Host, init: () => void): () => void {
  detachSurface(host);
  retries.set(host, init);
  return () => {
    if (retries.get(host) === init) init();
  };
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
    dirty: false,
    render(animate) {
      binding.dirty = hidden.has(host);
      if (!binding.dirty) render(animate);
    },
    unsubscribe: onAppearanceChange((pref, theme) => {
      if (bindings.get(host) !== binding || !binding.surface) return;
      stopObserving(binding);
      binding.surface.theme = theme;
      binding.surface.accent = pref.accent;
      binding.render(false);
    }),
  };
  bindings.set(host, binding);
  findCanvas(host, () => bindings.get(host) === binding, result => {
    const { node, width, height } = result;
    const dpr = wx.getWindowInfo?.().pixelRatio || 1;
    node.width = Math.round(width * dpr);
    node.height = Math.round(height * dpr);
    const context = node.getContext('2d');
    context.scale(dpr, dpr);
    const pref = getAppearancePref();
    binding.surface = { node, context, width, height, theme: resolveEffectiveTheme(pref), accent: pref.accent };
    if (hidden.has(host) || !host.createIntersectionObserver || !node.requestAnimationFrame) {
      binding.render(true);
      return;
    }

    // Start once on entry, including charts below the fold.
    try {
      const observer = host.createIntersectionObserver();
      binding.observer = observer;
      binding.fallback = setTimeout(() => {
        stopObserving(binding);
        binding.render(false);
      }, 350);
      observer.relativeToViewport().observe('#drawing', ({ intersectionRatio }) => {
        if (bindings.get(host) !== binding || !binding.observer) return;
        if (intersectionRatio <= 0) {
          if (binding.fallback != null) clearTimeout(binding.fallback);
          binding.fallback = undefined;
          binding.render(false);
          return;
        }
        stopObserving(binding);
        binding.render(true);
      });
    } catch {
      stopObserving(binding);
      binding.render(false);
    }
  }, () => {
    detachSurface(host);
    failed();
  });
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

export function hideSurface(host: Host): void {
  finishAnimation(host);
  hidden.add(host);
}

export function showSurface(host: Host): void {
  hidden.delete(host);
  const binding = bindings.get(host);
  if (binding?.dirty && binding.surface) binding.render(false);
}

export function surfaceFor(host: Host): Surface | undefined {
  const binding = bindings.get(host);
  if (binding && hidden.has(host)) {
    binding.dirty = true;
    return undefined;
  }
  return binding?.surface;
}

export interface PosterState {
  canvas?: WechatMiniprogram.Canvas;
  accent: AccentKey;
  paper?: WechatMiniprogram.Theme;
  version: number;
  hidden: boolean;
  unsubscribe: () => void;
}

export function watchPoster(refresh: (theme: WechatMiniprogram.Theme) => void): PosterState {
  const state: PosterState = {
    version: 0,
    hidden: false,
    accent: getAppearancePref().accent,
    unsubscribe: onAppearanceChange((pref, theme) => {
      state.accent = pref.accent;
      refresh(state.paper ?? theme);
    }),
  };
  return state;
}

export function savePoster(filePath: string, current: () => boolean): void {
  wx.saveImageToPhotosAlbum({
    filePath,
    success: () => current() && notify('已保存到相册'),
    fail(error) {
      if (!current() || /cancel/i.test(error.errMsg)) return;
      wx.getSetting({
        success({ authSetting }) {
          if (!current()) return;
          if (authSetting['scope.writePhotosAlbum'] !== false && !/auth|deny|denied/i.test(error.errMsg)) {
            return notify('保存失败，请检查系统相册权限和空间');
          }
          wx.showModal({
            title: '允许保存到相册',
            content: '请在设置中开启保存到相册权限，返回后将再次保存图片。',
            confirmText: '去设置',
            success({ confirm }) {
              if (!current() || !confirm) return;
              wx.openSetting({
                success({ authSetting: next }) {
                  if (current() && next['scope.writePhotosAlbum']) {
                    wx.saveImageToPhotosAlbum({
                      filePath,
                      success: () => current() && notify('已保存到相册'),
                      fail: () => current() && notify('保存失败，请检查系统相册权限'),
                    });
                  }
                },
                fail: () => current() && notify('无法打开设置，请手动授权'),
              });
            },
          });
        },
        fail: () => current() && notify('请检查保存到相册权限'),
      });
    },
  });
}

export function sharePoster(path: string, current: () => boolean): void {
  const preview = () => wx.previewImage({
    urls: [path],
    fail: () => current() && notify('预览失败，请保存后分享'),
  });
  if (!wx.showShareImageMenu) return preview();
  wx.showShareImageMenu({
    path,
    fail(error) {
      if (current() && !/cancel/i.test(error.errMsg)) preview();
    },
  });
}
