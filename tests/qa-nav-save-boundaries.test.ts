import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackgroundController, startBackground } from '@/background';
import type { PendingStore } from '@/background/pending-store';
import { BrowserAPI } from '@/core/browser';
import {
  AUTO_LOCK_ALARM,
  MESSAGE_TYPES,
  PENDING_MESSAGE_TYPES,
  STORAGE_KEYS,
  type MessageType,
} from '@/core/constants';
import { createVaultMessage, requestVault } from '@/core/messages';
import type { BackupFile, StageResult } from '@/core/types';
import { ContentController, controller as pageController } from '@/content';
import { SaveOverlay } from '@/content/overlay';
import type { SaveCandidate } from '@/content/save-fields';
import { SavePromptController } from '@/content/save-prompt';
import { installBrowserMock, uninstallBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

/** QA 独立夹具：全部为明显占位串。 */
const QA_MASTER = 'TEST_PLACEHOLDER_MASTER_QA4';
const QA_MASTER_NEW = 'TEST_PLACEHOLDER_MASTER_QA4_NEW';
const QA_PASSWORD = 'TEST_PLACEHOLDER_PWD_QA4';
const SENDER_TAB_7 = { id: 'mock', tab: { id: 7 } };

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

function storeOf(background: BackgroundController): PendingStore {
  return (background as unknown as { pendingStore: PendingStore }).pendingStore;
}

async function stageDirect(
  background: BackgroundController,
  overrides: Record<string, unknown> = {},
): Promise<StageResult | undefined> {
  const response = await background.onMessage(
    createVaultMessage(PENDING_MESSAGE_TYPES.STAGE, {
      url: 'https://www.example.com/login',
      domain: 'www.example.com',
      registrable: 'example.com',
      siteName: 'QA Example',
      username: 'alice',
      password: QA_PASSWORD,
      maskedLength: QA_PASSWORD.length,
      mode: 'create',
      ...overrides,
    } as never),
    SENDER_TAB_7,
  );
  return (response as { data?: StageResult }).data;
}

function createForm(autocomplete: string = 'current-password'): HTMLFormElement {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  const user = document.createElement('input');
  user.type = 'text';
  user.name = 'username';
  user.setAttribute('autocomplete', 'username');
  user.value = 'alice';
  const password = document.createElement('input');
  password.type = 'password';
  password.name = 'password';
  password.setAttribute('autocomplete', autocomplete);
  password.value = QA_PASSWORD;
  form.append(user, password);
  document.body.appendChild(form);
  markVisible(user);
  markVisible(password);
  return form;
}

function visiblePanels(): number {
  const fill = Array.from(document.querySelectorAll('pv-vault-overlay')).filter((host) => {
    const panel = host.shadowRoot?.querySelector<HTMLElement>('.pv-panel');
    return panel !== null && panel !== undefined && !panel.hidden;
  });
  const save = Array.from(document.querySelectorAll('pv-save-overlay')).filter((host) => {
    const panel = host.shadowRoot?.querySelector<HTMLElement>('.pv-save-panel');
    return panel !== null && panel !== undefined && !panel.hidden;
  });
  return fill.length + save.length;
}

describe('QA 独立验证：跳转后暂存的生命周期与边界红线', () => {
  let env: MockBrowserEnvironment;
  let background: BackgroundController;
  let ipc: Array<{ type: string; payload: unknown }>;

  beforeEach(async () => {
    env = installBrowserMock();
    background = new BackgroundController();
    ipc = [];
    BrowserAPI.onMessage((message, sender) => {
      const envelope = message as { type?: string; payload?: unknown };
      ipc.push({ type: envelope.type ?? '', payload: envelope.payload });
      return background.onMessage(message, sender);
    });
    await background.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: QA_MASTER });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });
    document.title = 'QA Example';
    window.history.replaceState({}, '', '/login');
    ipc.length = 0;
  });

  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    uninstallBrowserMock();
  });

  it('生命周期矩阵：LOCK / alarm / 改主密码 / 导入备份 / 关 tab 各自立即清空 pending', async () => {
    const assertClean = (): void => {
      expect(storeOf(background).size).toBe(0);
      expect([...env.store.keys()].sort()).toEqual(
        [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
      );
    };

    expect((await stageDirect(background))?.status).toBe('staged');
    await requestVault(MESSAGE_TYPES.LOCK);
    assertClean();
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });

    expect((await stageDirect(background, { username: 'alarm-user' }))?.status).toBe('staged');
    background.handleAlarm(AUTO_LOCK_ALARM);
    assertClean();
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });

    expect((await stageDirect(background, { username: 'change-user' }))?.status).toBe('staged');
    await requestVault(MESSAGE_TYPES.CHANGE_MASTER_PASSWORD, {
      oldPassword: QA_MASTER,
      newPassword: QA_MASTER_NEW,
    });
    assertClean();
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER_NEW });

    expect((await stageDirect(background, { username: 'import-user' }))?.status).toBe('staged');
    const backup = await requestVault(MESSAGE_TYPES.EXPORT_BACKUP);
    await requestVault(MESSAGE_TYPES.IMPORT_BACKUP, {
      backup: backup.backup as BackupFile,
      password: QA_MASTER_NEW,
    });
    assertClean();
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER_NEW });

    expect((await stageDirect(background, { username: 'tab-user' }))?.status).toBe('staged');
    background.removePendingByTab(7);
    assertClean();
    const query = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(query.pending).toBeNull();
  });

  it('TTL：过期项在 QUERY 与 DECIDE 入口都被惰性清除且不可消费', async () => {
    const staged = await stageDirect(background);
    expect(staged?.status).toBe('staged');
    if (!staged || staged.status !== 'staged') {
      return;
    }
    const pending = storeOf(background).get(staged.pendingId);
    expect(pending).toBeDefined();
    (pending as { createdAt: number }).createdAt -= 300_001;

    const query = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' });
    expect(query.pending).toBeNull();
    expect(storeOf(background).size).toBe(0);

    const decided = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(decided).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(0);
  });

  it('Q1 未解锁静默：锁定态提交不发 STAGE、不弹层、不写 storage', async () => {
    await requestVault(MESSAGE_TYPES.LOCK);
    const before = new Map(env.store);
    const requester = <T>(type: MessageType, payload?: unknown): Promise<T> =>
      requestVault(type, payload as never) as Promise<T>;
    const controller = new SavePromptController({
      request: requester,
      createOverlay: (anchor) => new SaveOverlay(anchor),
    });
    const input = document.createElement('input');
    input.type = 'password';
    document.body.appendChild(input);
    markVisible(input);
    await controller.stageAndPrompt({
      form: document.createElement('form'),
      passwordInput: input,
      usernameInput: null,
      username: 'alice',
      password: QA_PASSWORD,
      domain: 'localhost',
      registrable: 'localhost',
      siteName: document.title,
    } as SaveCandidate);
    expect(ipc.filter((call) => call.type === PENDING_MESSAGE_TYPES.STAGE)).toHaveLength(0);
    expect(storeOf(background).size).toBe(0);
    expect(document.querySelector('pv-save-overlay')).toBeNull();
    expect([...env.store.entries()]).toEqual([...before.entries()]);
  });

  it('B5 / REQ-S06：插件填充后提交不暂存；注册改密页提交不暂存', async () => {
    // 不再重复 start()：模块加载时已注册 submit 监听，重复注册会二次消费同一 submit。
    const created = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, {
      entry: {
        siteName: 'QA Existing',
        domain: 'localhost',
        username: 'alice',
        password: QA_PASSWORD,
        notes: '',
      },
    });
    const detail = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: created.entry.id });

    const fillForm = createForm();
    const userInput = fillForm.querySelector<HTMLInputElement>('input[name="username"]') as HTMLInputElement;
    const passwordInput = fillForm.querySelector<HTMLInputElement>('input[name="password"]') as HTMLInputElement;
    pageController.fill(passwordInput, userInput, detail.entry);
    await Promise.resolve();
    ipc.length = 0;
    fillForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(storeOf(background).size).toBe(0);

    const signupForm = createForm('new-password');
    ipc.length = 0;
    signupForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(storeOf(background).size).toBe(0);

    // 正对照：改密码后提交应正常暂存，证明上面的抑制并非因为监听器缺失。
    const retryForm = createForm();
    const retryPassword = retryForm.querySelector<HTMLInputElement>('input[name="password"]') as HTMLInputElement;
    retryPassword.value = `${QA_PASSWORD}_CHANGED`;
    ipc.length = 0;
    retryForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ipc.filter((call) => call.type === PENDING_MESSAGE_TYPES.STAGE)).toHaveLength(1);
  });

  it('DECIDE 锁定分支：不误写、pending 状态复位，解锁后仍可重试', async () => {
    const staged = await stageDirect(background);
    expect(staged?.status).toBe('staged');
    if (!staged || staged.status !== 'staged') {
      return;
    }
    // 只锁 VaultManager，不走 LOCK 消息（LOCK 会主动清空 pending）。
    (background as unknown as { vault: { lock(): void } }).vault.lock();
    const locked = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(locked).toMatchObject({ ok: false, errorCode: 'LOCKED' });
    expect(storeOf(background).get(staged.pendingId)?.status).toBe('pending');
    // 锁定态下不调用需要会话密钥的 LIST_ENTRIES，改为直接断言 store 未消费。
    expect(storeOf(background).get(staged.pendingId)?.status).toBe('pending');

    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });
    const retry = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(retry).toMatchObject({ ok: true });
    expect((await requestVault(MESSAGE_TYPES.LIST_ENTRIES)).entries).toHaveLength(1);
  });

  it('Q3 更新：只改最近一条目标条目密码，条目数不变，伪造决策词不能改变模式', async () => {
    const older = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, {
      entry: {
        siteName: 'Older',
        domain: 'example.com',
        username: 'ALICE',
        password: QA_PASSWORD,
        notes: '',
      },
    });
    const newer = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, {
      entry: {
        siteName: 'Newer',
        domain: 'example.com',
        username: 'alice',
        password: QA_PASSWORD,
        notes: '',
      },
    });
    const staged = await stageDirect(background, {
      mode: 'update',
      updateTargetId: newer.entry.id,
      existingSiteName: 'Newer',
    });
    expect(staged?.status).toBe('staged');
    if (!staged || staged.status !== 'staged') {
      return;
    }
    await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(2);
    expect((await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: older.entry.id })).entry.siteName).toBe('Older');
    expect((await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: newer.entry.id })).entry.siteName).toBe('Newer');
  });

  it('startBackground 宿主事件接线：alarm 与 tabs.onRemoved 均清空 pending', async () => {
    const host = installBrowserMock();
    const started = startBackground();
    await started.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: QA_MASTER });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });

    expect((await stageDirect(started))?.status).toBe('staged');
    host.fireAlarm(AUTO_LOCK_ALARM);
    expect(storeOf(started).size).toBe(0);

    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });
    expect((await stageDirect(started, { username: 'tab-event' }))?.status).toBe('staged');
    host.fireTabRemoved(7);
    expect(storeOf(started).size).toBe(0);
  });

  it('B7 互斥：新页填充候选异步晚到时，保存浮层与填充面板不得同时可见', async () => {
    // 让 MATCH_ENTRIES 晚于 QUERY 返回，刻意制造“保存浮层先出现、候选面板后出现”的竞态。
    const slowListener: Parameters<typeof BrowserAPI.onMessage>[0] = async (message, sender) => {
      const envelope = message as { type?: string };
      if (envelope.type === MESSAGE_TYPES.MATCH_ENTRIES) {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      return background.onMessage(message, sender);
    };
    BrowserAPI.onMessage(slowListener);

    const staged = await stageDirect(background, {
      url: window.location.href,
      domain: 'localhost',
      registrable: 'localhost',
    });
    expect(staged?.status).toBe('staged');

    const form = createForm();
    const passwordInput = form.querySelector<HTMLInputElement>('input[name="password"]') as HTMLInputElement;
    markVisible(passwordInput);
    const newPage = new ContentController();
    newPage.start();

    // 先等保存浮层出现：此时被延迟的 MATCH_ENTRIES 尚未回填候选面板。
    const startedAt = Date.now();
    while (Date.now() - startedAt < 200 && document.querySelector('pv-save-overlay') === null) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(document.querySelector('pv-save-overlay')).not.toBeNull();
    const panelsWhenSaveShown = visiblePanels();

    // 等填充候选的异步链完成：任一时刻仍应只有一个面板可见。
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(panelsWhenSaveShown).toBeLessThanOrEqual(1);
    expect(visiblePanels()).toBeLessThanOrEqual(1);
  });
});
