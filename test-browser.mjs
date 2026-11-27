import { chromium } from '@playwright/test';

let cachedChannel = null;
let resolved = false;

export async function launchTestBrowser(options = {}) {
  const headless = options.headless ?? true;
  const requested = process.env.STUDIO_BROWSER_CHANNEL?.trim();

  if (requested) {
    return chromium.launch({
      ...options,
      headless,
      ...(requested === 'bundled' ? {} : { channel: requested }),
    });
  }

  if (resolved) {
    return chromium.launch({
      ...options,
      headless,
      ...(cachedChannel ? { channel: cachedChannel } : {}),
    });
  }

  const candidates = ['chrome', 'msedge', null];
  let lastError = null;

  for (const channel of candidates) {
    try {
      const browser = await chromium.launch({
        ...options,
        headless,
        ...(channel ? { channel } : {}),
      });
      cachedChannel = channel;
      resolved = true;
      return browser;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error('No Chromium/Chrome/Edge browser available for Playwright');
}
