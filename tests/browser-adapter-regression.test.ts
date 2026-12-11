import { afterEach, describe, expect, it } from 'vitest';
import {
  BrowserAPI,
  setBrowserAdapter,
  type BrowserAdapter,
  type PortLike,
  type RuntimeLike,
} from '@/core/browser';

/** 最小宿主全局声明：只描述本文件需要探测的字段。 */
interface HostGlobal {
  chrome?: {
    storage?: {
      local?: {
        get(keys: unknown, callback?: (items: Record<string, unknown>) => void): unknown;
        set(items: Record<string, unknown>, callback?: () => void): unknown;
      };
    };
    runtime?: {
      connect?(name?: string): PortLike | null;
    };
  };
  browser?: unknown;
}

const host = globalThis as unknown as HostGlobal;
const VALUE_FIXTURE = 'TEST_PLACEHOLDER_VALUE_001';

/** 构造带指定 connect 行为的宿主全局，满足 detectAdapter 的最低要求。 */
function installHost(connect: (name?: string) => PortLike | null): void {
  host.chrome = {
    storage: {
      local: {
        get: (keys, callback) => {
          const key = typeof keys === 'string' ? keys : '';
          callback?.({ [key]: VALUE_FIXTURE });
          return undefined;
        },
        set: (_items, callback) => {
          callback?.();
          return undefined;
        },
      },
    },
    runtime: { connect },
  };
}

function makePort(): PortLike {
  return {
    name: 'pv-keep-alive',
    disconnect: () => undefined,
    onDisconnect: { addListener: () => undefined },
  };
}

/**
 * 构造显式注入的适配器。resolveAdapter 会缓存首次探测结果，
 * 因此模拟"宿主 connect 行为变化"必须通过显式注入而不是改写全局对象。
 */
function adapterWithConnect(connect?: RuntimeLike['connect']): BrowserAdapter {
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
      sendMessage: (_message, callback) => {
        callback?.(undefined);
        return undefined;
      },
      onMessage: { addListener: () => undefined },
      connect,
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

describe('延迟适配器探测的行为回归', () => {
  afterEach(() => {
    delete host.chrome;
    delete host.browser;
  });

  it('宿主未就绪且未注入适配器时：存储 API 以 Promise 拒绝降级，connect 返回 null', async () => {
    // 该用例必须先执行：一旦显式 setBrowserAdapter，模块进入 override 模式不可回退。
    await expect(BrowserAPI.storageGet<string>('pv.key')).rejects.toThrow(
      '当前环境未提供浏览器扩展 API。',
    );
    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();
  });

  it('宿主 API 延迟出现后自动探测生效：存储读取与长连接恢复正常', async () => {
    const port = makePort();
    installHost(() => port);

    await expect(BrowserAPI.storageGet<string>('pv.key')).resolves.toBe(VALUE_FIXTURE);
    expect(BrowserAPI.connect('pv-keep-alive')).toBe(port);
  });

  it('宿主 runtime.connect 抛错时：connect 返回 null，异常不冒泡', () => {
    setBrowserAdapter(
      adapterWithConnect(() => {
        throw new Error('TEST_PLACEHOLDER_CONNECT_EXCEPTION');
      }),
    );

    expect(() => BrowserAPI.connect('pv-keep-alive')).not.toThrow();
    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();
  });

  it('宿主不提供 connect 时：connect 返回 null 而不是抛错', () => {
    setBrowserAdapter(adapterWithConnect(undefined));

    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();
  });

  it('显式 setBrowserAdapter(null) 后不再自动探测宿主（测试隔离语义保持不变）', async () => {
    setBrowserAdapter(null);
    installHost(() => makePort());

    await expect(BrowserAPI.storageGet<string>('pv.key')).rejects.toThrow(
      '当前环境未提供浏览器扩展 API。',
    );
    expect(BrowserAPI.connect('pv-keep-alive')).toBeNull();
  });
});
