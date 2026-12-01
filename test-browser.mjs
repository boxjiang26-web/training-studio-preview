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

export async function selectRosterStudent(page, studentOrId) {
  const id = typeof studentOrId === 'object' && studentOrId !== null ? studentOrId.id : studentOrId;
  const name = typeof studentOrId === 'object' && studentOrId !== null ? String(studentOrId.name || '') : '';
  if (id === undefined || id === null || id === '') {
    throw new Error('selectRosterStudent: 缺少有效的学员 ID');
  }
  const targetId = String(id);
  const primary = page.getByLabel('当前学员', { exact: true });
  await primary.waitFor();

  const resolution = await primary.evaluate(
    (select, { target, rawName }) => {
      const options = Array.from(select.options);
      const direct = options.find((opt) => opt.value === target);
      if (direct) return { mode: 'direct', value: direct.value };

      const byGroup = options.find((opt) =>
        String(opt.dataset.groupIds || '')
          .split(',')
          .includes(target)
      );
      if (byGroup) return { mode: 'grouped', value: byGroup.value };

      if (rawName) {
        const baseName = rawName.replace(/（[^（）]+测试·(?:晨练|晚练|组外)）$/, '');
        const byBase = options.find((opt) => (opt.textContent || '').trim().startsWith(baseName));
        if (byBase) return { mode: 'grouped', value: byBase.value };
      }

      return {
        mode: 'missing',
        available: options.map((opt) => `${opt.value}:${(opt.textContent || '').trim()}`),
      };
    },
    { target: targetId, rawName: name }
  );

  if (resolution.mode === 'missing') {
    throw new Error(
      `未在学员下拉框找到学员 #${targetId}${name ? ` (${name})` : ''}；当前可选: ${resolution.available.join(', ')}`
    );
  }

  await primary.selectOption(resolution.value);
  if (resolution.mode === 'grouped') {
    const profileSelect = page.getByLabel('训练档案', { exact: true });
    await profileSelect.waitFor();
    await profileSelect.selectOption(targetId);
  }
}
