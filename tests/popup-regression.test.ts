import { act, createElement, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserAPI,
  setBrowserAdapter,
  type BrowserAdapter,
  type RuntimeLike,
} from '@/core/browser';
import { ErrorBoundary } from '@/ui/components/ErrorBoundary';
import { installGlobalErrorFallback, mountApp } from '@/ui/bootstrap';

const globalWithAct = globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean };

/** 明显的人造夹具，仅用于验证敏感串不会被回显。 */
const SECRET_FIXTURE = 'TEST_PLACEHOLDER_PWD_001';
const CONNECT_FAILURE_FIXTURE = 'TEST_PLACEHOLDER_CONNECT_EXCEPTION';

/** 构造最小内存宿主：默认响应状态/设置查询，并允许注入异常通道。 */
function makeAdapter(sendMessageImpl?: RuntimeLike['sendMessage']): BrowserAdapter {
  const defaultSendMessage: RuntimeLike['sendMessage'] = (message, callback) => {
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
  };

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
      sendMessage: sendMessageImpl ?? defaultSendMessage,
      onMessage: { addListener: () => undefined },
      onConnect: { addListener: () => undefined },
      connect: () => null,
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

/** 抛出任意异常的 connect：模拟宿主拒绝长连接的最坏情况。 */
function throwingConnect(): never {
  throw new Error(CONNECT_FAILURE_FIXTURE);
}

describe('popup 白屏根因回归：渲染关键路径与 connect 解耦', () => {
  beforeEach(() => {
    globalWithAct.IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<div id="root"></div>';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('BrowserAPI.connect 同步抛错时 popup 仍挂载并在 DOM 中显示应用内容', async () => {
    // Arrange: 即使门面 connect 本身崩溃（比原始 bug 更极端），也不应影响渲染。
    const connectSpy = vi.spyOn(BrowserAPI, 'connect').mockImplementation(throwingConnect);
    setBrowserAdapter(makeAdapter());

    // Act: 重新求值 popup 入口模块。
    await act(async () => {
      await import('@/ui/popup/main');
    });

    // Assert: 真实挂载而非仅"函数返回 null"——DOM 中有可见应用文案且无兜底页。
    const root = document.getElementById('root');
    expect(root).not.toBeNull();
    expect((root?.innerHTML ?? '').length).toBeGreaterThan(0);
    expect(root?.textContent ?? '').toMatch(/本地密码保险箱|正在检查保险箱状态/);
    expect(document.getElementById('pv-error-fallback')).toBeNull();
    // 证明 effect 确实尝试过保活，异常被隔离而非中断模块求值。
    expect(connectSpy.mock.calls.length).toBeGreaterThan(0);
  });

  it('connect 抛错且消息通道异常时 options 入口仍挂载', async () => {
    const connectSpy = vi.spyOn(BrowserAPI, 'connect').mockImplementation(throwingConnect);
    setBrowserAdapter(
      makeAdapter(() => {
        throw new Error('TEST_PLACEHOLDER_MESSAGE_EXCEPTION');
      }),
    );

    await act(async () => {
      await import('@/ui/options/main');
    });

    const root = document.getElementById('root');
    expect((root?.innerHTML ?? '').length).toBeGreaterThan(0);
    expect(root?.textContent ?? '').toContain('本地密码保险箱 · 设置');
    expect(document.getElementById('pv-error-fallback')).toBeNull();
    expect(connectSpy.mock.calls.length).toBe(0);
  });
});

describe('兜底 UI 的安全性与边界', () => {
  beforeEach(() => {
    globalWithAct.IS_REACT_ACT_ENVIRONMENT = true;
    document.body.innerHTML = '<div id="root"></div>';
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ErrorBoundary 捕获渲染异常：显示可见提示、错误类型与重载按钮，且不回显敏感夹具', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Broken = (): ReactElement => {
      throw new Error(`${SECRET_FIXTURE} 不应出现在页面上`);
    };
    const container = document.createElement('div');
    document.body.appendChild(container);

    await act(async () => {
      createRoot(container).render(
        createElement(ErrorBoundary, { pageName: 'popup', children: createElement(Broken) }),
      );
    });

    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain('popup加载失败');
    expect(container.textContent).toContain('错误类型：Error');
    expect(container.textContent).toContain('重新加载页面');
    expect(container.textContent).not.toContain(SECRET_FIXTURE);

    // 组件自身日志只记录错误名与组件栈，不包含错误 message。
    const ownLogs = consoleSpy.mock.calls.filter((args) =>
      String(args[0] ?? '').includes('页面渲染失败'),
    );
    expect(ownLogs.length).toBeGreaterThan(0);
    expect(JSON.stringify(ownLogs)).not.toContain(SECRET_FIXTURE);
  });

  it('缺少 #root 挂载点时显示固定中文兜底，不输出应用内容', async () => {
    document.body.innerHTML = '';

    await act(async () => {
      mountApp('root', 'popup', createElement('div', null, 'TEST_PLACEHOLDER_SHOULD_NOT_RENDER'));
    });

    const fallback = document.getElementById('pv-error-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.textContent).toContain('找不到popup挂载点');
    expect(fallback?.textContent).not.toContain('TEST_PLACEHOLDER_SHOULD_NOT_RENDER');
  });

  it('同一容器被重复挂载时不显示兜底，应用内容仍然存在', async () => {
    const app = createElement('div', null, 'TEST_PLACEHOLDER_APP_CONTENT');

    await act(async () => {
      mountApp('root', 'popup', app);
    });
    await act(async () => {
      mountApp('root', 'popup', app);
    });

    expect(document.getElementById('pv-error-fallback')).toBeNull();
    expect(document.getElementById('root')?.textContent).toContain('TEST_PLACEHOLDER_APP_CONTENT');
  });

  it('unhandledrejection 在挂载点为空时显示兜底，且不回显 Promise reason', () => {
    document.body.innerHTML = '<div id="root"></div>';
    installGlobalErrorFallback('popup');

    const rejection = new Event('unhandledrejection', { cancelable: true }) as Event & {
      reason: unknown;
    };
    Object.defineProperty(rejection, 'reason', {
      value: new Error(`${SECRET_FIXTURE} 不应出现在页面上`),
    });
    window.dispatchEvent(rejection);

    const fallback = document.getElementById('pv-error-fallback');
    expect(fallback).not.toBeNull();
    expect(fallback?.getAttribute('role')).toBe('alert');
    expect(document.body.textContent).not.toContain(SECRET_FIXTURE);
  });

  it('window error 事件在挂载点为空时同样显示兜底', () => {
    document.body.innerHTML = '<div id="root"></div>';
    installGlobalErrorFallback('popup');

    window.dispatchEvent(
      new ErrorEvent('error', { error: new Error(`${SECRET_FIXTURE} 不应出现在页面上`) }),
    );

    expect(document.getElementById('pv-error-fallback')).not.toBeNull();
    expect(document.body.textContent).not.toContain(SECRET_FIXTURE);
  });
});
