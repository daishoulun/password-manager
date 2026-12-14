/**
 * 浏览器 API 兼容层。
 * 本文件是全项目唯一允许直接访问扩展宿主 API（chrome.* / browser.*）的模块；
 * 其它模块一律通过 BrowserAPI 调用，从而统一 Promise 语义并支持测试注入。
 */

export interface StorageAreaLike {
  get(
    keys: string | string[] | Record<string, unknown>,
    callback?: (items: Record<string, unknown>) => void,
  ): unknown;
  set(items: Record<string, unknown>, callback?: () => void): unknown;
}

export interface PortLike {
  name: string;
  disconnect(): void;
  onDisconnect: {
    addListener(listener: (port: PortLike) => void): void;
  };
}

export interface RuntimeLike {
  lastError?: { message?: string } | undefined;
  sendMessage(message: unknown, callback?: (response: unknown) => void): unknown;
  onMessage: {
    addListener(
      listener: (
        message: unknown,
        sender: unknown,
        sendResponse?: (response: unknown) => void,
      ) => boolean | Promise<unknown> | void,
    ): void;
  };
  onConnect?: {
    addListener(listener: (port: PortLike) => void): void;
  };
  connect?(name?: string): PortLike | null;
  getURL(path: string): string;
  getManifest(): unknown;
}

export interface AlarmsLike {
  create(name: string, info: Record<string, unknown>, callback?: () => void): unknown;
  clear(name: string, callback?: () => void): unknown;
  onAlarm: {
    addListener(listener: (alarm: { name: string }) => void): void;
  };
}

export interface ActionLike {
  setBadgeText?(info: Record<string, unknown>, callback?: () => void): unknown;
}

/** 标签页关闭通知；不需要额外权限，宿主不支持时自动降级。 */
export interface TabsLike {
  onRemoved?: {
    addListener(listener: (tabId: number) => void): void;
  };
}

/** 可注入的宿主适配接口：真实环境与内存测试环境都实现它。 */
export interface BrowserAdapter {
  storageLocal: StorageAreaLike;
  runtime: RuntimeLike;
  alarms: AlarmsLike;
  action?: ActionLike | null;
  tabs?: TabsLike | null;
}

interface HostGlobal {
  chrome?: {
    storage?: { local?: StorageAreaLike };
    runtime?: RuntimeLike;
    alarms?: AlarmsLike;
    action?: ActionLike;
    tabs?: TabsLike;
  };
  browser?: {
    storage?: { local?: StorageAreaLike };
    runtime?: RuntimeLike;
    alarms?: AlarmsLike;
    action?: ActionLike;
    tabs?: TabsLike;
  };
  navigator?: { userAgent?: string };
}

function detectAdapter(): BrowserAdapter | null {
  const host = globalThis as unknown as HostGlobal;
  const root = host.browser ?? host.chrome;
  if (!root || !root.storage?.local || !root.runtime) {
    return null;
  }
  const noopAlarms: AlarmsLike = {
    create: () => undefined,
    clear: () => undefined,
    onAlarm: { addListener: () => undefined },
  };
  return {
    storageLocal: root.storage.local,
    runtime: root.runtime,
    alarms: root.alarms ?? noopAlarms,
    action: root.action ?? null,
    tabs: root.tabs ?? null,
  };
}

let adapter: BrowserAdapter | null = detectAdapter();
let adapterOverridden = false;

/** 安装宿主适配层；测试环境通过它在无扩展容器时注入内存实现。 */
export function setBrowserAdapter(next: BrowserAdapter | null): void {
  adapter = next;
  adapterOverridden = true;
}

/**
 * 延迟解析适配器：模块首次求值时宿主 API 可能尚未就绪（例如扩展页面早期脚本执行）。
 * 显式注入过适配层（包括注入 null）的测试环境不受影响。
 */
function resolveAdapter(): BrowserAdapter | null {
  if (adapter) {
    return adapter;
  }
  if (adapterOverridden) {
    return null;
  }
  const detected = detectAdapter();
  if (detected) {
    adapter = detected;
  }
  return detected;
}

function requireAdapter(): BrowserAdapter {
  const current = resolveAdapter();
  if (!current) {
    throw new Error('当前环境未提供浏览器扩展 API。');
  }
  return current;
}

function lastHostError(): Error | null {
  const host = globalThis as unknown as HostGlobal;
  const lastError = host.chrome?.runtime?.lastError;
  if (!lastError) {
    return null;
  }
  return lastError instanceof Error ? lastError : new Error(lastError.message ?? '宿主 API 调用失败');
}

/**
 * 同时兼容回调式与 Promise 式宿主 API。
 * 回调由各平台自行触发；若返回值是 Promise 则以 Promise 结果为准。
 */
function invoke<T>(execute: (callback: (value: T) => void) => unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (value: T, error?: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      } else {
        resolve(value);
      }
    };

    try {
      const result = execute((value: T) => {
        finish(value, lastHostError() ?? undefined);
      });
      if (result && typeof (result as Promise<T>).then === 'function') {
        (result as Promise<T>).then(
          (value) => finish(value),
          (error) => finish(undefined as T, error),
        );
      }
    } catch (error) {
      finish(undefined as T, error);
    }
  });
}

/** 统一的宿主 API 门面。 */
export const BrowserAPI = {
  async storageGet<T>(key: string): Promise<T | undefined> {
    const items = await invoke<Record<string, unknown>>((callback) =>
      requireAdapter().storageLocal.get(key, callback),
    );
    return items && typeof items === 'object' ? (items[key] as T | undefined) : undefined;
  },

  async storageGetAll(): Promise<Record<string, unknown>> {
    const items = await invoke<Record<string, unknown>>((callback) =>
      requireAdapter().storageLocal.get({}, callback),
    );
    return items && typeof items === 'object' ? items : {};
  },

  async storageSet(values: Record<string, unknown>): Promise<void> {
    await invoke<void>((callback) => requireAdapter().storageLocal.set(values, callback));
  },

  sendMessage<T = unknown>(message: unknown): Promise<T> {
    return invoke<T>((callback) =>
      requireAdapter().runtime.sendMessage(message, callback as (response: unknown) => void));
  },

  /**
   * 注册消息监听。回调式宿主用 sendResponse 回复；Promise 式宿主直接消费返回的 Promise。
   */
  onMessage(handler: (message: unknown, sender: unknown) => Promise<unknown> | unknown): void {
    requireAdapter().runtime.onMessage.addListener((message, sender, sendResponse) => {
      let response: Promise<unknown>;
      try {
        response = Promise.resolve(handler(message, sender));
      } catch {
        response = Promise.resolve({ ok: false, errorCode: 'UNKNOWN_ERROR' });
      }
      if (typeof sendResponse === 'function') {
        response.then(
          (value) => sendResponse(value),
          () => sendResponse({ ok: false, errorCode: 'UNKNOWN_ERROR' }),
        );
        return true;
      }
      return response;
    });
  },

  onConnect(handler: (port: PortLike) => void): void {
    requireAdapter().runtime.onConnect?.addListener(handler);
  },

  /**
   * 可选能力：标签页关闭时清理该 tab 的暂存项。
   * 宿主不支持时静默降级到 TTL 清理，绝不抛错。
   */
  tabsOnRemoved(handler: (tabId: number) => void): void {
    const current = resolveAdapter();
    current?.tabs?.onRemoved?.addListener?.(handler);
  },

  /**
   * 可选的长连接：宿主不支持、端口被拒绝或扩展重载时一律降级为 null。
   * 该方法绝不能抛错——它曾在 popup 模块顶层调用并导致整页白屏。
   */
  connect(name: string): PortLike | null {
    const current = resolveAdapter();
    if (!current?.runtime.connect) {
      return null;
    }
    try {
      return current.runtime.connect(name) ?? null;
    } catch {
      return null;
    }
  },

  alarmsCreate(name: string, info: Record<string, unknown>): Promise<void> {
    return invoke<void>((callback) => requireAdapter().alarms.create(name, info, callback));
  },

  alarmsClear(name: string): Promise<void> {
    return invoke<void>((callback) => requireAdapter().alarms.clear(name, callback));
  },

  alarmsOnAlarm(handler: (alarm: { name: string }) => void): void {
    requireAdapter().alarms.onAlarm.addListener(handler);
  },

  setBadgeText(text: string): void {
    const action = requireAdapter().action;
    if (action?.setBadgeText) {
      void invoke<void>((callback) => action.setBadgeText?.({ text }, callback));
    }
  },

  getURL(path: string): string {
    return requireAdapter().runtime.getURL(path);
  },

  getManifest(): unknown {
    return requireAdapter().runtime.getManifest();
  },

  getPlatform(): string {
    const host = globalThis as unknown as HostGlobal;
    const userAgent = host.navigator?.userAgent ?? '';
    if (/firefox/i.test(userAgent)) {
      return 'firefox';
    }
    if (/edg\//i.test(userAgent)) {
      return 'edge';
    }
    return 'chrome';
  },
};
