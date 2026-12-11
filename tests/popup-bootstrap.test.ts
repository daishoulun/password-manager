import { createElement, type ReactElement } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserAPI,
  setBrowserAdapter,
  type BrowserAdapter,
  type PortLike,
  type RuntimeLike,
} from '@/core/browser';
import { ErrorBoundary } from '@/ui/components/ErrorBoundary';

const globalWithAct = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };

/** 构造仅用于测试的宿主适配层：显式抛错用于验证渲染关键路径的隔离。 */
function makeAdapter(connectImpl: RuntimeLike['connect']): BrowserAdapter {
  return {
    storageLocal: {
      get: (_keys, callback) => {
        callback?.({});
        return undefined;
      },
      set: (_values, callback) => {
        callback?.();
        return undefined;
      },
    },
    runtime: {
      sendMessage: (message, callback) => {
        const body = message as { type?: string };
        const response =
          body.type === 'GET_SETTINGS'
            ? {
                ok: true,
                data: {
                  settings: {
                    autoLockMinutes: 5,
                    domainMatch: 'exact',
                    autoFillEnabled: false,
                    clipboardClearSeconds: 30,
                    theme: 'system',
                  },
                },
              }
            : { ok: true, data: { initialized: false, unlocked: false } };
        callback?.(response);
        return undefined;
      },
      onMessage: { addListener: () => undefined },
      onConnect: { addListener: () => undefined },
      connect: connectImpl,
      getURL: (path) => `extension://test/${path}`,
      getManifest: () => ({}),
    },
    alarms: {
      create: (_name, _info, callback) => {
        callback?.();
        return undefined;
      },
      clear: (_name, callback) => {
        callback?.();
        return undefined;
      },
      onAlarm: { addListener: () => undefined },
    },
    action: null,
  };
}

function throwingConnect(): PortLike | null {
  throw new Error('TEST_PLACEHOLDER_CONNECT_ERROR');
}

describe('popup / options 启动兜底', () => {
  beforeEach(() => {
    globalWithAct.IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<div id="root"></div>';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('长连接失败不会阻断 popup 渲染', async () => {
    setBrowserAdapter(makeAdapter(throwingConnect));

    await act(async () => {
      await import('@/ui/popup/main');
    });

    const root = document.getElementById('root');
    expect(root).not.toBeNull();
    expect((root?.innerHTML ?? '').length).toBeGreaterThan(0);
    expect(document.getElementById('pv-error-fallback')).toBeNull();
  });

  it('BrowserAPI.connect 在宿主缺失或拒绝连接时返回 null', () => {
    setBrowserAdapter(makeAdapter(throwingConnect));
    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();

    setBrowserAdapter(null);
    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();
  });

  it('ErrorBoundary 显示可读兜底且不回显异常消息', async () => {
    const Broken = (): ReactElement => {
      throw new Error('TEST_PLACEHOLDER_PWD_001');
    };
    const container = document.createElement('div');
    document.body.appendChild(container);

    await act(async () => {
      createRoot(container).render(
        createElement(ErrorBoundary, { pageName: 'popup', children: createElement(Broken) }),
      );
    });

    expect(container.textContent).toContain('popup加载失败');
    expect(container.textContent).toContain('错误类型：Error');
    expect(container.textContent).not.toContain('TEST_PLACEHOLDER_PWD_001');
  });

  it('options 入口在宿主消息异常时仍能挂载', async () => {
    const adapter = makeAdapter(() => null);
    adapter.runtime.sendMessage = (_message, _callback) => undefined;
    setBrowserAdapter(adapter);

    await act(async () => {
      await import('@/ui/options/main');
    });

    expect((document.getElementById('root')?.innerHTML ?? '').length).toBeGreaterThan(0);
  });
});
