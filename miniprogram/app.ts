import { readCode } from './utils/navigation';
import type { StudioApp } from './utils/navigation';

App<StudioApp & { onShow(options: WechatMiniprogram.LaunchOptions): void }>({
  scanCode: '',
  jumpDay: '',
  completion: null,
  preferStudent: false,
  onShow({ query }) {
    const code = readCode(query);
    if (!code) return;
    this.scanCode = code;
    if (getCurrentPages().length) {
      wx.reLaunch({ url: '/pages/login/index?code=' + code });
    }
  },
});
