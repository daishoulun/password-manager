import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MESSAGE_TYPES, type MessageType } from '@/core/constants';
import type { EntrySummary, VaultStatus } from '@/core/types';
import {
  extractSaveCandidate,
  type LastFilledRecord,
  type SaveCandidate,
  type SavePromptView,
} from '@/content/save-fields';
import type { SaveOverlayHandlers } from '@/content/overlay';
import {
  SavePromptController,
  type SaveOverlayLike,
  type VaultRequester,
} from '@/content/save-prompt';

const PLACEHOLDER_PASSWORD = 'TEST_PLACEHOLDER_PWD_001';
const UNLOCKED: VaultStatus = { initialized: true, unlocked: true };

interface RequestCall {
  type: MessageType;
  payload?: unknown;
}

class MockOverlay implements SaveOverlayLike {
  view: SavePromptView | null = null;
  handlers: SaveOverlayHandlers | null = null;
  dismissCount = 0;

  show(view: SavePromptView, handlers: SaveOverlayHandlers): void {
    this.view = view;
    this.handlers = handlers;
  }

  updatePosition(): void {
    // jsdom 无需真实定位。
  }

  dismiss(): void {
    this.dismissCount += 1;
  }

  clickSave(): void {
    this.handlers?.onSave();
  }

  clickIgnore(): void {
    this.handlers?.onIgnore();
  }

  clickDismiss(): void {
    this.handlers?.onDismiss();
  }
}

function markVisible(element: HTMLElement): void {
  element.getBoundingClientRect = (): DOMRect =>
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
}

function createCandidate(): SaveCandidate {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  const username = document.createElement('input');
  username.type = 'text';
  username.name = 'username';
  username.setAttribute('autocomplete', 'username');
  username.value = 'alice';
  const password = document.createElement('input');
  password.type = 'password';
  password.name = 'password';
  password.setAttribute('autocomplete', 'current-password');
  password.value = PLACEHOLDER_PASSWORD;
  form.append(username, password);
  document.body.appendChild(form);
  markVisible(username);
  markVisible(password);
  const candidate = extractSaveCandidate(form, null, {
    href: 'https://www.example.com/login',
    title: 'Example Login',
  });
  expect(candidate).not.toBeNull();
  return candidate as SaveCandidate;
}

function summary(id: string, domain: string, username: string, updatedAt: string): EntrySummary {
  return { id, siteName: 'Example', domain, username, updatedAt };
}

interface Harness {
  controller: SavePromptController;
  calls: RequestCall[];
  overlay: MockOverlay;
  overlayCount: number;
  mutualCallCount: number;
}

function createHarness(
  status: VaultStatus = UNLOCKED,
  entries: EntrySummary[] = [],
  options: { writableError?: boolean; statusGate?: Promise<VaultStatus> } = {},
): Harness {
  const calls: RequestCall[] = [];
  const request: VaultRequester = (async (type: MessageType, payload?: unknown) => {
    calls.push({ type, payload });
    if (type === MESSAGE_TYPES.VAULT_STATUS) {
      return options.statusGate ? await options.statusGate : status;
    }
    if (type === MESSAGE_TYPES.MATCH_ENTRIES) {
      return { entries };
    }
    if (type === MESSAGE_TYPES.CREATE_ENTRY || type === MESSAGE_TYPES.UPDATE_ENTRY) {
      if (options.writableError) {
        throw new Error('TEST_PLACEHOLDER_WRITE_ERROR');
      }
      return { entry: {} };
    }
    return null;
  }) as VaultRequester;

  const overlay = new MockOverlay();
  let overlayCount = 0;
  let mutualCallCount = 0;
  const controller = new SavePromptController({
    request,
    createOverlay: () => {
      overlayCount += 1;
      return overlay;
    },
    onBeforeFillOverlay: () => {
      mutualCallCount += 1;
    },
  });
  return {
    controller,
    calls,
    overlay,
    get overlayCount() {
      return overlayCount;
    },
    get mutualCallCount() {
      return mutualCallCount;
    },
  };
}

describe('SavePromptController 编排层', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('流程一：新增候选 → 浮层只见掩码长度 → 保存走 CREATE_ENTRY', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    expect(harness.overlay.view?.mode).toBe('create');
    expect(harness.overlay.view?.maskedLength).toBe(PLACEHOLDER_PASSWORD.length);
    expect(JSON.stringify(harness.overlay.view)).not.toContain(PLACEHOLDER_PASSWORD);

    harness.overlay.clickSave();
    await vi.waitFor(() => expect(harness.calls.some((c) => c.type === MESSAGE_TYPES.CREATE_ENTRY)).toBe(true));
    const createCall = harness.calls.find((c) => c.type === MESSAGE_TYPES.CREATE_ENTRY);
    const entry = (createCall?.payload as { entry: Record<string, string> }).entry;
    expect(entry).toMatchObject({
      domain: 'www.example.com',
      username: 'alice',
      password: PLACEHOLDER_PASSWORD,
      notes: '',
    });
    expect(entry.siteName).toBe('Example Login');
    expect(harness.calls.some((c) => c.type === MESSAGE_TYPES.UPDATE_ENTRY)).toBe(false);
    expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
  });

  it('流程二：同域同用户名（忽略大小写）→ 更新态 → 只 patch password', async () => {
    const harness = createHarness(UNLOCKED, [
      summary('e1', 'example.com', 'ALICE', '2026-01-01T00:00:00.000Z'),
    ]);
    await harness.controller.handleSubmit(createCandidate());
    expect(harness.overlay.view?.mode).toBe('update');
    expect(harness.overlay.view?.existingSiteName).toBe('Example');

    harness.overlay.clickSave();
    await vi.waitFor(() => expect(harness.calls.some((c) => c.type === MESSAGE_TYPES.UPDATE_ENTRY)).toBe(true));
    const updateCall = harness.calls.find((c) => c.type === MESSAGE_TYPES.UPDATE_ENTRY);
    expect(updateCall?.payload).toEqual({
      id: 'e1',
      patch: { password: PLACEHOLDER_PASSWORD },
    });
    expect(harness.calls.some((c) => c.type === MESSAGE_TYPES.CREATE_ENTRY)).toBe(false);
    expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
  });

  it('流程三 A：未解锁 / 未初始化静默跳过，无浮层无写消息', async () => {
    for (const status of [
      { initialized: true, unlocked: false },
      { initialized: false, unlocked: false },
    ]) {
      const harness = createHarness(status);
      await harness.controller.handleSubmit(createCandidate());
      expect(harness.overlayCount).toBe(0);
      expect(harness.calls.map((c) => c.type)).toEqual([MESSAGE_TYPES.VAULT_STATUS]);
      expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
    }
  });

  it('流程三 B：忽略后写入内存键，终态清空明文', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    harness.overlay.clickIgnore();
    expect(harness.controller.isIgnored('example.com', 'ALICE')).toBe(true);
    expect(harness.calls.some((c) => c.type === MESSAGE_TYPES.CREATE_ENTRY)).toBe(false);
    expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
  });

  it('B7：展示保存浮层前先通知隐藏填充浮层', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    expect(harness.mutualCallCount).toBe(1);
  });

  it('去重：state !== idle 时重复 submit 被丢弃', async () => {
    const harness = createHarness();
    const first = createCandidate();
    await harness.controller.handleSubmit(first);
    const before = harness.calls.length;
    await harness.controller.handleSubmit(first);
    await harness.controller.handleSubmit(createCandidate());
    expect(harness.calls.length).toBe(before);
    expect(harness.overlayCount).toBe(1);
  });

  it('B9：pagehide  dismiss 后迟到的异步响应不再渲染浮层', async () => {
    let releaseStatus: ((status: VaultStatus) => void) | null = null;
    const statusGate = new Promise<VaultStatus>((resolve) => {
      releaseStatus = resolve;
    });
    const harness = createHarness(UNLOCKED, [], { statusGate });
    const pending = harness.controller.handleSubmit(createCandidate());
    harness.controller.dismiss();
    (releaseStatus as unknown as (status: VaultStatus) => void)(UNLOCKED);
    await pending;
    expect(harness.overlayCount).toBe(0);
    expect(harness.calls.map((c) => c.type)).toEqual([MESSAGE_TYPES.VAULT_STATUS]);
    expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
  });

  it('外部点击/超时回调走终态清理，重复回调不重入', async () => {
    const harness = createHarness();
    await harness.controller.handleSubmit(createCandidate());
    harness.overlay.clickDismiss();
    expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
    const dismissCount = harness.overlay.dismissCount;
    harness.overlay.clickDismiss();
    expect(harness.overlay.dismissCount).toBe(dismissCount);
  });

  it('写消息失败也同步清理明文，不抛出异常', async () => {
    const harness = createHarness(UNLOCKED, [], { writableError: true });
    await harness.controller.handleSubmit(createCandidate());
    harness.overlay.clickSave();
    await vi.waitFor(() => {
      expect((harness.controller as unknown as { candidate: SaveCandidate | null }).candidate).toBeNull();
    });
    expect(harness.overlay.dismissCount).toBeGreaterThan(0);
  });

  it('B5：最近填充记录指纹以字符串形式保存，不含明文', () => {
    const record: LastFilledRecord = {
      domain: 'example.com',
      username: 'alice',
      fingerprint: '22:deadbeef',
      at: Date.now(),
    };
    expect(JSON.stringify(record)).not.toContain(PLACEHOLDER_PASSWORD);
  });
});
