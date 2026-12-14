import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, MESSAGE_TYPES, type MessageType } from '@/core/constants';
import { MessageError } from '@/core/messages';
import type { EntrySummary, VaultStatus } from '@/core/types';
import { SaveOverlay, type SaveOverlayHandlers } from '@/content/overlay';
import { extractSaveCandidate, type SaveCandidate, type SavePromptView } from '@/content/save-fields';
import {
  SavePromptController,
  type SaveOverlayLike,
  type VaultRequester,
} from '@/content/save-prompt';

const PLACEHOLDER_PASSWORD = 'TEST_PLACEHOLDER_PWD_QA_02';
const UNLOCKED: VaultStatus = { initialized: true, unlocked: true };

interface RequestCall {
  type: MessageType;
  payload?: unknown;
}

class RecordingOverlay implements SaveOverlayLike {
  view: SavePromptView | null = null;
  handlers: SaveOverlayHandlers | null = null;
  dismissCount = 0;

  show(view: SavePromptView, handlers: SaveOverlayHandlers): void {
    this.view = view;
    this.handlers = handlers;
  }

  updatePosition(): void {
    // jsdom 无真实布局。
  }

  dismiss(): void {
    this.dismissCount += 1;
  }
}

function markVisible(element: HTMLElement): void {
  element.getBoundingClientRect = (): DOMRect =>
    ({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 24, width: 200, height: 24, toJSON: () => ({}) }) as DOMRect;
}

function createCandidate(username: string = 'alice'): SaveCandidate {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  const user = document.createElement('input');
  user.type = 'text';
  user.name = 'username';
  user.value = username;
  const password = document.createElement('input');
  password.type = 'password';
  password.name = 'password';
  password.value = PLACEHOLDER_PASSWORD;
  form.append(user, password);
  document.body.appendChild(form);
  markVisible(user);
  markVisible(password);
  const candidate = extractSaveCandidate(form, null, {
    href: 'https://www.example.com/login',
    title: 'Example Login',
  });
  expect(candidate).not.toBeNull();
  return candidate as SaveCandidate;
}

function makeView(mode: 'create' | 'update' = 'create'): SavePromptView {
  return {
    mode,
    site: 'example.com',
    username: 'alice',
    maskedLength: PLACEHOLDER_PASSWORD.length,
    ...(mode === 'update' ? { existingSiteName: 'Existing Example' } : {}),
  };
}

interface HarnessOptions {
  status?: VaultStatus;
  entries?: EntrySummary[];
  statusGate?: Promise<VaultStatus>;
  matchGate?: Promise<{ entries: EntrySummary[] }>;
  createError?: MessageError;
  updateError?: MessageError;
}

interface Harness {
  controller: SavePromptController;
  calls: RequestCall[];
  overlay: RecordingOverlay;
  overlayCount: number;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const calls: RequestCall[] = [];
  const request: VaultRequester = (async (type: MessageType, payload?: unknown) => {
    calls.push({ type, payload });
    switch (type) {
      case MESSAGE_TYPES.VAULT_STATUS:
        return options.statusGate ? await options.statusGate : (options.status ?? UNLOCKED);
      case MESSAGE_TYPES.MATCH_ENTRIES:
        return options.matchGate
          ? await options.matchGate
          : { entries: options.entries ?? [] };
      case MESSAGE_TYPES.CREATE_ENTRY:
        if (options.createError) {
          throw options.createError;
        }
        return { entry: {} };
      case MESSAGE_TYPES.UPDATE_ENTRY:
        if (options.updateError) {
          throw options.updateError;
        }
        return { entry: {} };
      default:
        return null;
    }
  }) as VaultRequester;

  const overlay = new RecordingOverlay();
  let overlayCount = 0;
  const controller = new SavePromptController({
    request,
    createOverlay: () => {
      overlayCount += 1;
      return overlay;
    },
  });
  return {
    controller,
    calls,
    overlay,
    get overlayCount() {
      return overlayCount;
    },
  };
}

function privateCandidate(controller: SavePromptController): SaveCandidate | null {
  return (controller as unknown as { candidate: SaveCandidate | null }).candidate;
}

describe('QA 补测：提交去重 / 导航守卫 / 失败终态', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('同一时刻 5 次并发 submit 只启动一条流程、只弹一个浮层', async () => {
    let releaseStatus: ((status: VaultStatus) => void) | null = null;
    const statusGate = new Promise<VaultStatus>((resolve) => {
      releaseStatus = resolve;
    });
    const harness = createHarness({ statusGate });
    const candidate = createCandidate();
    const pending = Promise.all(
      Array.from({ length: 5 }, () => harness.controller.handleSubmit(candidate)),
    );

    expect(harness.calls.filter((call) => call.type === MESSAGE_TYPES.VAULT_STATUS)).toHaveLength(1);
    (releaseStatus as unknown as (status: VaultStatus) => void)(UNLOCKED);
    await pending;

    expect(harness.overlayCount).toBe(1);
    expect(harness.calls.filter((call) => call.type === MESSAGE_TYPES.MATCH_ENTRIES)).toHaveLength(1);
    expect(harness.controller.busy).toBe(true);
  });

  it('忽略后同账号记为已忽略；模拟刷新（新控制器）后恢复提示', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    harness.overlay.handlers?.onIgnore();

    expect(harness.controller.isIgnored('example.com', 'ALICE')).toBe(true);
    expect(harness.overlayCount).toBe(1);
    expect(privateCandidate(harness.controller)).toBeNull();

    const afterRefresh = createHarness();
    expect(afterRefresh.controller.isIgnored('example.com', 'ALICE')).toBe(false);
    await afterRefresh.controller.handleSubmit(createCandidate());
    expect(afterRefresh.overlayCount).toBe(1);
  });

  it('MATCH_ENTRIES 迟到响应在 pagehide dismiss 后不得弹窗，也不得写存储', async () => {
    let releaseMatch: ((value: { entries: EntrySummary[] }) => void) | null = null;
    const matchGate = new Promise<{ entries: EntrySummary[] }>((resolve) => {
      releaseMatch = resolve;
    });
    const harness = createHarness({ matchGate });
    const pending = harness.controller.handleSubmit(createCandidate());
    await vi.waitFor(() => {
      expect(harness.calls.some((call) => call.type === MESSAGE_TYPES.MATCH_ENTRIES)).toBe(true);
    });
    harness.controller.dismiss();
    (releaseMatch as unknown as (value: { entries: EntrySummary[] }) => void)({ entries: [] });
    await pending;

    expect(harness.overlayCount).toBe(0);
    expect(harness.calls.some((call) =>
      call.type === MESSAGE_TYPES.CREATE_ENTRY || call.type === MESSAGE_TYPES.UPDATE_ENTRY,
    )).toBe(false);
    expect(privateCandidate(harness.controller)).toBeNull();
    expect(harness.controller.busy).toBe(false);
  });

  it.each([
    ['LOCKED', ERROR_CODES.LOCKED],
    ['VALIDATION_ERROR', ERROR_CODES.VALIDATION_ERROR],
  ])('写消息失败（%s）仍进入终态，明文引用被清空且不抛异常', async (_label, code) => {
    const error = new MessageError(code as never, String(code));
    const harness = createHarness({ createError: error });
    await harness.controller.handleSubmit(createCandidate());
    harness.overlay.handlers?.onSave();
    await vi.waitFor(() => expect(privateCandidate(harness.controller)).toBeNull());

    expect(harness.controller.busy).toBe(false);
    expect(harness.overlay.dismissCount).toBeGreaterThan(0);
    // 明文只允许出现在 CREATE_ENTRY 的 IPC payload；终态后再次触发回调不得产生新消息。
    const callCountAfterFailure = harness.calls.length;
    harness.overlay.handlers?.onSave();
    await Promise.resolve();
    expect(harness.calls).toHaveLength(callCountAfterFailure);
  });

  it('浮层视图对象不含 password 字段，只有掩码长度', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    const view = harness.overlay.view as SavePromptView;
    expect(Object.keys(view)).not.toContain('password');
    expect(JSON.stringify(view)).not.toContain(PLACEHOLDER_PASSWORD);
    expect(view.maskedLength).toBe(PLACEHOLDER_PASSWORD.length);
  });

});

describe('QA 补测：SaveOverlay 真实 Shadow DOM 与自动消失', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.querySelectorAll('pv-save-overlay').forEach((node) => node.remove());
    vi.useRealTimers();
  });

  function mount(view: SavePromptView): {
    host: HTMLElement;
    root: ShadowRoot;
    handlers: Record<keyof SaveOverlayHandlers, ReturnType<typeof vi.fn>>;
    overlay: SaveOverlay;
  } {
    const anchor = document.createElement('input');
    anchor.type = 'password';
    document.body.appendChild(anchor);
    const overlay = new SaveOverlay(anchor);
    const handlers = {
      onSave: vi.fn(),
      onIgnore: vi.fn(),
      onDismiss: vi.fn(),
    };
    overlay.show(view, handlers);
    const host = document.querySelector('pv-save-overlay') as HTMLElement;
    const root = host.shadowRoot as ShadowRoot;
    return { host, root, handlers, overlay };
  }

  it('ShadowRoot 与宿主 DOM 只含掩码点，没有明文；update 态文案正确', () => {
    const { root } = mount(makeView('update'));
    expect(root.textContent).toContain('更新已保存的密码？');
    expect(root.textContent).toContain('（已有条目）');
    expect(root.textContent).toContain('Existing Example');
    expect(root.textContent).toContain('•'.repeat(PLACEHOLDER_PASSWORD.length));
    expect(root.innerHTML).not.toContain(PLACEHOLDER_PASSWORD);
    expect(document.body.innerHTML).not.toContain(PLACEHOLDER_PASSWORD);
  });

  it('10 秒无操作自动移除宿主并回调 onDismiss，且只回调一次', () => {
    const { host, handlers } = mount(makeView());
    vi.advanceTimersByTime(10_000);
    expect(host.isConnected).toBe(false);
    expect(handlers.onDismiss).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(handlers.onDismiss).toHaveBeenCalledTimes(1);
  });

  it('延迟挂载后，点击浮层外部关闭；点击宿主内部不关闭', () => {
    const outside = mount(makeView());
    vi.advanceTimersByTime(1);
    document.dispatchEvent(new Event('pointerdown'));
    expect(outside.host.isConnected).toBe(false);
    expect(outside.handlers.onDismiss).toHaveBeenCalledTimes(1);

    const inside = mount(makeView());
    vi.advanceTimersByTime(1);
    inside.host.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(inside.host.isConnected).toBe(true);
    expect(inside.handlers.onDismiss).not.toHaveBeenCalled();
    inside.overlay.dismiss();
  });

  it('点击保存/忽略只触发对应回调，不触发 onDismiss 重入', () => {
    const saveMount = mount(makeView());
    const saveButton = saveMount.root.querySelector('.pv-save-action') as HTMLButtonElement;
    saveButton.click();
    expect(saveMount.handlers.onSave).toHaveBeenCalledTimes(1);
    expect(saveMount.handlers.onDismiss).not.toHaveBeenCalled();
    expect(saveMount.host.isConnected).toBe(false);

    const ignoreMount = mount(makeView());
    const ignoreButton = ignoreMount.root.querySelector('.pv-save-ignore') as HTMLButtonElement;
    ignoreButton.click();
    expect(ignoreMount.handlers.onIgnore).toHaveBeenCalledTimes(1);
    expect(ignoreMount.handlers.onDismiss).not.toHaveBeenCalled();
  });
});
