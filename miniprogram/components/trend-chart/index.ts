import { drawBarChart, drawLineChart, hitTestChartIndex } from '../../utils/canvas-charts';
import type { Accent, ChartGeometry, ChartOptions } from '../../utils/canvas-charts';
import type { TrendPoint } from '../../utils/types';
import { animateSurface, attachSurface, detachSurface, finishAnimation, surfaceFor } from '../../utils/chart-surface';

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
  render(index?: number, animate?: boolean): void;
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
      this.render(-1, true);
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
    hide() {
      finishAnimation(this);
    },
    resize() {
      this.initCanvas();
    },
  },
  methods: {
    retryCanvas() {
      this.setData({ canvasError: false }, () => this.initCanvas());
    },
    initCanvas() {
      attachSurface(this, animate => this.render(this.data.activeIndex, animate), () => {
        this.setData({ canvasError: true });
      });
    },
    render(index = -1, animate = false) {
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
      const duration = animate && points.length ? 560 : 0;
      animateSurface(surface, duration, progress => {
        geometry.set(this, draw(context, width, height, options, progress));
      });
      this.setData({
        activeIndex,
        activeDay: current?.day ?? '',
        activeReadout: current ? current.value + (unit ? ' ' + unit : '') : '',
      });
    },
    scrub(event) {
      finishAnimation(this);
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
