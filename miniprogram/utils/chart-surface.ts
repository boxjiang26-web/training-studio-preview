import { resolveSystemTheme } from './canvas-charts';

type Host = Pick<WechatMiniprogram.ComponentInstance<object, object>, 'createSelectorQuery'>;

interface Surface {
  context: WechatMiniprogram.Canvas2DContext;
  width: number;
  height: number;
  theme: WechatMiniprogram.Theme;
}

interface Binding {
  listener: WechatMiniprogram.ThemeListener;
  surface?: Surface;
}

const bindings = new WeakMap<Host, Binding>();

export function detachSurface(host: Host): void {
  const binding = bindings.get(host);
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

export function attachSurface(host: Host, render: () => void, failed: () => void): void {
  detachSurface(host);
  const binding: Binding = {
    listener({ theme }) {
      if (binding.surface) {
        binding.surface.theme = theme;
        render();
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
    binding.surface = { context, width, height, theme: resolveSystemTheme() };
    render();
  }, failed);
}

export function surfaceFor(host: Host): Surface | undefined {
  return bindings.get(host)?.surface;
}
