import { beforeEach, describe, expect, it } from 'vitest';
import type { EntrySummary } from '@/core/types';
import {
  buildIgnoreKey,
  buildSiteName,
  extractSaveCandidate,
  fingerprintPassword,
  LAST_FILLED_TTL_MS,
  maskPassword,
  matchesRecentFill,
  pickUpdateTarget,
  shouldSkipForm,
  type LastFilledRecord,
  type SaveCandidate,
} from '@/content/save-fields';

/** 全部夹具仅使用明显占位串，不复述任何看似真实口令的内容。 */
const PLACEHOLDER_PASSWORD = 'TEST_PLACEHOLDER_PWD_QA_01';
const PAGE_HREF = 'https://www.example.com/login';
const PAGE_TITLE = '示例登录页';

interface RectOptions {
  width?: number;
  height?: number;
}

function setRect(element: HTMLElement, options: RectOptions = {}): void {
  const width = options.width ?? 200;
  const height = options.height ?? 24;
  element.getBoundingClientRect = (): DOMRect =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
}

/**
 * jsdom 不做真实布局，display:none 仍会给出默认矩形。
 * 这里按浏览器语义「display:none 时矩形为零」显式模拟，以便验证可见性过滤。
 */
function setBrowserLikeVisibility(element: HTMLElement, hidden: boolean = false): void {
  if (hidden) {
    element.style.display = 'none';
    setRect(element, { width: 0, height: 0 });
    return;
  }
  element.style.display = '';
  setRect(element);
}

function formWith(...inputs: HTMLInputElement[]): HTMLFormElement {
  document.body.innerHTML = '';
  const form = document.createElement('form');
  form.append(...inputs);
  document.body.appendChild(form);
  inputs.forEach((input) => setBrowserLikeVisibility(input));
  return form;
}

function textInput(name: string, value: string = 'alice'): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'text';
  input.name = name;
  input.value = value;
  return input;
}

function passwordInput(value: string = PLACEHOLDER_PASSWORD): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'password';
  input.name = 'password';
  input.value = value;
  return input;
}

function summary(id: string, domain: string, username: string, updatedAt: string): EntrySummary {
  return { id, siteName: 'Example', domain, username, updatedAt };
}

function candidateOf(form: HTMLFormElement, submitter: HTMLElement | null = null): SaveCandidate | null {
  return extractSaveCandidate(form, submitter, { href: PAGE_HREF, title: PAGE_TITLE });
}

describe('QA 补测：字段提取边界（REQ-S01 / B3 / B8）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('type=email 且无 autocomplete 的用户名框仍按 name 启发式提取', () => {
    const email = document.createElement('input');
    email.type = 'email';
    email.name = 'email_address';
    email.value = 'alice@example.com';
    const form = formWith(email, passwordInput());
    expect(candidateOf(form)?.username).toBe('alice@example.com');
  });

  it('current-password 带额外 token 不阻断；用户名 autocomplete=off 靠 name 兜底', () => {
    const username = textInput('username');
    username.setAttribute('autocomplete', 'off');
    const password = passwordInput();
    password.setAttribute('autocomplete', 'current-password webauthn');
    const form = formWith(username, password);
    expect(candidateOf(form)?.password).toBe(PLACEHOLDER_PASSWORD);
    expect(candidateOf(form)?.username).toBe('alice');
  });

  it('密码框位于用户名框之前时，靠用户名字段特征仍可提取', () => {
    const username = textInput('user-name');
    username.setAttribute('autocomplete', 'username');
    const form = formWith(passwordInput(), username);
    expect(candidateOf(form)?.usernameInput).toBe(username);
    expect(candidateOf(form)?.password).toBe(PLACEHOLDER_PASSWORD);
  });

  it('密码框之前的无特征文本框可作为用户名兜底，超过 5 个间隔则跳过', () => {
    const anonymous = textInput('field');
    const near = formWith(anonymous, passwordInput());
    expect(candidateOf(near)?.usernameInput).toBe(anonymous);

    const blockers: HTMLInputElement[] = [];
    for (let index = 0; index < 6; index += 1) {
      const hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = `hidden_${index}`;
      blockers.push(hidden);
    }
    const far = formWith(anonymous, ...blockers, passwordInput());
    expect(candidateOf(far)).toBeNull();
  });

  it('display:none 的确认密码框不计入可见密码框数量，登录候选仍有效', () => {
    const hiddenConfirm = passwordInput(PLACEHOLDER_PASSWORD);
    hiddenConfirm.name = 'confirm_password';
    const form = formWith(textInput('username'), passwordInput(), hiddenConfirm);
    setBrowserLikeVisibility(hiddenConfirm, true);
    expect(shouldSkipForm(form, null)).toBe(false);
    expect(candidateOf(form)?.password).toBe(PLACEHOLDER_PASSWORD);
  });

  it('display:none 的用户名框被跳过；表单外密码框不参与数量判定', () => {
    const hiddenUser = textInput('username');
    const hiddenForm = formWith(hiddenUser, passwordInput());
    setBrowserLikeVisibility(hiddenUser, true);
    expect(candidateOf(hiddenForm)).toBeNull();

    const visibleForm = formWith(textInput('username'), passwordInput());
    const outside = passwordInput();
    document.body.appendChild(outside);
    setBrowserLikeVisibility(outside);
    expect(shouldSkipForm(visibleForm, null)).toBe(false);
    expect(candidateOf(visibleForm)?.passwordInput).not.toBe(outside);
  });

  it('无效 href（空串）不产生候选', () => {
    const form = formWith(textInput('username'), passwordInput());
    expect(
      extractSaveCandidate(form, null, { href: '', title: PAGE_TITLE }),
    ).toBeNull();
  });

  it('站点名对超长 Unicode 标题按 100 字符截断且不改变原文内容', () => {
    const longTitle = `  ${'登录'.repeat(80)}  `;
    expect(buildSiteName(longTitle, 'example.com')).toHaveLength(100);
    expect(buildSiteName(' \n\t ', 'example.com')).toBe('example.com');
  });
});

describe('QA 补测：跳过信号（REQ-S06 / A7 / B1 / B2）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  type SkipMutator = (form: HTMLFormElement, submitter: HTMLButtonElement) => void;
  const skipCases: Array<[string, SkipMutator]> = [
    ['form.id', (form) => { form.id = 'registration-form'; }],
    ['form.name', (form) => { form.name = 'sign-up'; }],
    ['form.action', (form) => { form.setAttribute('action', '/reset-password'); }],
    ['input.name', (form) => {
      const input = textInput('forgot_password');
      form.appendChild(input);
      setBrowserLikeVisibility(input);
    }],
    ['submitter.value', (_form, submitter) => {
      submitter.value = 'Recover account';
    }],
  ];

  it.each(skipCases)('否定信号来自 %s 时跳过', (_label, mutate) => {
    const username = textInput('username');
    const password = passwordInput();
    password.setAttribute('autocomplete', 'current-password');
    const form = formWith(username, password);
    const submitter = document.createElement('button');
    submitter.type = 'submit';
    form.appendChild(submitter);
    mutate(form, submitter);
    expect(candidateOf(form, submitter)).toBeNull();
  });

  it.each(['new-password', 'NEW-PASSWORD', 'new-password webauthn', 'signup', 'sign-up', 'register'])(
    'autocomplete 分词 %s 命中即跳过',
    (value) => {
      const username = textInput('username');
      const password = passwordInput();
      password.setAttribute('autocomplete', value);
      const form = formWith(username, password);
      expect(candidateOf(form)).toBeNull();
    },
  );

  it('正常登录页的 login/signin 字样、按钮文案 Sign In 不得被误杀', () => {
    const username = textInput('login');
    username.setAttribute('autocomplete', 'username');
    const password = passwordInput();
    password.setAttribute('autocomplete', 'current-password');
    const form = formWith(username, password);
    form.id = 'signin-form';
    form.name = 'login-form';
    form.setAttribute('action', '/login');
    const submitter = document.createElement('button');
    submitter.type = 'submit';
    submitter.value = 'Sign In';
    form.appendChild(submitter);
    expect(shouldSkipForm(form, submitter)).toBe(false);
    expect(candidateOf(form, submitter)?.username).toBe('alice');
  });

  it('双可见密码框（注册确认密码）一律跳过', () => {
    const confirm = passwordInput();
    confirm.name = 'confirm_password';
    const form = formWith(textInput('username'), passwordInput(), confirm);
    expect(candidateOf(form)).toBeNull();
  });
});

describe('QA 补测：更新判定 / 忽略键 / 掩码 / 指纹（Q2 / Q3 / 3.6）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('www.example.com 与 example.com 视为同域；evil-example.com 绝不更新', () => {
    const entries = [
      summary('same', 'www.example.com', 'alice', '2026-01-01T00:00:00.000Z'),
      summary('evil', 'evil-example.com', 'alice', '2026-09-01T00:00:00.000Z'),
    ];
    expect(pickUpdateTarget(entries, 'example.com', 'ALICE')?.id).toBe('same');
    expect(pickUpdateTarget([entries[1] as EntrySummary], 'example.com', 'alice')).toBeNull();
  });

  it('同域不同账号走新增；多条同账号即便数组乱序也取 updatedAt 最近', () => {
    const entries = [
      summary('mid', 'example.com', 'Alice', '2026-05-01T00:00:00.000Z'),
      summary('bob', 'example.com', 'bob', '2026-12-01T00:00:00.000Z'),
      summary('new', 'example.com', 'ALICE', '2026-11-01T00:00:00.000Z'),
    ];
    expect(pickUpdateTarget(entries, 'example.com', 'alice')?.id).toBe('new');
    expect(pickUpdateTarget(entries, 'example.com', 'carol')).toBeNull();
  });

  it('不同公共后缀的近似域名不得互相匹配', () => {
    expect(pickUpdateTarget(
      [summary('other', 'notexample.co.uk', 'alice', '2026-01-01T00:00:00.000Z')],
      'example.co.uk',
      'alice',
    )).toBeNull();
  });

  it('忽略键对用户名大小写与首尾空白不敏感', () => {
    expect(buildIgnoreKey('example.com', '  ALICE ')).toBe('example.com::alice');
    expect(buildIgnoreKey('example.com', 'alice')).toBe(buildIgnoreKey('example.com', 'Alice'));
  });

  it('掩码长度按整数下限生成，非有限值返回空串', () => {
    expect(maskPassword(3.9)).toBe('•••');
    expect(maskPassword(Number.NaN)).toBe('');
    expect(maskPassword(Number.POSITIVE_INFINITY)).toBe('');
    expect(maskPassword(0)).toBe('');
  });

  it('指纹不含原文，且对相近占位串产生不同结果', () => {
    const first = fingerprintPassword(PLACEHOLDER_PASSWORD);
    const second = fingerprintPassword(`${PLACEHOLDER_PASSWORD}_OTHER`);
    expect(first).not.toContain(PLACEHOLDER_PASSWORD);
    expect(first).not.toBe(second);
    expect(first.startsWith(`${PLACEHOLDER_PASSWORD.length}:`)).toBe(true);
  });

  it('填充抑制在 5 秒边界内命中，越界/大小写一致但指纹不同均不命中', () => {
    const form = formWith(textInput('username'), passwordInput());
    const candidate = candidateOf(form) as SaveCandidate;
    const record: LastFilledRecord = {
      domain: 'example.com',
      username: 'ALICE',
      fingerprint: fingerprintPassword(PLACEHOLDER_PASSWORD),
      at: 1000,
    };
    expect(matchesRecentFill(record, candidate, 1000 + LAST_FILLED_TTL_MS)).toBe(true);
    expect(matchesRecentFill(record, candidate, 1000 + LAST_FILLED_TTL_MS + 1)).toBe(false);
    expect(matchesRecentFill(record, candidate, 999)).toBe(false);
    expect(matchesRecentFill({ ...record, fingerprint: '0:0' }, candidate, 1001)).toBe(false);
  });
});
