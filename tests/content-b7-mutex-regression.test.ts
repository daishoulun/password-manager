import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackgroundController } from '@/background';
import { BrowserAPI } from '@/core/browser';
import { MESSAGE_TYPES, PENDING_MESSAGE_TYPES } from '@/core/constants';
import { normalizeHost, registrableDomain } from '@/core/domain';
import { requestVault } from '@/core/messages';
import { ContentController } from '@/content';
import { installBrowserMock, uninstallBrowserMock } from './__mocks__/browser';

const MASTER_PASSWORD = 'TEST_PLACEHOLDER_MASTER_B7';
const SITE_PASSWORD = 'TEST_PLACEHOLDER_PWD_B7';

function markVisible(element: HTMLElement): void {
  element.getBoundingClientRect = (): DOMRect =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 24,
      width: 200,
      height: 24,
      toJSON: () => ({}),
    }) as DOMRect;
}

/** 统计 Shadow DOM 中真实可见的面板数量（FillOverlay 与 SaveOverlay 均计入）。 */
function visiblePanels(): number {
  let count = 0;
  for (const host of Array.from(document.querySelectorAll('[data-pv-overlay]'))) {
    const panel = (host as HTMLElement).shadowRoot?.querySelector<HTMLDivElement>('.pv-panel');
    if (panel && !panel.hidden) {
      count += 1;
    }
  }
  return count;
}

describe('B7 互斥竞态回归：晚到的填充候选不得与保存浮层同时可见', () => {
  afterEach(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    uninstallBrowserMock();
    document.body.innerHTML = '';
  });

  it('MATCH_ENTRIES 延迟返回时，保存浮层出现后填充面板保持隐藏', async () => {
    installBrowserMock();
    const background = new BackgroundController();
    let releaseMatch: (() => void) | null = null;
    const matchGate = new Promise<void>((resolve) => {
      releaseMatch = resolve;
    });
    let gateMatch = false;

    BrowserAPI.onMessage((message, sender) => {
      const type = (message as { type?: string }).type;
      if (gateMatch && type === MESSAGE_TYPES.MATCH_ENTRIES) {
        return matchGate.then(() => background.onMessage(message, sender));
      }
      return background.onMessage(message, sender);
    });

    await background.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
    const href = window.location.href;
    const host = normalizeHost(href, true);
    const staged = await requestVault(PENDING_MESSAGE_TYPES.STAGE, {
      url: href,
      domain: host,
      registrable: registrableDomain(host) || host,
      siteName: 'Example Login',
      username: 'alice',
      password: SITE_PASSWORD,
      maskedLength: SITE_PASSWORD.length,
      mode: 'create',
    });
    expect(staged.status).toBe('staged');

    document.body.innerHTML = '';
    const form = document.createElement('form');
    const username = document.createElement('input');
    username.type = 'text';
    username.name = 'username';
    const password = document.createElement('input');
    password.type = 'password';
    password.name = 'password';
    form.append(username, password);
    document.body.appendChild(form);
    markVisible(username);
    markVisible(password);

    // 新页启动：QUERY 立即命中并弹保存浮层；填充候选的 MATCH_ENTRIES 故意晚到。
    gateMatch = true;
    new ContentController().start();
    await vi.waitFor(() => expect(document.querySelector('pv-save-overlay')).not.toBeNull());
    expect(visiblePanels()).toBe(1);

    (releaseMatch as unknown as () => void)();
    await vi.waitFor(() => {
      const fillPanel = document
        .querySelector('pv-vault-overlay')
        ?.shadowRoot?.querySelector<HTMLDivElement>('.pv-panel');
      expect(fillPanel?.hidden ?? true).toBe(true);
    });
    expect(visiblePanels()).toBe(1);
    expect(document.body.innerHTML).not.toContain(SITE_PASSWORD);
  });
});
