import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundController } from '@/background';
import { BrowserAPI } from '@/core/browser';
import { MESSAGE_TYPES, PENDING_MESSAGE_TYPES, type MessageType } from '@/core/constants';
import { requestVault } from '@/core/messages';
import { controller as contentController } from '@/content';
import { installBrowserMock, uninstallBrowserMock } from './__mocks__/browser';

/**
 * QA 独立回归（fresh eyes）：贴近 WattsMonitor（dev.hivewallbox.cn）真实登录页结构，
 * 验证「JS/AJAX 登录不派发 submit 时点按钮能弹保存提示」及验证码框排除、去重与安全边界。
 * 所有夹具均为明显占位串，不复述任何真实口令。
 */
const MASTER_PASSWORD = 'TEST_PLACEHOLDER_MASTER_WM';
const SITE_PASSWORD = 'TEST_PLACEHOLDER_PWD_WM_001';
const SITE_PASSWORD_ALT = 'TEST_PLACEHOLDER_PWD_WM_002';
const CODE_PLACEHOLDER = 'TEST_PLACEHOLDER_CODE_WM';
const STAGE_TYPE: MessageType = PENDING_MESSAGE_TYPES.STAGE;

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

interface InputOptions {
  name?: string;
  id?: string;
  autocomplete?: string;
  placeholder?: string;
  className?: string;
  value?: string;
}

function makeInput(type: string, options: InputOptions = {}): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  if (options.name) input.name = options.name;
  if (options.id) input.id = options.id;
  if (options.autocomplete) input.setAttribute('autocomplete', options.autocomplete);
  if (options.placeholder) input.setAttribute('placeholder', options.placeholder);
  if (options.className) input.className = options.className;
  if (options.value !== undefined) input.value = options.value;
  markVisible(input);
  return input;
}

interface ButtonOptions {
  id?: string;
  name?: string;
  value?: string;
  title?: string;
  ariaLabel?: string;
  className?: string;
  role?: string;
}

function makeButton(
  text: string,
  type: 'button' | 'submit' = 'button',
  options: ButtonOptions = {},
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = type;
  button.textContent = text;
  if (options.id) button.id = options.id;
  if (options.name) button.name = options.name;
  if (options.value) button.value = options.value;
  if (options.title) button.title = options.title;
  if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
  if (options.className) button.className = options.className;
  if (options.role) button.setAttribute('role', options.role);
  markVisible(button);
  return button;
}

function makeSubmitInput(value: string): HTMLInputElement {
  const input = makeInput('submit', { value });
  return input;
}

/** 构造 WattsMonitor 风格登录结构：username 仅 placeholder 标识、验证码紧邻密码后、button[type=button]、无 form。 */
function buildWattsMonitorDom(options: { usernamePlaceholder?: string; codePosition?: 'after' | 'before' } = {}): {
  container: HTMLElement;
  username: HTMLInputElement;
  password: HTMLInputElement;
  code: HTMLInputElement;
  button: HTMLButtonElement;
} {
  const container = document.createElement('div');
  const username = makeInput('text', {
    placeholder: options.usernamePlaceholder ?? 'Username',
  });
  const password = makeInput('password', { placeholder: 'Password' });
  const code = makeInput('text', {
    name: 'verificationCode',
    placeholder: 'Verification Code',
  });
  const button = makeButton('Login');
  if (options.codePosition === 'before') {
    container.append(username, code, password, button);
  } else {
    container.append(username, password, code, button);
  }
  document.body.appendChild(container);
  return { container, username, password, code, button };
}

function saveHost(): HTMLElement | null {
  return document.querySelector('pv-save-overlay');
}

async function waitForSaveHost(timeoutMs: number = 3000): Promise<HTMLElement> {
  const started = Date.now();
  while (saveHost() === null) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('等待保存浮层超时');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return saveHost() as HTMLElement;
}

async function settle(ms: number = 90): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 只依赖 vi.spyOn 返回的 mock.calls 结构，避免实例化泛型与 typeof 组合的类型约束问题。 */
interface OnMessageSpyLike {
  mock: { calls: unknown[][] };
}

function stageCallsOf(spy: OnMessageSpyLike): unknown[][] {
  return spy.mock.calls.filter(
    (call) => (call[0] as { type?: MessageType } | undefined)?.type === STAGE_TYPE,
  );
}

function stagePayload(call: unknown[]): Record<string, unknown> {
  return ((call[0] as { payload?: Record<string, unknown> })?.payload ?? {}) as Record<
    string,
    unknown
  >;
}

describe('QA 独立回归：JS 登录按钮 click 兜底与验证码排除（WattsMonitor 真实结构）', () => {
  let background: BackgroundController;

  beforeEach(async () => {
    installBrowserMock();
    background = new BackgroundController();
    BrowserAPI.onMessage((message, sender) => background.onMessage(message, sender));
    await background.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
    document.body.innerHTML = '';
    document.title = 'QA Test Page';
    contentController.start();
  });

  afterEach(async () => {
    (contentController as unknown as { savePrompt: { dismiss(): void } }).savePrompt.dismiss();
    (contentController as unknown as { clearLoginAction(): void }).clearLoginAction();
    (contentController as unknown as { clearLastFilled(): void }).clearLastFilled();
    uninstallBrowserMock();
    document.body.innerHTML = '';
  });

  // ---------- A. WattsMonitor 真实结构 ----------

  it('A1 真实结构点 Login 弹保存提示，验证码值不进用户名/浮层/STAGE，明文不进 DOM', async () => {
    // Arrange：按现场截图建模，用户名只有 placeholder=Username，验证码框紧邻密码框后，button[type=button]，无 form。
    const { username, password, code, button } = buildWattsMonitorDom({
      codePosition: 'after',
    });
    username.value = 'watts-user-01';
    password.value = SITE_PASSWORD;
    code.value = CODE_PLACEHOLDER;
    const spy = vi.spyOn(background, 'onMessage');

    let submitted = false;
    button.addEventListener('submit', () => {
      submitted = true;
    });

    // Act：JS 登录按钮点击（不派发标准 submit）。
    button.click();

    // Assert：浮层弹出，用户名正确，验证码与明文都不出现在浮层和 DOM。
    expect(submitted).toBe(false);
    const host = await waitForSaveHost();
    const overlayText = host.shadowRoot?.textContent ?? '';
    expect(overlayText).toContain('watts-user-01');
    expect(overlayText).not.toContain(CODE_PLACEHOLDER);
    expect(overlayText).not.toContain(SITE_PASSWORD);

    const stages = stageCallsOf(spy);
    expect(stages).toHaveLength(1);
    const payload = stagePayload(stages[0] as unknown[]);
    expect(payload.username).toBe('watts-user-01');
    expect(payload.password).toBe(SITE_PASSWORD);
    expect(JSON.stringify(payload)).not.toContain(CODE_PLACEHOLDER);
    expect(document.body.innerHTML).not.toContain(SITE_PASSWORD);
    spy.mockRestore();
  }, 15000);

  it('A2 用户名框无任何标识时，紧邻密码之前的验证码框不被回退逻辑误选', async () => {
    const { username, password, code, button } = buildWattsMonitorDom({ codePosition: 'before' });
    username.value = 'watts-user-02';
    password.value = SITE_PASSWORD;
    code.value = CODE_PLACEHOLDER;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('watts-user-02');
    expect(host.shadowRoot?.textContent).not.toContain(CODE_PLACEHOLDER);
    const stages = stageCallsOf(spy);
    expect(stages).toHaveLength(1);
    expect(stagePayload(stages[0] as unknown[]).username).toBe('watts-user-02');
    spy.mockRestore();
  }, 15000);

  // ---------- B. 登录按钮识别边界 ----------

  const loginButtonCases: Array<{ name: string; create: () => HTMLElement }> = [
    { name: 'button[type=submit]', create: () => makeButton('Login', 'submit') },
    { name: 'input[type=submit]', create: () => makeSubmitInput('Login') },
    { name: '文案 Login', create: () => makeButton('Login') },
    { name: '文案 Sign in', create: () => makeButton('Sign in') },
    { name: '文案 登录', create: () => makeButton('登录') },
    { name: '文案 登入', create: () => makeButton('登入') },
    { name: 'aria-label 含 login', create: () => makeButton('→', 'button', { ariaLabel: 'login' }) },
    { name: 'title 含 login', create: () => makeButton('→', 'button', { title: 'Login' }) },
    { name: 'id 含 login', create: () => makeButton('Continue', 'button', { id: 'loginBtn' }) },
    { name: 'name 含 login', create: () => makeButton('Continue', 'button', { name: 'login' }) },
    { name: 'class 含 login', create: () => makeButton('Continue', 'button', { className: 'btn-login' }) },
    { name: 'role=button 且文案含 Login', create: () => makeButton('Login', 'button', { role: 'button' }) },
  ];

  it.each(loginButtonCases)('B1 登录按钮识别：$name 点击后弹保存', async ({ create }) => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'btn-user';
    password.value = SITE_PASSWORD;
    const button = create();
    container.append(username, password, button);
    document.body.appendChild(container);

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('btn-user');
  }, 15000);

  it('B2 纯图标按钮（无文案/标识、type=button）不误识别为登录', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'icon-user';
    password.value = SITE_PASSWORD;
    const button = makeButton('🔐');
    container.append(username, password, button);
    document.body.appendChild(container);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  }, 15000);

  const nonLoginCases: Array<{ name: string; create: () => HTMLElement }> = [
    { name: 'type=submit 文案 Sign up', create: () => makeButton('Sign up', 'submit') },
    { name: 'type=submit 文案 Register', create: () => makeButton('Register', 'submit') },
    {
      name: '文案含 Sign in 但同时含 Forgot password',
      create: () => makeButton('Sign in · Forgot password?'),
    },
    { name: 'type=submit 文案 Change password', create: () => makeButton('Change password', 'submit') },
    { name: '文案 找回密码', create: () => makeButton('找回密码') },
  ];

  it.each(nonLoginCases)('B3 非登录按钮：$name 点击不弹', async ({ create }) => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'no-user';
    password.value = SITE_PASSWORD;
    const button = create();
    container.append(username, password, button);
    document.body.appendChild(container);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  }, 15000);

  it('B4 插件保存浮层自身按钮点击不产生第二次 STAGE', async () => {
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'overlay-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    const host = await waitForSaveHost();
    expect(stageCallsOf(spy)).toHaveLength(1);

    // 点击浮层内的“保存”按钮：事件 target 被 retarget 到 host，不应被当作登录动作。
    host.shadowRoot?.querySelector<HTMLButtonElement>('.pv-save-action')?.click();
    await settle();
    expect(stageCallsOf(spy)).toHaveLength(1);
    spy.mockRestore();
  }, 15000);

  // ---------- C. click + submit 双触发去重与窗口边界 ----------

  it('C1 click+submit 双触发：STAGE 恰好 1 次、浮层恰好 1 个、保存后条目不重复', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'dedup-user';
    password.value = SITE_PASSWORD;
    const button = makeButton('Login', 'submit');
    form.append(username, password, button);
    document.body.appendChild(form);
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForSaveHost();
    await settle();

    expect(stageCallsOf(spy)).toHaveLength(1);
    expect(document.querySelectorAll('pv-save-overlay')).toHaveLength(1);

    // 点击保存，验证最终只写入一条，不因双触发重复。
    const before = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    const beforeCount = before.entries.length;
    saveHost()?.shadowRoot?.querySelector<HTMLButtonElement>('.pv-save-action')?.click();
    await settle(150);
    const after = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(after.entries.length).toBe(beforeCount + 1);
    expect(after.entries.filter((entry) => entry.username === 'dedup-user')).toHaveLength(1);
    spy.mockRestore();
  }, 15000);

  it('C2 B5 插件填充后 click+submit（含真实验证码结构）不误弹', async () => {
    const { username, password, code, button } = buildWattsMonitorDom();
    code.value = CODE_PLACEHOLDER;
    // 注意：username 必须留在容器内，确保 click 能提取到完整候选，从而真正验证 B5 抑制而非“缺用户名”。
    username.value = 'b5-user';
    contentController.fill(password, username, {
      id: 'entry-fill-wm',
      siteName: 'Example',
      domain: 'localhost',
      username: 'b5-user',
      password: SITE_PASSWORD,
      notes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    const container = button.parentElement as HTMLElement;
    container.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(saveHost()).toBeNull();
    expect(stageCallsOf(spy)).toHaveLength(0);
    spy.mockRestore();
  }, 15000);

  it('C3 300ms 窗口内相同凭据重复点击只暂存一次', async () => {
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'window-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    button.click();
    button.click();
    await waitForSaveHost();
    await settle();

    expect(stageCallsOf(spy)).toHaveLength(1);
    expect(document.querySelectorAll('pv-save-overlay')).toHaveLength(1);
    spy.mockRestore();
  }, 15000);

  it('C4 300ms 窗口过后相同凭据可再次暂存（证明去重基于窗口而非永久）', async () => {
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'window-expire-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    await waitForSaveHost();
    (contentController as unknown as { savePrompt: { dismiss(): void } }).savePrompt.dismiss();
    await settle(360); // 超过 LOGIN_ACTION_DEDUP_MS=300ms

    button.click();
    await waitForSaveHost();
    await settle();
    expect(stageCallsOf(spy)).toHaveLength(2);
    spy.mockRestore();
  }, 15000);

  it('C5 窗口内凭据变化（不同密码）可再次暂存（去重键含密码指纹）', async () => {
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'changed-pwd-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    await waitForSaveHost();
    (contentController as unknown as { savePrompt: { dismiss(): void } }).savePrompt.dismiss();

    password.value = SITE_PASSWORD_ALT;
    button.click();
    await waitForSaveHost();
    await settle();
    expect(stageCallsOf(spy)).toHaveLength(2);
    spy.mockRestore();
  }, 15000);

  // ---------- D. 抑制路径：Q1 / Q2 ----------

  it('D1 Q2 忽略后，窗口过期再点同一凭据不再弹', async () => {
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'ignore-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(background, 'onMessage');

    button.click();
    const host = await waitForSaveHost();
    host.shadowRoot?.querySelector<HTMLButtonElement>('.pv-save-ignore')?.click();
    await settle();
    expect(stageCallsOf(spy)).toHaveLength(1);
    await settle(360);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
    expect(stageCallsOf(spy)).toHaveLength(1);
    spy.mockRestore();
  }, 15000);

  it('D2 Q1 未解锁时静默：不发 STAGE、不弹保存浮层', async () => {
    // Arrange：换一个未初始化的 background，保持内容脚本点击路径不变。
    uninstallBrowserMock();
    installBrowserMock();
    const lockedBackground = new BackgroundController();
    BrowserAPI.onMessage((message, sender) => lockedBackground.onMessage(message, sender));
    await lockedBackground.bootstrap();
    const { username, password, button } = buildWattsMonitorDom();
    username.value = 'locked-user';
    password.value = SITE_PASSWORD;
    const spy = vi.spyOn(lockedBackground, 'onMessage');

    button.click();
    await settle();

    expect(saveHost()).toBeNull();
    expect(stageCallsOf(spy)).toHaveLength(0);
    spy.mockRestore();
  }, 15000);

  // ---------- E. 作用域边界：多密码框 / 8 层深度 ----------

  it('E1 同一容器出现两个密码框时保守跳过，不弹', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password1 = makeInput('password', { name: 'password1' });
    const password2 = makeInput('password', { name: 'password2' });
    username.value = 'multi-user';
    password1.value = SITE_PASSWORD;
    password2.value = SITE_PASSWORD_ALT;
    const button = makeButton('Login');
    container.append(username, password1, password2, button);
    document.body.appendChild(container);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  }, 15000);

  it('E2 密码框在按钮第 8 层祖先内：仍能定位作用域并弹保存', async () => {
    // body > L8 > L7 > ... > L1 > button，用户名/密码放在 L8（第 8 层祖先）。
    const levels: HTMLElement[] = [];
    let parent: HTMLElement = document.body;
    for (let index = 0; index < 8; index += 1) {
      const level = document.createElement('div');
      parent.appendChild(level);
      levels.push(level);
      parent = level;
    }
    const button = makeButton('Login');
    parent.appendChild(button); // L1
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'depth8-user';
    password.value = SITE_PASSWORD;
    levels[0]?.append(username, password); // L8

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('depth8-user');
  }, 15000);

  it('E3 密码框在按钮第 9 层祖先（超出 8 层上限）：不弹，保守跳过', async () => {
    // body > L9 > L8 > ... > L1 > button，用户名/密码放在 L9（第 9 层祖先）。
    const layer9 = document.createElement('div');
    document.body.appendChild(layer9);
    let parent: HTMLElement = layer9;
    for (let index = 0; index < 8; index += 1) {
      const level = document.createElement('div');
      parent.appendChild(level);
      parent = level;
    }
    const button = makeButton('Login');
    parent.appendChild(button); // L1
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'depth9-user';
    password.value = SITE_PASSWORD;
    layer9.append(username, password);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  }, 15000);

  // ---------- F. 标准 form 不回归 ----------

  it('F1 既有标准 form submit 路径仍能弹保存', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'standard-user';
    password.value = SITE_PASSWORD;
    form.append(username, password);
    document.body.appendChild(form);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('standard-user');
  }, 15000);
});
