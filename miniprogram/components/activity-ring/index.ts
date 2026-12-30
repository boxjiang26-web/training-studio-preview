import { drawActivityRings } from '../../utils/canvas-charts';
import {
  animateSurface, attachSurface, detachSurface, hideSurface, retrySurface, showSurface, surfaceFor,
} from '../../utils/chart-surface';

interface Props {
  sessionPct: number;
  setPct: number | null;
  dualTicks: boolean;
  accentColor: string;
  centerValue: string;
  centerLabel: string;
}

interface Methods {
  onCenterTap(): void;
  render(animate?: boolean): void;
  retryCanvas(): void;
  initCanvas(): void;
}

Component<Props, { canvasError: boolean }, Methods>({
  properties: {
    sessionPct: Number,
    dualTicks: Boolean,
    accentColor: String,
    centerValue: String,
    centerLabel: String,
    setPct: { type: null, value: null },
  },
  data: { canvasError: false },
  observers: {
    'sessionPct, setPct, dualTicks, accentColor, centerValue, centerLabel'() {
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
      hideSurface(this);
    },
    show() {
      showSurface(this);
    },
    resize() {
      this.initCanvas();
    },
  },
  methods: {
    onCenterTap() {
      if (this.data.dualTicks) this.triggerEvent('centertap');
    },
    retryCanvas() {
      this.setData({ canvasError: false }, retrySurface(this, () => this.initCanvas()));
    },
    initCanvas() {
      attachSurface(this, animate => this.render(animate), () => this.setData({ canvasError: true }));
    },
    render(animate = false) {
      const surface = surfaceFor(this);
      if (!surface) return;
      const { context, width, height, theme } = surface;
      const { sessionPct, setPct, dualTicks, accentColor, centerValue, centerLabel } = this.data;
      const duration = animate && (sessionPct || setPct) ? 760 : 0;
      animateSurface(surface, duration, progress => {
        context.clearRect(0, 0, width, height);
        drawActivityRings(context, width, height, {
          theme,
          accent: surface.accent,
          accentColor,
          dualTicks,
          centerValue,
          centerLabel,
          sessionPct: sessionPct * progress,
          setPct: setPct == null ? undefined : setPct * progress,
        });
      });
    },
  },
});
