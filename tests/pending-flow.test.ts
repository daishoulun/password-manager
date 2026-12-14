import { afterEach, describe, expect, it } from 'vitest';
import { BackgroundController, startBackground } from '@/background';
import type { PendingStore } from '@/background/pending-store';
import { BrowserAPI } from '@/core/browser';
import {
  MESSAGE_TYPES,
  PENDING_MESSAGE_TYPES,
  PENDING_TTL_MS,
  STORAGE_KEYS,
} from '@/core/constants';
import { createVaultMessage, requestVault } from '@/core/messages';
import type { EncryptedPayload, PendingSave, StageResult } from '@/core/types';
import { SaveOverlay } from '@/content/overlay';
import { installBrowserMock, uninstallBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

const MASTER_PASSWORD = 'TEST_PLACEHOLDER_MASTER_002';
const SITE_PASSWORD = 'TEST_PLACEHOLDER_PWD_FLOW_002';
const DEFAULT_SENDER = { id: 'mock', tab: { id: 7 } };

interface Harness {
  env: MockBrowserEnvironment;
  seen: Array<{ type: string; payload: unknown }>;
  background: BackgroundController;
}

async function setupUnlocked(): Promise<Harness> {
  const env = installBrowserMock();
  const seen: Array<{ type: string; payload: unknown }> = [];
  // 只注册一个监听器：避免重复消费同一条 DECIDE 消息。
  const controller = new BackgroundController();
  BrowserAPI.onMessage((message, sender) => {
    const envelope = message as { type?: string; payload?: unknown };
    seen.push({ type: envelope.type ?? '', payload: envelope.payload });
    return controller.onMessage(message, sender);
  });
  await controller.bootstrap();
  await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
  await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
  seen.length = 0;
  return { env, seen, background: controller };
}

function stagePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    url: 'https://www.example.com/login',
    domain: 'www.example.com',
    registrable: 'example.com',
    siteName: 'Example Login',
    username: 'alice',
    password: SITE_PASSWORD,
    maskedLength: SITE_PASSWORD.length,
    mode: 'create',
    ...overrides,
  };
}

async function stage(overrides: Record<string, unknown> = {}): Promise<StageResult> {
  return requestVault(PENDING_MESSAGE_TYPES.STAGE, stagePayload(overrides) as never);
}

function assertOnlyThreeKeys(env: MockBrowserEnvironment): void {
  expect([...env.store.keys()].sort()).toEqual(
    [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
  );
}

describe('暂存保存端到端流程', () => {
  afterEach(async () => {
    // 让自动锁定等 void 异步落定后再卸载适配器，避免游离 Promise 拒绝。
    await new Promise((resolve) => setTimeout(resolve, 0));
    uninstallBrowserMock();
    document.body.innerHTML = '';
  });

  it('核心修复：提交 → STAGE → 整页跳转 → 新页 QUERY → DECIDE → pv.data 仅密文', async () => {
    const { env, seen } = await setupUnlocked();
    const staged = await stage();
    expect(staged.status).toBe('staged');
    if (staged.status !== 'staged') {
      return;
    }
    expect(staged.view.maskedLength).toBe(SITE_PASSWORD.length);
    expect(JSON.stringify(staged.view)).not.toContain(SITE_PASSWORD);

    // 模拟 content 世界随跳转销毁：不保存任何页面状态，仅用新页面的 URL 查询。
    const queried = await requestVault(PENDING_MESSAGE_TYPES.QUERY, {
      url: 'https://app.example.com/welcome',
    });
    expect(queried.pending?.pendingId).toBe(staged.pendingId);
    expect(queried.pending?.maskedLength).toBe(SITE_PASSWORD.length);
    expect(JSON.stringify(queried)).not.toContain(SITE_PASSWORD);

    const decided = await requestVault(PENDING_MESSAGE_TYPES.DECIDE, {
      pendingId: staged.pendingId,
      decision: 'save',
    });
    expect(decided).toEqual({ ok: true });

    const payload = env.store.get(STORAGE_KEYS.DATA) as EncryptedPayload;
    expect(payload.v).toBe(1);
    expect(payload.alg).toBe('AES-256-GCM');
    expect(JSON.stringify(payload)).not.toContain(SITE_PASSWORD);
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).toMatchObject({ username: 'alice', domain: 'www.example.com' });
    assertOnlyThreeKeys(env);

    // 明文只出现在 STAGE 一次；DECIDE / QUERY / 内部写入 IPC 均无明文。
    const leaky = seen.filter((call) => JSON.stringify(call.payload ?? '').includes(SITE_PASSWORD));
    expect(leaky).toHaveLength(1);
    expect(leaky[0]?.type).toBe(PENDING_MESSAGE_TYPES.STAGE);
  });

  it('快速路径：当前页先 DECIDE 后跳转，新页 QUERY 返回 null 不重复提示', async () => {
    const { env } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    await requestVault(PENDING_MESSAGE_TYPES.DECIDE, {
      pendingId: staged.pendingId,
      decision: 'save',
    });
    const queried = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(queried.pending).toBeNull();
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    assertOnlyThreeKeys(env);
  });

  it('只保存一次：同 pendingId 二次 DECIDE 返回 NOT_FOUND 且条目数不变', async () => {
    const { background } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    await requestVault(PENDING_MESSAGE_TYPES.DECIDE, { pendingId: staged.pendingId, decision: 'save' });
    const second = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      DEFAULT_SENDER,
    );
    expect(second).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
  });

  it('防钓鱼与子域：evil-example.com 不消费，app.example.com 正常消费', async () => {
    await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    const evil = await requestVault(PENDING_MESSAGE_TYPES.QUERY, {
      url: 'https://evil-example.com/login',
    });
    expect(evil.pending).toBeNull();
    const good = await requestVault(PENDING_MESSAGE_TYPES.QUERY, {
      url: 'https://app.example.com/welcome',
    });
    expect(good.pending?.pendingId).toBe(staged.pendingId);
  });

  it('tabId 隔离：tab8 既不能 QUERY 也不能 DECIDE tab7 的待保存项', async () => {
    const { background } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    const otherTab = { id: 'mock', tab: { id: 8 } };
    const queried = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' }),
      otherTab,
    );
    expect(queried).toMatchObject({ ok: true, data: { pending: null } });
    const decided = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      otherTab,
    );
    expect(decided).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(0);
  });

  it('去重：同 tab + 域 + 用户名重复提交只建立一个 pending', async () => {
    const { env, background } = await setupUnlocked();
    const first = await stage();
    const second = await stage({ username: 'ALICE', maskedLength: SITE_PASSWORD.length });
    expect(first.status).toBe('staged');
    expect(second.status).toBe('staged');
    if (first.status === 'staged' && second.status === 'staged') {
      expect(second.pendingId).toBe(first.pendingId);
      expect(second.view).toEqual(first.view);
    }
    const store = (background as unknown as { pendingStore: PendingStore }).pendingStore;
    expect(store.size).toBe(1);
    assertOnlyThreeKeys(env);
  });

  it('TTL：超过 5 分钟的 pending 在 QUERY 入口被清除', async () => {
    const { background } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    const store = (background as unknown as { pendingStore: PendingStore }).pendingStore;
    const pending = store.get(staged.pendingId) as PendingSave;
    pending.createdAt = Date.now() - PENDING_TTL_MS - 1;
    const queried = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(queried.pending).toBeNull();
    expect(store.size).toBe(0);
  });

  it('锁定与关 tab：密文立即清空，QUERY 返回 null', async () => {
    const { background } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    background.removePendingByTab(7);
    expect((background as unknown as { pendingStore: PendingStore }).pendingStore.size).toBe(0);

    const second = await stage({ username: 'bob' });
    if (second.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    await requestVault(MESSAGE_TYPES.LOCK);
    expect((background as unknown as { pendingStore: PendingStore }).pendingStore.size).toBe(0);
    const queried = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(queried.pending).toBeNull();
    const skipped = await stage({ username: 'bob' });
    expect(skipped).toEqual({ status: 'skipped', reason: 'locked' });
  });

  it('忽略：DECIDE(ignore) 后本域不再提示且不产生条目', async () => {
    const { env } = await setupUnlocked();
    const staged = await stage();
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    await requestVault(PENDING_MESSAGE_TYPES.DECIDE, {
      pendingId: staged.pendingId,
      decision: 'ignore',
    });
    const queried = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(queried.pending).toBeNull();
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(0);
    assertOnlyThreeKeys(env);
  });

  it('更新模式：DECIDE 按 pending.mode 更新既有条目，决策词不能伪造新增', async () => {
    const { env } = await setupUnlocked();
    const created = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, {
      entry: {
        siteName: 'Existing',
        domain: 'example.com',
        username: 'ALICE',
        password: 'TEST_PLACEHOLDER_OLD_PWD_002',
        notes: '',
      },
    });
    const staged = await stage({
      mode: 'update',
      updateTargetId: created.entry.id,
      existingSiteName: 'Existing',
    });
    if (staged.status !== 'staged') {
      throw new Error('TEST_PLACEHOLDER_STAGE_FAILED');
    }
    await requestVault(PENDING_MESSAGE_TYPES.DECIDE, {
      pendingId: staged.pendingId,
      decision: 'save',
    });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    const detail = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: created.entry.id });
    expect(detail.entry.password).toBe(SITE_PASSWORD);
    expect(JSON.stringify(env.store.get(STORAGE_KEYS.DATA))).not.toContain(SITE_PASSWORD);
  });

  it('startBackground 注册 tabsOnRemoved：宿主事件触发后清理该 tab 的暂存项', async () => {
    const env = installBrowserMock();
    const controller = startBackground();
    await controller.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
    const staged = await stage();
    expect(staged.status).toBe('staged');
    const store = (controller as unknown as { pendingStore: PendingStore }).pendingStore;
    expect(store.size).toBe(1);
    env.fireTabRemoved(7);
    expect(store.size).toBe(0);
  });

  it('无密码框锚点：SaveOverlay(null) 视口居中且 DOM 只见掩码', () => {
    const overlay = new SaveOverlay(null);
    overlay.show(
      {
        mode: 'create',
        site: 'example.com',
        username: 'alice',
        maskedLength: SITE_PASSWORD.length,
      },
      { onSave: () => undefined, onIgnore: () => undefined, onDismiss: () => undefined },
    );
    const host = document.querySelector('pv-save-overlay') as HTMLElement;
    const panel = host.shadowRoot?.querySelector('.pv-save-panel') as HTMLDivElement;
    expect(panel.style.left).toBe('calc(50% - 140px)');
    expect(panel.style.top).toBe('24px');
    expect(host.shadowRoot?.textContent).toContain('•'.repeat(SITE_PASSWORD.length));
    expect(host.shadowRoot?.textContent).not.toContain(SITE_PASSWORD);
    overlay.dismiss();
  });
});
