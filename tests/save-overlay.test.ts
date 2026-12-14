import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveOverlay, type SaveOverlayHandlers } from '@/content/overlay';
import { MASK_CHAR, SAVE_PROMPT_AUTO_DISMISS_MS, type SavePromptView } from '@/content/save-fields';

const PLACEHOLDER_PASSWORD = 'TEST_PLACEHOLDER_PWD_001';

function createAnchor(): HTMLInputElement {
  document.body.innerHTML = '';
  const input = document.createElement('input');
  input.type = 'password';
  input.getBoundingClientRect = (): DOMRect =>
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
  document.body.appendChild(input);
  return input;
}

function createHandlers(): SaveOverlayHandlers & {
  save: ReturnType<typeof vi.fn>;
  ignore: ReturnType<typeof vi.fn>;
  dismiss: ReturnType<typeof vi.fn>;
} {
  const save = vi.fn();
  const ignore = vi.fn();
  const dismiss = vi.fn();
  return { save, ignore, dismiss, onSave: save, onIgnore: ignore, onDismiss: dismiss };
}

const createView: SavePromptView = {
  mode: 'create',
  site: 'example.com',
  username: 'alice',
  maskedLength: PLACEHOLDER_PASSWORD.length,
};

describe('SaveOverlay（Shadow DOM 保存浮层）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('创建态：只显示掩码点，ShadowRoot 与 document 均不含明文', () => {
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, createHandlers());
    const shadow = overlay.host.shadowRoot;
    expect(shadow).not.toBeNull();
    const root = shadow as ShadowRoot;
    expect(root.textContent).toContain(MASK_CHAR.repeat(PLACEHOLDER_PASSWORD.length));
    expect(root.textContent).toContain('是否保存此密码？');
    expect(root.textContent).toContain('example.com');
    expect(root.textContent).toContain('alice');
    expect(root.textContent).not.toContain(PLACEHOLDER_PASSWORD);
    expect(document.body.innerHTML).not.toContain(PLACEHOLDER_PASSWORD);
    expect(root.querySelector('.pv-save-action')?.textContent).toBe('保存');
    overlay.dismiss();
  });

  it('更新态：文案与按钮切换为「更新」，展示已有条目', () => {
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(
      { ...createView, mode: 'update', existingSiteName: 'Example' },
      createHandlers(),
    );
    const root = overlay.host.shadowRoot as ShadowRoot;
    expect(root.textContent).toContain('更新已保存的密码？');
    expect(root.textContent).toContain('（已有条目）');
    expect(root.textContent).toContain('Example');
    expect(root.querySelector('.pv-save-action')?.textContent).toBe('更新');
    expect(root.textContent).not.toContain(PLACEHOLDER_PASSWORD);
    overlay.dismiss();
  });

  it('Shadow DOM 边界存在且样式为 OVERLAY_CSS + SAVE_PROMPT_CSS', () => {
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, createHandlers());
    const root = overlay.host.shadowRoot as ShadowRoot;
    expect(overlay.host.tagName.toLowerCase()).toBe('pv-save-overlay');
    expect(overlay.host.getAttribute('data-pv-overlay')).toBe('true');
    const style = root.querySelector('style');
    expect(style?.textContent).toContain('.pv-panel');
    expect(style?.textContent).toContain('.pv-save-mask');
    overlay.dismiss();
  });

  it('10 秒无操作自动移除宿主并回调 onDismiss', () => {
    const handlers = createHandlers();
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, handlers);
    vi.advanceTimersByTime(SAVE_PROMPT_AUTO_DISMISS_MS - 1);
    expect(document.querySelector('pv-save-overlay')).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(document.querySelector('pv-save-overlay')).toBeNull();
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);
  });

  it('外部点击关闭，且不会重复回调', () => {
    const handlers = createHandlers();
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, handlers);
    // 监听器延迟一宏任务挂载，advance(0) 后才生效。
    vi.advanceTimersByTime(0);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(document.querySelector('pv-save-overlay')).toBeNull();
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);
  });

  it('点击宿主内部不关闭浮层', () => {
    const handlers = createHandlers();
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, handlers);
    vi.advanceTimersByTime(0);
    overlay.host.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(document.querySelector('pv-save-overlay')).not.toBeNull();
    expect(handlers.dismiss).not.toHaveBeenCalled();
    const root = overlay.host.shadowRoot as ShadowRoot;
    root.querySelector('.pv-save-panel')?.dispatchEvent(
      new Event('pointerdown', { bubbles: true, composed: true }),
    );
    expect(document.querySelector('pv-save-overlay')).not.toBeNull();
    overlay.dismiss();
  });

  it('保存/忽略按钮分别回调并关闭浮层，不触发 onDismiss 重入', () => {
    const saveHandlers = createHandlers();
    const saveOverlay = new SaveOverlay(createAnchor());
    saveOverlay.show(createView, saveHandlers);
    (saveOverlay.host.shadowRoot as ShadowRoot)
      .querySelector<HTMLButtonElement>('.pv-save-action')
      ?.click();
    expect(saveHandlers.save).toHaveBeenCalledTimes(1);
    expect(saveHandlers.dismiss).not.toHaveBeenCalled();
    expect(document.querySelector('pv-save-overlay')).toBeNull();

    const ignoreHandlers = createHandlers();
    const ignoreOverlay = new SaveOverlay(createAnchor());
    ignoreOverlay.show(createView, ignoreHandlers);
    (ignoreOverlay.host.shadowRoot as ShadowRoot)
      .querySelector<HTMLButtonElement>('.pv-save-ignore')
      ?.click();
    expect(ignoreHandlers.ignore).toHaveBeenCalledTimes(1);
    expect(ignoreHandlers.dismiss).not.toHaveBeenCalled();
  });

  it('dismiss() 后自动关闭定时器与外部监听均已清理', () => {
    const handlers = createHandlers();
    const overlay = new SaveOverlay(createAnchor());
    overlay.show(createView, handlers);
    overlay.dismiss();
    vi.advanceTimersByTime(SAVE_PROMPT_AUTO_DISMISS_MS + 1000);
    expect(handlers.dismiss).not.toHaveBeenCalled();
  });
});
