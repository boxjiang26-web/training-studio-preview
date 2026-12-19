import { drawActivityRings } from '../../utils/canvas-charts';
import { animateSurface, attachSurface, detachSurface, finishAnimation, surfaceFor } from '../../utils/chart-surface';

interface Props {
  sessionPct: number;
  setPct: number | null;
}

interface Methods {
  render(animate?: boolean): void;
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
      this.render(true);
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
      attachSurface(this, animate => this.render(animate), () => this.setData({ canvasError: true }));
    },
    render(animate = false) {
      const surface = surfaceFor(this);
      if (!surface) return;
      const { context, width, height, theme } = surface;
      const { sessionPct, setPct } = this.data;
      const duration = animate && (sessionPct || setPct) ? 760 : 0;
      animateSurface(surface, duration, progress => {
        context.clearRect(0, 0, width, height);
        drawActivityRings(context, width, height, {
          theme,
          sessionPct: sessionPct * progress,
          setPct: setPct == null ? undefined : setPct * progress,
        });
      });
    },
  },
});
