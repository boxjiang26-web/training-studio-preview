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

export function attachSurface(host: Host, render: () => void): void {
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
  host.createSelectorQuery().select('canvas').fields({ node: true, size: true }, result => {
    if (!result || bindings.get(host) !== binding) return;
    const { node, width, height } = result;
    const dpr = wx.getWindowInfo?.().pixelRatio || 1;
    node.width = Math.round(width * dpr);
    node.height = Math.round(height * dpr);
    const context = node.getContext('2d');
    context.scale(dpr, dpr);
    binding.surface = { context, width, height, theme: resolveSystemTheme() };
    render();
  }).exec();
}

export function surfaceFor(host: Host): Surface | undefined {
  return bindings.get(host)?.surface;
}
