import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundController } from '@/background';
import { BrowserAPI } from '@/core/browser';
import { CIPHER, KDF, MESSAGE_TYPES, STORAGE_KEYS, type MessageType } from '@/core/constants';
import { requestVault } from '@/core/messages';
import type { EncryptedPayload } from '@/core/types';
import { installBrowserMock, uninstallBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

const MASTER_PASSWORD = 'TEST_PLACEHOLDER_MASTER_001';
const SITE_PASSWORD = 'TEST_PLACEHOLDER_PWD_001';
const OLD_PASSWORD = 'TEST_PLACEHOLDER_OLD_PWD_001';
const WRITE_TYPES: MessageType[] = [MESSAGE_TYPES.CREATE_ENTRY, MESSAGE_TYPES.UPDATE_ENTRY];

/** 轮询等待异步流程完成；不依赖任何测试库扩展。 */
async function waitFor(predicate: () => boolean, timeoutMs: number = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('等待条件超时');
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

function createLoginForm(username: string = 'alice'): HTMLFormElement {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  const userInput = document.createElement('input');
  userInput.type = 'text';
  userInput.name = 'username';
  userInput.setAttribute('autocomplete', 'username');
  userInput.value = username;
  const passwordInput = document.createElement('input');
  passwordInput.type = 'password';
  passwordInput.name = 'password';
  passwordInput.setAttribute('autocomplete', 'current-password');
  passwordInput.value = SITE_PASSWORD;
  form.append(userInput, passwordInput);
  document.body.appendChild(form);
  markVisible(userInput);
  markVisible(passwordInput);
  return form;
}

function submitForm(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function saveHost(): HTMLElement | null {
  return document.querySelector('pv-save-overlay');
}

function clickSaveOrUpdate(): void {
  const host = saveHost();
  expect(host).not.toBeNull();
  const root = (host as HTMLElement).shadowRoot as ShadowRoot;
  const button = root.querySelector<HTMLButtonElement>('.pv-save-action');
  expect(button).not.toBeNull();
  (button as HTMLButtonElement).click();
}

function clickIgnore(): void {
  const host = saveHost();
  expect(host).not.toBeNull();
  const root = (host as HTMLElement).shadowRoot as ShadowRoot;
  const button = root.querySelector<HTMLButtonElement>('.pv-save-ignore');
  expect(button).not.toBeNull();
  (button as HTMLButtonElement).click();
}

function assertOnlyThreeStorageKeys(env: MockBrowserEnvironment): void {
  expect([...env.store.keys()].sort()).toEqual(
    [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
  );
}

describe('保存提示端到端集成', () => {
  let env: MockBrowserEnvironment;
  let background: BackgroundController;
  let onMessageSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    env = installBrowserMock();
    background = new BackgroundController();
    onMessageSpy = vi.spyOn(background, 'onMessage');
    BrowserAPI.onMessage((message) => background.onMessage(message));
    await background.bootstrap();
    const { controller } = await import('@/content');
    // 若模块加载时 readyState 仍为 loading，自举会延后；显式 start 保证 submit 监听已注册。
    // 重复注册也安全：状态机会丢弃第二次同步 submit。
    controller.start();
  });

  afterEach(() => {
    uninstallBrowserMock();
    document.body.innerHTML = '';
  });

  async function setupUnlockedVault(): Promise<void> {
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
  }

  function writtenMessageTypes(): MessageType[] {
    return onMessageSpy.mock.calls
      .map((call) => (call[0] as { type?: MessageType } | undefined)?.type)
      .filter((type): type is MessageType => typeof type === 'string' && WRITE_TYPES.includes(type));
  }

  it('新增流程：提交后弹保存浮层，确认后 pv.data 只含密文且新增一条', async () => {
    await setupUnlockedVault();
    const form = createLoginForm();
    submitForm(form);
    await waitFor(() => saveHost() !== null);

    const host = saveHost() as HTMLElement;
    const root = host.shadowRoot as ShadowRoot;
    expect(root.textContent).toContain('是否保存此密码？');
    expect(root.textContent).not.toContain(SITE_PASSWORD);
    expect(document.body.innerHTML).not.toContain(SITE_PASSWORD);

    clickSaveOrUpdate();
    await waitFor(() => writtenMessageTypes().includes(MESSAGE_TYPES.CREATE_ENTRY));
    await waitFor(() => saveHost() === null);

    const payload = env.store.get(STORAGE_KEYS.DATA) as EncryptedPayload;
    expect(payload.v).toBe(CIPHER.VERSION);
    expect(payload.alg).toBe('AES-256-GCM');
    expect(JSON.stringify(payload)).not.toContain(SITE_PASSWORD);
    expect(payload.ct).not.toContain(SITE_PASSWORD);

    const meta = env.store.get(STORAGE_KEYS.META) as { kdf: { iterations: number } };
    expect(meta.kdf.iterations).toBe(KDF.ITERATIONS);
    assertOnlyThreeStorageKeys(env);

    const listed = await requestVault<typeof MESSAGE_TYPES.LIST_ENTRIES>(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed?.entries).toHaveLength(1);
    expect(listed?.entries[0]?.username).toBe('alice');
  });

  it('更新流程：同域同用户名（忽略大小写）确认后条目数不变且只改密码', async () => {
    await setupUnlockedVault();
    await requestVault(MESSAGE_TYPES.CREATE_ENTRY, {
      entry: {
        siteName: 'Existing',
        domain: 'localhost',
        username: 'ALICE',
        password: OLD_PASSWORD,
        notes: '',
      },
    });
    // 预置条目本身是一次 CREATE_ENTRY，清零计数后再断言保存流程只发 UPDATE_ENTRY。
    onMessageSpy.mockClear();

    const form = createLoginForm('alice');
    submitForm(form);
    await waitFor(() => saveHost() !== null);
    const root = (saveHost() as HTMLElement).shadowRoot as ShadowRoot;
    expect(root.textContent).toContain('更新已保存的密码？');
    expect(root.textContent).not.toContain(SITE_PASSWORD);

    clickSaveOrUpdate();
    await waitFor(() => writtenMessageTypes().includes(MESSAGE_TYPES.UPDATE_ENTRY));
    await waitFor(() => saveHost() === null);

    expect(writtenMessageTypes()).not.toContain(MESSAGE_TYPES.CREATE_ENTRY);
    const listed = await requestVault<typeof MESSAGE_TYPES.LIST_ENTRIES>(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed?.entries).toHaveLength(1);
    expect(listed?.entries[0]?.username).toBe('ALICE');
    const detail = await requestVault<typeof MESSAGE_TYPES.GET_ENTRY>(MESSAGE_TYPES.GET_ENTRY, {
      id: listed?.entries[0]?.id ?? '',
    });
    expect(detail?.entry.password).toBe(SITE_PASSWORD);
    expect(JSON.stringify(env.store.get(STORAGE_KEYS.DATA))).not.toContain(SITE_PASSWORD);
    assertOnlyThreeStorageKeys(env);
  });

  it('未初始化/未解锁：静默跳过，零保存浮层、零写消息', async () => {
    // 基线 core/vault 的异步 persist 队列可能把上一个用例的密文延迟写入新注入的存储适配器；
    // 先等待其落定，再用快照对比证明本次「锁定态 submit」本身未触发任何写入。
    await new Promise((resolve) => setTimeout(resolve, 80));
    const storeBeforeSubmit = [...env.store.keys()].sort();

    const form = createLoginForm();
    submitForm(form);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(saveHost()).toBeNull();
    // 等待可能存在的异步状态查询完成，再断言没有任何写消息。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(writtenMessageTypes()).toHaveLength(0);
    expect([...env.store.keys()].sort()).toEqual(storeBeforeSubmit);
  });

  it('忽略后本次会话同账号不再提示，且不产生任何写消息', async () => {
    await setupUnlockedVault();
    submitForm(createLoginForm());
    await waitFor(() => saveHost() !== null);
    clickIgnore();
    await waitFor(() => saveHost() === null);

    submitForm(createLoginForm());
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(saveHost()).toBeNull();
    expect(writtenMessageTypes()).toHaveLength(0);
    assertOnlyThreeStorageKeys(env);
  });

  it('安全：掩码点数量等于真实长度，浮层 DOM 与存储均无明文', async () => {
    await setupUnlockedVault();
    // 使用与「忽略」用例不同的账号，避免页面会话级忽略键影响断言。
    submitForm(createLoginForm('bob'));
    await waitFor(() => saveHost() !== null);
    const root = (saveHost() as HTMLElement).shadowRoot as ShadowRoot;
    expect(root.textContent).toContain('•'.repeat(SITE_PASSWORD.length));
    expect(root.textContent).not.toContain(SITE_PASSWORD);
    clickSaveOrUpdate();
    await waitFor(() => writtenMessageTypes().includes(MESSAGE_TYPES.CREATE_ENTRY));
    expect(JSON.stringify([...env.store.values()])).not.toContain(SITE_PASSWORD);
  });
});
