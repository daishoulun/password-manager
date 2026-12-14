import {
  setBrowserAdapter,
  type AlarmsLike,
  type BrowserAdapter,
  type PortLike,
  type RuntimeLike,
  type StorageAreaLike,
  type TabsLike,
} from '@/core/browser';

type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse?: (response: unknown) => void,
) => boolean | Promise<unknown> | void;

type AlarmListener = (alarm: { name: string }) => void;

/** 内存版宿主环境：storage / runtime.sendMessage / alarms 全部由 JS 对象模拟。 */
export class MockBrowserEnvironment {
  readonly store = new Map<string, unknown>();
  readonly createdAlarms: Array<{ name: string; info: Record<string, unknown> }> = [];
  readonly clearedAlarms: string[] = [];

  private readonly messageListeners: MessageListener[] = [];
  private readonly alarmListeners: AlarmListener[] = [];
  private readonly connectListeners: Array<(port: PortLike) => void> = [];
  private readonly tabRemovedListeners: Array<(tabId: number) => void> = [];

  readonly adapter: BrowserAdapter;

  constructor() {
    const storage: StorageAreaLike = {
      get: (keys, callback) => {
        const result: Record<string, unknown> = {};
        if (typeof keys === 'string') {
          if (this.store.has(keys)) {
            result[keys] = this.store.get(keys);
          }
        } else if (Array.isArray(keys)) {
          for (const key of keys) {
            if (this.store.has(key)) {
              result[key] = this.store.get(key);
            }
          }
        } else if (keys && typeof keys === 'object') {
          for (const [key, fallback] of Object.entries(keys)) {
            result[key] = this.store.has(key) ? this.store.get(key) : fallback;
          }
        }
        callback?.(result);
        return undefined;
      },
      set: (items, callback) => {
        for (const [key, value] of Object.entries(items)) {
          this.store.set(key, value);
        }
        callback?.();
        return undefined;
      },
    };

    const runtime: RuntimeLike = {
      sendMessage: (message, callback) => {
        let called = false;
        const respondOnce = (response: unknown): void => {
          if (!called) {
            called = true;
            callback?.(response);
          }
        };
        for (const listener of [...this.messageListeners]) {
          const result = listener(message, { id: 'mock', tab: { id: 7 } }, respondOnce);
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            void (result as Promise<unknown>).then(respondOnce, () =>
              respondOnce({ ok: false, errorCode: 'UNKNOWN_ERROR' }),
            );
          }
        }
        return undefined;
      },
      onMessage: {
        addListener: (listener) => {
          this.messageListeners.push(listener);
        },
      },
      onConnect: {
        addListener: (listener) => {
          this.connectListeners.push(listener);
        },
      },
      connect: (name = 'mock') => {
        const port: PortLike = {
          name,
          disconnect: () => undefined,
          onDisconnect: { addListener: () => undefined },
        };
        this.connectListeners.forEach((listener) => listener(port));
        return port;
      },
      getURL: (path) => `mock://extension/${path}`,
      getManifest: () => ({ version: '1.0.0' }),
    };

    const alarms: AlarmsLike = {
      create: (name, info, callback) => {
        this.createdAlarms.push({ name, info });
        callback?.();
        return undefined;
      },
      clear: (name, callback) => {
        this.clearedAlarms.push(name);
        callback?.();
        return undefined;
      },
      onAlarm: {
        addListener: (listener) => {
          this.alarmListeners.push(listener);
        },
      },
    };

    const tabs: TabsLike = {
      onRemoved: {
        addListener: (listener) => {
          this.tabRemovedListeners.push(listener);
        },
      },
    };

    this.adapter = {
      storageLocal: storage,
      runtime,
      alarms,
      tabs,
      action: {
        setBadgeText: (_info, callback) => {
          callback?.();
          return undefined;
        },
      },
    };
  }

  /** 触发已注册的定时任务（用于测试自动锁定）。 */
  fireAlarm(name: string): void {
    this.alarmListeners.forEach((listener) => listener({ name }));
  }

  /** 模拟标签页关闭，触发所有 onRemoved 监听。 */
  fireTabRemoved(tabId: number): void {
    this.tabRemovedListeners.forEach((listener) => listener(tabId));
  }

  /** 直接向已注册的消息处理器投递请求并返回响应；senderOverride 可注入 tabId。 */
  async dispatch(message: unknown, senderOverride?: unknown): Promise<unknown> {
    const sender = senderOverride ?? { id: 'mock', tab: { id: 7 } };
    let response: unknown = { ok: false, errorCode: 'UNKNOWN_ERROR' };
    for (const listener of [...this.messageListeners]) {
      const result = await listener(message, sender, (value) => {
        response = value;
      });
      if (result && typeof result === 'object') {
        response = result;
      }
    }
    return response;
  }

  reset(): void {
    this.store.clear();
    this.createdAlarms.length = 0;
    this.clearedAlarms.length = 0;
    this.tabRemovedListeners.length = 0;
  }
}

/** 安装内存宿主环境，返回可用于断言的句柄。 */
export function installBrowserMock(): MockBrowserEnvironment {
  const environment = new MockBrowserEnvironment();
  setBrowserAdapter(environment.adapter);
  return environment;
}

/** 卸载宿主环境。 */
export function uninstallBrowserMock(): void {
  setBrowserAdapter(null);
}
