import { drawRadarChart } from '../../utils/canvas-charts';
import { attachSurface, detachSurface, surfaceFor } from '../../utils/chart-surface';
import type { SynthesisRadarAxis } from '../../utils/types';

interface Props {
  axes: SynthesisRadarAxis[];
}

interface Data {
  canvasError: boolean;
}

interface Methods {
  retryCanvas(): void;
  initCanvas(): void;
  render(): void;
}

Component<Props, Data, Methods>({
  properties: {
    axes: { type: Array, value: [] },
  },
  data: { canvasError: false },
  observers: {
    axes() {
      this.render();
    },
  },
  lifetimes: {
    ready() {
      this.initCanvas();
    },
    detached() {
      detachSurface(this);
    },
  },
  pageLifetimes: {
    resize() {
      this.initCanvas();
    },
  },
  methods: {
    retryCanvas() {
      this.setData({ canvasError: false }, () => this.initCanvas());
    },
    initCanvas() {
      attachSurface(this, () => this.render(), () => this.setData({ canvasError: true }));
    },
    render() {
      const surface = surfaceFor(this);
      if (!surface) return;
      drawRadarChart(surface.context, surface.width, surface.height, this.data.axes ?? [], surface.theme);
    },
  },
});
