import { drawBarChart, drawLineChart, hitTestChartIndex } from '../../utils/canvas-charts';
import type { Accent, ChartGeometry, ChartOptions } from '../../utils/canvas-charts';
import type { TrendPoint } from '../../utils/types';
import { attachSurface, detachSurface, surfaceFor } from '../../utils/chart-surface';

interface Props {
  points: TrendPoint[];
  kind: 'bar' | 'line';
  accent: Accent;
  unit: string;
  domainMin: number | null;
  domainMax: number | null;
}

interface Readout {
  canvasError: boolean;
  activeIndex: number;
  activeDay: string;
  activeReadout: string;
}

interface Methods {
  retryCanvas(): void;
  initCanvas(): void;
  render(index?: number): void;
  scrub(event: WechatMiniprogram.Touch): void;
  endScrub(): void;
}

const geometry = new WeakMap<object, ChartGeometry>();

Component<Props, Readout, Methods>({
  properties: {
    points: { type: Array, value: [] },
    kind: { type: String, value: 'line' },
    accent: { type: String, value: 'strength' },
    unit: String,
    domainMin: { type: null, value: null },
    domainMax: { type: null, value: null },
  },
  data: { canvasError: false, activeDay: '', activeReadout: '', activeIndex: -1 },
  observers: {
    'points, kind, accent, unit, domainMin, domainMax'() {
      this.render();
    },
  },
  lifetimes: {
    ready() {
      this.initCanvas();
    },
    detached() {
      geometry.delete(this);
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
      attachSurface(this, () => this.render(this.data.activeIndex), () => this.setData({ canvasError: true }));
    },
    render(index = -1) {
      const surface = surfaceFor(this);
      if (!surface) return;
      const { context, width, height, theme } = surface;
      const { points, accent, unit, kind, domainMin, domainMax } = this.data;
      const activeIndex = points[index] ? index : points.length - 1;
      const current = points[activeIndex];
      const options: ChartOptions = {
        points, theme, accent, activeIndex,
        domainMin: domainMin ?? undefined,
        domainMax: domainMax ?? undefined,
      };
      const draw = kind === 'bar' ? drawBarChart : drawLineChart;
      geometry.set(this, draw(context, width, height, options));
      this.setData({
        activeIndex,
        activeDay: current?.day ?? '',
        activeReadout: current ? current.value + (unit ? ' ' + unit : '') : '',
      });
    },
    scrub(event) {
      const chart = geometry.get(this);
      const touch = event.touches[0];
      if (!chart || !touch) return;
      const index = hitTestChartIndex(touch.x, chart);
      if (index !== this.data.activeIndex) this.render(index);
    },
    endScrub() {
      if (this.data.activeIndex !== this.data.points.length - 1) this.render();
    },
  },
});
