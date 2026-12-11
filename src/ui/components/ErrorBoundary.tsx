import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  /** 页面名称，仅用于展示可读的中文提示。 */
  pageName: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

const FALLBACK_STYLE = {
  boxSizing: 'border-box',
  width: '100%',
  minHeight: 120,
  padding: 16,
  background: '#ffffff',
  color: '#1b2430',
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif",
  fontSize: 13,
  lineHeight: 1.6,
} as const;

const TITLE_STYLE = { margin: '0 0 8px', fontSize: 16, fontWeight: 700 } as const;
const TEXT_STYLE = { margin: '0 0 8px' } as const;
const BUTTON_STYLE = {
  marginTop: 8,
  padding: '6px 12px',
  border: '1px solid #1565c0',
  borderRadius: 6,
  background: '#ffffff',
  color: '#1565c0',
  cursor: 'pointer',
  fontSize: 13,
} as const;

/**
 * 页面级 React 错误边界。
 * 渲染阶段抛出的异常在这里被截获并转换为可见提示，避免用户只看到空白页面。
 * 出于安全考虑，不展示异常消息本身（可能含有用户输入），仅展示错误类型。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 只记录错误类型与组件栈，绝不记录错误 message / 用户输入。
    console.error('[本地密码保险箱] 页面渲染失败', error.name, info.componentStack ?? '');
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    return (
      <div role="alert" style={FALLBACK_STYLE}>
        <h1 style={TITLE_STYLE}>{this.props.pageName}加载失败</h1>
        <p style={TEXT_STYLE}>页面遇到异常，未能正常显示。请重新打开；若反复出现，请在扩展详情页点击「重新加载」。</p>
        <p style={TEXT_STYLE}>错误类型：{error.name}</p>
        <button
          type="button"
          style={BUTTON_STYLE}
          onClick={(): void => window.location.reload()}
        >
          重新加载页面
        </button>
      </div>
    );
  }
}
