import { useEffect } from 'react';
import { BrowserAPI, type PortLike } from '@/core/browser';
import { KEEP_ALIVE_PORT } from '@/core/constants';

/**
 * 在组件挂载后建立 MV3 长连接，卸载时断开。
 * 保活失败只影响 Service Worker 的存活时间，不得阻断 UI 渲染；
 * 因此这里完全吞掉连接/断开异常，且连接逻辑不再位于模块顶层。
 */
export function useKeepAlive(enabled: boolean = true): void {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    let port: PortLike | null = null;
    try {
      port = BrowserAPI.connect(KEEP_ALIVE_PORT);
    } catch {
      port = null;
    }
    return () => {
      try {
        port?.disconnect();
      } catch {
        // 扩展重载后端口可能已失效，忽略即可。
      }
    };
  }, [enabled]);
}
