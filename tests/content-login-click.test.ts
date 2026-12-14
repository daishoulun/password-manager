import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundController } from '@/background';
import { BrowserAPI } from '@/core/browser';
import { MESSAGE_TYPES, PENDING_MESSAGE_TYPES, type MessageType } from '@/core/constants';
import { requestVault } from '@/core/messages';
import { controller as contentController } from '@/content';
import { installBrowserMock, uninstallBrowserMock } from './__mocks__/browser';

const MASTER_PASSWORD = 'TEST_PLACEHOLDER_MASTER_CLICK';
const SITE_PASSWORD = 'TEST_PLACEHOLDER_PWD_CLICK_001';
const CODE_PLACEHOLDER = 'TEST_PLACEHOLDER_CODE_CLICK';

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

function makeInput(
  type: string,
  options: { name?: string; id?: string; autocomplete?: string; placeholder?: string } = {},
): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  if (options.name) input.name = options.name;
  if (options.id) input.id = options.id;
  if (options.autocomplete) input.setAttribute('autocomplete', options.autocomplete);
  if (options.placeholder) input.setAttribute('placeholder', options.placeholder);
  markVisible(input);
  return input;
}

function makeButton(text: string, type: 'button' | 'submit' = 'button'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = type;
  button.textContent = text;
  markVisible(button);
  return button;
}

function saveHost(): HTMLElement | null {
  return document.querySelector('pv-save-overlay');
}

async function waitForSaveHost(): Promise<HTMLElement> {
  const started = Date.now();
  while (saveHost() === null) {
    if (Date.now() - started > 3000) {
      throw new Error('等待保存浮层超时');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return saveHost() as HTMLElement;
}

async function settle(ms: number = 80): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('JS 登录按钮 click 兜底：不触发标准 submit 的登录页也要提示保存', () => {
  let background: BackgroundController;
  let stageType: MessageType;

  beforeEach(async () => {
    installBrowserMock();
    background = new BackgroundController();
    stageType = PENDING_MESSAGE_TYPES.STAGE;
    BrowserAPI.onMessage((message, sender) => background.onMessage(message, sender));
    await background.bootstrap();
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER_PASSWORD });
    await requestVault(MESSAGE_TYPES.UNLOCK, { password: MASTER_PASSWORD });
    document.body.innerHTML = '';
    contentController.start();
  });

  afterEach(async () => {
    (contentController as unknown as { savePrompt: { dismiss(): void } }).savePrompt.dismiss();
    uninstallBrowserMock();
    document.body.innerHTML = '';
  });

  it('<button type="button">登录</button> 且无 form：点击后弹出保存提示，验证码框不被误认成用户名', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    const code = makeInput('text', { name: 'verificationCode', placeholder: 'Verification Code' });
    const button = makeButton('登录');
    username.value = 'alice-click-1';
    password.value = SITE_PASSWORD;
    code.value = CODE_PLACEHOLDER;
    container.append(username, code, password, button);
    document.body.appendChild(container);

    let submitted = false;
    container.addEventListener('submit', () => {
      submitted = true;
    });
    button.click();

    expect(submitted).toBe(false);
    const host = await waitForSaveHost();
    const text = host.shadowRoot?.textContent ?? '';
    expect(text).toContain('alice-click-1');
    expect(text).not.toContain(CODE_PLACEHOLDER);
    expect(text).not.toContain(SITE_PASSWORD);
  });

  it('用户名框无标识时，紧邻密码的验证码框也不被回退逻辑误选', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'field1' });
    const password = makeInput('password', { name: 'password' });
    const code = makeInput('text', { name: 'verificationCode', placeholder: 'Verification Code' });
    username.value = 'alice-click-fallback';
    password.value = SITE_PASSWORD;
    code.value = CODE_PLACEHOLDER;
    const button = makeButton('登录');
    container.append(username, code, password, button);
    document.body.appendChild(container);

    button.click();
    const host = await waitForSaveHost();
    const text = host.shadowRoot?.textContent ?? '';
    expect(text).toContain('alice-click-fallback');
    expect(text).not.toContain(CODE_PLACEHOLDER);
  });

  it('无文案但 id 含 login 的按钮：click 兜底仍能识别', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-id';
    password.value = SITE_PASSWORD;
    const button = makeButton('Continue');
    button.id = 'loginBtn';
    form.append(username, password, button);
    document.body.appendChild(form);

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('alice-click-id');
  });

  it('非登录按钮点击：不弹保存提示', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-cancel';
    password.value = SITE_PASSWORD;
    const button = makeButton('Cancel');
    form.append(username, password, button);
    document.body.appendChild(form);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  });

  it('form 内 <button type="button">Sign in</button>：点击后弹出保存提示', async () => {
    const form = document.createElement('form');
    const username = makeInput('email', { name: 'email', autocomplete: 'email' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-2';
    password.value = SITE_PASSWORD;
    const button = makeButton('Sign in');
    form.append(username, password, button);
    document.body.appendChild(form);

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('alice-click-2');
  });

  it('click + submit 双触发：只暂存一次、只显示一个保存浮层', async () => {
    const spy = vi.spyOn(background, 'onMessage');
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-3';
    password.value = SITE_PASSWORD;
    const button = makeButton('Login');
    form.append(username, password, button);
    document.body.appendChild(form);

    button.click();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await waitForSaveHost();
    await settle();

    const stages = spy.mock.calls.filter(
      (call) => (call[0] as { type?: MessageType } | undefined)?.type === stageType,
    );
    expect(stages).toHaveLength(1);
    expect(document.querySelectorAll('pv-save-overlay')).toHaveLength(1);
    spy.mockRestore();
  });

  it('button[type=submit] 在无 form 的 JS 登录容器中也按登录按钮识别', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-submit';
    password.value = SITE_PASSWORD;
    const button = makeButton('Login', 'submit');
    container.append(username, password, button);
    document.body.appendChild(container);

    button.click();
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('alice-click-submit');
  });

  it('既有标准 form submit 场景不回归', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    username.value = 'alice-click-4';
    password.value = SITE_PASSWORD;
    form.append(username, password);
    document.body.appendChild(form);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    const host = await waitForSaveHost();
    expect(host.shadowRoot?.textContent).toContain('alice-click-4');
  });

  it('注册页点击登录样式按钮：不弹保存提示', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'newPassword', autocomplete: 'new-password' });
    username.value = 'alice-click-5';
    password.value = SITE_PASSWORD;
    const button = makeButton('Sign in');
    form.append(username, password, button);
    document.body.appendChild(form);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  });

  it('改密页按钮文本含 Login 也不弹：autocomplete=new-password 命中跳过', async () => {
    const container = document.createElement('div');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'newPassword', autocomplete: 'new-password' });
    username.value = 'alice-click-6';
    password.value = SITE_PASSWORD;
    const button = makeButton('Login');
    container.append(username, password, button);
    document.body.appendChild(container);

    button.click();
    await settle();
    expect(saveHost()).toBeNull();
  });

  it('B5 不被破坏：插件填充后点击登录（click + submit）不误弹保存提示', async () => {
    const form = document.createElement('form');
    const username = makeInput('text', { name: 'username', autocomplete: 'username' });
    const password = makeInput('password', { name: 'password', autocomplete: 'current-password' });
    form.append(username, password);
    document.body.appendChild(form);
    contentController.fill(password, username, {
      id: 'entry-fill-click',
      siteName: 'Example',
      domain: 'localhost',
      username: 'alice-click-7',
      password: SITE_PASSWORD,
      notes: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const button = makeButton('Login');
    form.appendChild(button);

    button.click();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    expect(saveHost()).toBeNull();
  });
});
