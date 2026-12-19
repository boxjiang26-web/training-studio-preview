import { drawActivityRings } from '../../utils/canvas-charts';
import { attachSurface, detachSurface, surfaceFor } from '../../utils/chart-surface';

interface Props {
  sessionPct: number;
  setPct: number | null;
}

interface Methods {
  render(): void;
  retryCanvas(): void;
  initCanvas(): void;
}

Component<Props, { canvasError: boolean }, Methods>({
  properties: {
    sessionPct: Number,
    setPct: { type: null, value: null },
  },
  data: { canvasError: false },
  observers: {
    'sessionPct, setPct'() {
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
      const { context, width, height, theme } = surface;
      context.clearRect(0, 0, width, height);
      drawActivityRings(context, width, height, {
        theme,
        sessionPct: this.data.sessionPct,
        setPct: this.data.setPct ?? undefined,
      });
    },
  },
});
