import { bindCode, logout, wechatLogin } from '../../utils/api';
import { getApiBaseUrl, setApiBaseUrl } from '../../utils/config';
import { errorText } from '../../utils/format';
import { readCode, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';
import { getSession } from '../../utils/storage';

function loginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    wx.login({
      success: result => resolve(result.code),
      fail: () => reject(new Error('微信登录失败，请重试')),
    });
  });
}

Page({
  data: {
    signedIn: false,
    hasGym: false,
    busy: false,
    dev: false,
    base: '',
    tag: '',
    code: '',
    name: '',
    error: '',
  },

  onLoad(query: WechatMiniprogram.Query) {
    const app = getApp<StudioApp>();
    const code = readCode(query) || app.scanCode;
    app.scanCode = '';
    const session = getSession();
    this.setData({
      code,
      base: getApiBaseUrl(),
      signedIn: Boolean(session),
      hasGym: Boolean(session?.activeMembership),
    });
    if (!session && (query.auto || code)) void this.signIn(false);
  },

  toggleDev() {
    this.setData({ dev: !this.data.dev });
  },

  edit(event: WechatMiniprogram.Input<{ key: 'base' | 'tag' | 'code' | 'name' }>) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  wechat() {
    void this.signIn(false);
  },

  development() {
    void this.signIn(true);
  },

  async signIn(dev: boolean) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      const tag = this.data.tag.trim().replace(/^dev:/, '');
      if (dev && !tag) throw new Error('请输入开发账号标识');
      if (this.data.dev) setApiBaseUrl(this.data.base);
      const code = dev ? 'dev:' + tag : await loginCode();
      const session = await wechatLogin(code);
      this.setData({ signedIn: true, hasGym: Boolean(session.activeMembership) });
      if (session.activeMembership && !this.data.code) showToday();
    } catch (error) {
      this.setData({ error: errorText(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async bind() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await bindCode(this.data.code, this.data.name);
      showToday();
    } catch (error) {
      this.setData({ error: errorText(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  async signOut() {
    this.setData({ busy: true });
    try {
      await logout();
      this.setData({ signedIn: false, hasGym: false, error: '' });
    } catch (error) {
      this.setData({ error: errorText(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  showToday,
});
