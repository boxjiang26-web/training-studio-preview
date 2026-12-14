import { drawActivityRings } from '../../utils/canvas-charts';
import { attachSurface, detachSurface, surfaceFor } from '../../utils/chart-surface';

interface Props {
  sessionPct: number;
  setPct: number | null;
}

Component<Props, object, { render(): void }>({
  properties: {
    sessionPct: Number,
    setPct: { type: null, value: null },
  },
  data: {},
  observers: {
    'sessionPct, setPct'() {
      this.render();
    },
  },
  lifetimes: {
    ready() {
      attachSurface(this, () => this.render());
    },
    detached() {
      detachSurface(this);
    },
  },
  pageLifetimes: {
    resize() {
      attachSurface(this, () => this.render());
    },
  },
  methods: {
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
