import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundController } from '@/background';
import type { PendingStore } from '@/background/pending-store';
import { BrowserAPI } from '@/core/browser';
import { MESSAGE_TYPES, PENDING_MESSAGE_TYPES, STORAGE_KEYS, type MessageType } from '@/core/constants';
import { createVaultMessage, requestVault } from '@/core/messages';
import type { EncryptedPayload, StageResult } from '@/core/types';
import { ContentController, controller as bootstrappedPage } from '@/content';
import { SaveOverlay } from '@/content/overlay';
import { type SaveCandidate } from '@/content/save-fields';
import { SavePromptController } from '@/content/save-prompt';
import { installBrowserMock, uninstallBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

/** QA 独立夹具：全部为明显占位串，不复用任何真实口令。 */
const QA_MASTER = 'TEST_PLACEHOLDER_MASTER_QA3';
const QA_PASSWORD = 'TEST_PLACEHOLDER_PWD_QA3';
const QA_PASSWORD_B = 'TEST_PLACEHOLDER_PWD_QA3_SECOND';
const SENDER_TAB_7 = { id: 'mock', tab: { id: 7 } };

interface RecordedIpc {
  type: string;
  payload: unknown;
  sender: unknown;
}

async function waitFor(predicate: () => boolean, timeoutMs: number = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('TEST_PLACEHOLDER_TIMEOUT_WAITING_CONDITION');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function waitForEntries(expected: number): Promise<void> {
  const started = Date.now();
  for (;;) {
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    if (listed.entries.length >= expected) {
      return;
    }
    if (Date.now() - started > 5000) {
      throw new Error('TEST_PLACEHOLDER_TIMEOUT_WAITING_ENTRIES');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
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

function createLoginForm(password: string = QA_PASSWORD): HTMLFormElement {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  const userInput = document.createElement('input');
  userInput.type = 'text';
  userInput.name = 'username';
  userInput.setAttribute('autocomplete', 'username');
  userInput.value = 'alice';
  const passwordInput = document.createElement('input');
  passwordInput.type = 'password';
  passwordInput.name = 'password';
  passwordInput.setAttribute('autocomplete', 'current-password');
  passwordInput.value = password;
  form.append(userInput, passwordInput);
  document.body.appendChild(form);
  markVisible(userInput);
  markVisible(passwordInput);
  return form;
}

function saveHost(): HTMLElement | null {
  return document.querySelector('pv-save-overlay');
}

function clickSave(host: HTMLElement): void {
  const button = host.shadowRoot?.querySelector<HTMLButtonElement>('.pv-save-action');
  expect(button).not.toBeNull();
  (button as HTMLButtonElement).click();
}

function pendingStoreOf(background: BackgroundController): PendingStore {
  return (background as unknown as { pendingStore: PendingStore }).pendingStore;
}

async function stageDirect(
  background: BackgroundController,
  overrides: Record<string, unknown> = {},
  sender: unknown = SENDER_TAB_7,
): Promise<{ ok: boolean; data?: StageResult; errorCode?: string }> {
  const payload = {
    url: 'https://www.example.com/login',
    domain: 'www.example.com',
    registrable: 'example.com',
    siteName: 'QA Example',
    username: 'alice',
    password: QA_PASSWORD,
    maskedLength: QA_PASSWORD.length,
    mode: 'create',
    ...overrides,
  };
  const response = await background.onMessage(
    createVaultMessage(PENDING_MESSAGE_TYPES.STAGE, payload as never),
    sender,
  );
  return response as { ok: boolean; data?: StageResult; errorCode?: string };
}

describe('QA 独立验证：跳转后保存核心路径与明文红线', () => {
  let env: MockBrowserEnvironment;
  let background: BackgroundController;
  let ipc: RecordedIpc[];

  beforeEach(async () => {
    env = installBrowserMock();
    background = new BackgroundController();
    ipc = [];
    BrowserAPI.onMessage((message, sender) => {
      const envelope = message as { type?: string; payload?: unknown };
      ipc.push({ type: envelope.type ?? '', payload: envelope.payload, sender });
      return background.onMessage(message, sender);
    });
    await background.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: QA_MASTER });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: QA_MASTER });
    document.title = 'QA Login';
    window.history.replaceState({}, '', '/login');
    ipc.length = 0;
    // 模块级 content 实例即“旧页面”，它的 submit 监听在模块加载时已注册。
    bootstrappedPage.start();
  });

  afterEach(() => {
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
    vi.restoreAllMocks();
    uninstallBrowserMock();
  });

  it('跨 content 实例整页跳转：旧页 submit 暂存 → 旧 DOM 销毁 → 新页 QUERY 弹浮层 → 点击保存写入正确密码', async () => {
    // Arrange：旧页面提交（不 preventDefault），等待快速路径浮层出现。
    const oldForm = createLoginForm();
    oldForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => saveHost() !== null);
    const oldHost = saveHost() as HTMLElement;
    expect(oldHost.shadowRoot?.textContent).not.toContain(QA_PASSWORD);
    expect(ipc.filter((call) => call.type === PENDING_MESSAGE_TYPES.STAGE)).toHaveLength(1);

    // Act：模拟真实整页导航——pagehide 销毁旧 content 世界与旧 DOM。
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    expect(document.body.contains(oldHost)).toBe(false);
    expect(saveHost()).toBeNull();
    window.history.pushState({}, '', '/welcome');

    // 新页面：全新 ContentController 实例，从 start() 重新查询并弹层。
    const newPage = new ContentController();
    newPage.start();
    await waitFor(() => saveHost() !== null);
    const newHost = saveHost() as HTMLElement;
    expect(newHost).not.toBe(oldHost);

    const root = newHost.shadowRoot as ShadowRoot;
    expect(root.textContent).toContain('•'.repeat(QA_PASSWORD.length));
    expect(root.textContent).not.toContain(QA_PASSWORD);
    const panel = root.querySelector<HTMLElement>('.pv-save-panel');
    // 成功页无密码框：锚点为空时居中显示。
    expect(panel?.style.left).toBe('calc(50% - 140px)');
    expect(panel?.style.top).toBe('24px');

    // 记录新页 QUERY 返回的句柄，供幂等断言使用。
    const beforeDecide = await requestVault(PENDING_MESSAGE_TYPES.QUERY, {
      url: window.location.href,
    });
    const stagedId = beforeDecide.pending?.pendingId ?? '';
    expect(stagedId).not.toBe('');

    // 新页浮层点击保存：解密走 background 既有写入链路落盘。
    clickSave(newHost);
    await waitForEntries(1);

    // Assert：密码可用且正确，且只写一次。
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    const detail = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: listed.entries[0].id });
    expect(detail.entry.password).toBe(QA_PASSWORD);
    expect(JSON.stringify(env.store.get(STORAGE_KEYS.DATA))).not.toContain(QA_PASSWORD);
    expect([...env.store.keys()].sort()).toEqual(
      [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
    );

    const writes = ipc.filter((call) =>
      ['CREATE_ENTRY', 'UPDATE_ENTRY'].includes(call.type),
    );
    expect(writes).toHaveLength(0); // 写路径只在 background 进程内，不回到 content IPC。
    const second = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: stagedId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(second).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
  });

  it('快速路径：跳转前确认后，新页面实例的 QUERY 不重复提示且条目不重复', async () => {
    // 用独立的 SavePromptController 模拟两个 content 世界，避免共享 document 上残留监听器。
    const requester = <T>(type: MessageType, payload?: unknown): Promise<T> =>
      requestVault(type, payload as never) as Promise<T>;
    const makeController = (): SavePromptController =>
      new SavePromptController({
        request: requester,
        createOverlay: (anchor) => new SaveOverlay(anchor),
      });
    const oldPage = makeController();
    const passwordInput = document.createElement('input');
    passwordInput.type = 'password';
    document.body.appendChild(passwordInput);
    markVisible(passwordInput);
    const candidate = {
      form: document.createElement('form'),
      passwordInput,
      usernameInput: null,
      username: 'alice',
      password: QA_PASSWORD,
      domain: 'localhost',
      registrable: 'localhost',
      siteName: document.title,
    } as SaveCandidate;

    await oldPage.stageAndPrompt(candidate);
    await waitFor(() => saveHost() !== null);
    clickSave(saveHost() as HTMLElement);
    await waitForEntries(1);

    // 模拟跳转：旧 DOM 销毁、新页面控制器只做一次 QUERY。
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '';
    window.history.pushState({}, '', '/welcome');

    const newPage = makeController();
    await newPage.queryAndPrompt(requester, null);
    const query = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: window.location.href });
    expect(query.pending).toBeNull();
    expect(saveHost()).toBeNull();
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
  });

  it('明文红线：STAGE 之外所有外部 IPC、QUERY view、Shadow DOM、storage 均不含明文', async () => {
    const staged = await requestVault(PENDING_MESSAGE_TYPES.STAGE, {
      url: window.location.href,
      domain: 'localhost',
      registrable: 'localhost',
      siteName: document.title,
      username: 'alice',
      password: QA_PASSWORD,
      maskedLength: QA_PASSWORD.length,
      mode: 'create',
    });
    expect(staged.status).toBe('staged');
    if (staged.status !== 'staged') {
      return;
    }
    const overlay = new SaveOverlay(null);
    overlay.show(staged.view, {
      onSave: () => undefined,
      onIgnore: () => undefined,
      onDismiss: () => undefined,
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const leaks = ipc.filter((call) => JSON.stringify(call.payload ?? '').includes(QA_PASSWORD));
    expect(leaks).toHaveLength(1);
    expect(leaks[0]?.type).toBe(PENDING_MESSAGE_TYPES.STAGE);

    const decidePayload = JSON.stringify(
      ipc.find((call) => call.type === PENDING_MESSAGE_TYPES.DECIDE)?.payload ?? null,
    );
    expect(decidePayload).not.toContain('password');
    expect(decidePayload).not.toContain(QA_PASSWORD);

    const query = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: window.location.href });
    const queryText = JSON.stringify(query);
    expect(queryText).not.toContain(QA_PASSWORD);
    expect(queryText).not.toContain('sealedPassword');
    expect(queryText).not.toContain('authTag');
    expect(queryText).not.toContain('"ct"');

    const pending = pendingStoreOf(background).get(staged.pendingId);
    expect(pending).toBeDefined();
    const sealed = (pending as { sealedPassword: EncryptedPayload }).sealedPassword;
    expect(sealed).toMatchObject({ v: 1, alg: 'AES-256-GCM' });
    expect(sealed.iv).toHaveLength(16);
    expect(sealed.authTag).toHaveLength(24);
    expect(JSON.stringify(pending)).not.toContain(QA_PASSWORD);

    expect(document.body.innerHTML).not.toContain(QA_PASSWORD);
    const shadows = Array.from(document.querySelectorAll('pv-save-overlay, pv-vault-overlay'));
    for (const host of shadows) {
      expect(host.shadowRoot?.textContent ?? '').not.toContain(QA_PASSWORD);
      expect(host.shadowRoot?.innerHTML ?? '').not.toContain(QA_PASSWORD);
    }
    expect(JSON.stringify([...env.store.entries()])).not.toContain(QA_PASSWORD);

    const logged = [...logSpy.mock.calls, ...infoSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .map((args) => args.map(String).join(' '))
      .join('\n');
    expect(logged).not.toContain(QA_PASSWORD);
    overlay.dismiss();
  });

  it('tabId 隔离与 sender 回退：tab8 不能消费 tab7；无 sender 的回退 tab0 亦不能跨 tab 消费', async () => {
    const staged7 = await stageDirect(background);
    expect(staged7.data?.status).toBe('staged');
    if (staged7.data?.status !== 'staged') {
      return;
    }

    const tab8Query = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' }),
      { id: 'mock', tab: { id: 8 } },
    );
    expect(tab8Query).toMatchObject({ ok: true, data: { pending: null } });
    const tab8Decide = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged7.data.pendingId,
        decision: 'save',
      }),
      { id: 'mock', tab: { id: 8 } },
    );
    expect(tab8Decide).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });

    // sender 缺失 → 回退 tab0；该 pending 必须只属于 tab0。
    const staged0 = await stageDirect(
      background,
      { username: 'tabzero', password: QA_PASSWORD_B },
      null,
    );
    expect(staged0.data?.status).toBe('staged');
    const tab7QueryForZero = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' }),
      SENDER_TAB_7,
    );
    expect((tab7QueryForZero.data as { pending: { username: string } | null }).pending?.username).toBe('alice');
    const tab0QueryForZero = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://example.com/home' }),
      undefined,
    );
    expect((tab0QueryForZero.data as { pending: { username: string } | null }).pending?.username).toBe('tabzero');

    // sender 对象存在但没有 tab：暂存类消息必须拒绝，不能落回 tab0。
    const noTab = await stageDirect(background, { username: 'notab' }, { id: 'extension' });
    expect(noTab).toMatchObject({ ok: false, errorCode: 'VALIDATION_ERROR' });

    const decided = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged7.data.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(decided).toMatchObject({ ok: true });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0].username).toBe('alice');
  });

  it('设计风险探针：重复提交不同密码时当前去重会复用首个暂存项（记录现状，非认可）', async () => {
    const first = await stageDirect(background);
    const second = await stageDirect(background, {
      password: QA_PASSWORD_B,
      maskedLength: QA_PASSWORD_B.length,
    });
    expect(first.data?.status).toBe('staged');
    expect(second.data?.status).toBe('staged');
    if (first.data?.status !== 'staged' || second.data?.status !== 'staged') {
      return;
    }
    // 架构 §3.2 步骤 4 规定按 (tabId, registrable, username) 复用，不比较密码。
    expect(second.data.pendingId).toBe(first.data.pendingId);
    expect(second.data.view.maskedLength).toBe(QA_PASSWORD.length);

    await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: first.data.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    const detail = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: listed.entries[0].id });
    expect(detail.entry.password).toBe(QA_PASSWORD);
  });

  it('防钓鱼与同 eTLD+1：evil 域不返回 view；www → app 子域可消费；同 pendingId 二次 DECIDE 只写一次', async () => {
    const staged = (await stageDirect(background)).data;
    expect(staged?.status).toBe('staged');
    if (!staged || staged.status !== 'staged') {
      return;
    }

    for (const evil of ['https://evil-example.com/login', 'https://example.com.evil.test/login']) {
      const query = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: evil });
      expect(query.pending).toBeNull();
    }
    const good = await requestVault(PENDING_MESSAGE_TYPES.QUERY, { url: 'https://app.example.com/welcome' });
    expect(good.pending?.pendingId).toBe(staged.pendingId);

    const first = await requestVault(PENDING_MESSAGE_TYPES.DECIDE, {
      pendingId: staged.pendingId,
      decision: 'update',
    });
    expect(first).toEqual({ ok: true });
    const second = await background.onMessage(
      createVaultMessage(PENDING_MESSAGE_TYPES.DECIDE, {
        pendingId: staged.pendingId,
        decision: 'save',
      }),
      SENDER_TAB_7,
    );
    expect(second).toMatchObject({ ok: false, errorCode: 'NOT_FOUND' });
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
  });
});
