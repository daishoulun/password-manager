import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';

const FALLBACK_ID = 'pv-error-fallback';

const FALLBACK_CSS = [
  'box-sizing: border-box',
  'width: 100%',
  'min-height: 120px',
  'padding: 16px',
  'background: #ffffff',
  'color: #1b2430',
  'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
  'font-size: 13px',
  'line-height: 1.6',
].join(';');

const TITLE_CSS = 'margin: 0 0 8px; font-size: 16px; font-weight: 700';
const TEXT_CSS = 'margin: 0 0 8px';

/** 错误兜底只展示固定文案与错误类型，绝不输出错误 message（可能含用户输入）。 */
function errorType(error: unknown): string {
  return error instanceof Error ? error.name : '未知错误';
}

function showFallback(pageName: string, title: string, error?: unknown): void {
  try {
    if (document.getElementById(FALLBACK_ID)) {
      return;
    }
    const box = document.createElement('div');
    box.id = FALLBACK_ID;
    box.setAttribute('role', 'alert');
    box.style.cssText = FALLBACK_CSS;

    const heading = document.createElement('h1');
    heading.style.cssText = TITLE_CSS;
    heading.textContent = title;

    const detail = document.createElement('p');
    detail.style.cssText = TEXT_CSS;
    detail.textContent = `${pageName}未能正常显示。请重新打开；若反复出现，请在扩展详情页点击「重新加载」。`;

    const type = document.createElement('p');
    type.style.cssText = TEXT_CSS;
    type.textContent = `错误类型：${errorType(error)}`;

    const reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = '重新加载页面';
    reload.addEventListener('click', () => window.location.reload());

    box.append(heading, detail, type, reload);
    (document.body ?? document.documentElement).appendChild(box);
  } catch {
    // 兜底本身失败时不再抛错，避免二次异常覆盖原始问题。
  }
}

function mountRootIsEmpty(): boolean {
  const root = document.getElementById('root');
  return !root || root.childElementCount === 0;
}

/**
 * 安装页面级全局兜底：仅在挂载点仍为空时显示提示，避免覆盖已经渲染成功的界面。
 * 该监听器不输出任何错误 message，防止敏感数据进入控制台。
 */
export function installGlobalErrorFallback(pageName: string): void {
  window.addEventListener('error', (event: ErrorEvent) => {
    if (mountRootIsEmpty()) {
      showFallback(pageName, `${pageName}脚本加载失败`, event.error);
    }
  });
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    if (mountRootIsEmpty()) {
      showFallback(pageName, `${pageName}初始化失败`, event.reason);
    }
  });
}

/** 统一的 UI 挂载入口：找不到容器或同步渲染异常时显示可见兜底，而不是白屏。 */
export function mountApp(containerId: string, pageName: string, app: ReactElement): void {
  const container = document.getElementById(containerId);
  if (!container) {
    showFallback(pageName, `找不到${pageName}挂载点`);
    return;
  }
  try {
    createRoot(container).render(<ErrorBoundary pageName={pageName}>{app}</ErrorBoundary>);
  } catch (error) {
    showFallback(pageName, `${pageName}加载失败`, error);
  }
}
