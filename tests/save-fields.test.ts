import { beforeEach, describe, expect, it } from 'vitest';
import type { EntrySummary } from '@/core/types';
import {
  buildIgnoreKey,
  buildSiteName,
  extractSaveCandidate,
  fingerprintPassword,
  LAST_FILLED_TTL_MS,
  maskPassword,
  MASK_CHAR,
  matchesRecentFill,
  pickUpdateTarget,
  SITE_NAME_MAX_LENGTH,
  shouldSkipForm,
  type LastFilledRecord,
  type SaveCandidate,
} from '@/content/save-fields';

const PLACEHOLDER_PASSWORD = 'TEST_PLACEHOLDER_PWD_001';
const PAGE_HREF = 'https://www.example.com/login';
const PAGE_TITLE = 'Example 登录';

interface FormFixture {
  form: HTMLFormElement;
  username: HTMLInputElement;
  password: HTMLInputElement;
}

/** jsdom 中元素默认没有尺寸，显式给出矩形以模拟可见表单控件。 */
function markVisible(element: HTMLElement, visible: boolean = true): void {
  element.getBoundingClientRect = (): DOMRect =>
    ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: visible ? 200 : 0,
      bottom: visible ? 24 : 0,
      width: visible ? 200 : 0,
      height: visible ? 24 : 0,
      toJSON: () => ({}),
    }) as DOMRect;
}

function createLoginForm(): FormFixture {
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
  return { form, username, password };
}

function summary(id: string, domain: string, username: string, updatedAt: string): EntrySummary {
  return { id, siteName: 'Example', domain, username, updatedAt };
}

describe('save-fields 纯逻辑层', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('标准登录表单：提取用户名、明文、规范化域与可注册域', () => {
    const { form } = createLoginForm();
    const candidate = extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE });
    expect(candidate).not.toBeNull();
    expect(candidate?.username).toBe('alice');
    expect(candidate?.password).toBe(PLACEHOLDER_PASSWORD);
    expect(candidate?.domain).toBe('www.example.com');
    expect(candidate?.registrable).toBe('example.com');
    expect(candidate?.siteName).toBe(PAGE_TITLE);
  });

  it('邮箱型 autocomplete=email 的用户名框可正确提取', () => {
    const { form, username } = createLoginForm();
    username.setAttribute('autocomplete', 'email');
    username.name = 'email';
    const candidate = extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE });
    expect(candidate?.username).toBe('alice');
  });

  it('B1：autocomplete=new-password（带额外 token）跳过', () => {
    const { form, password } = createLoginForm();
    password.setAttribute('autocomplete', 'new-password webauthn');
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('B1：两个可见密码框（注册确认密码）跳过', () => {
    const { form, password } = createLoginForm();
    const confirm = document.createElement('input');
    confirm.type = 'password';
    confirm.name = 'confirm_password';
    confirm.value = PLACEHOLDER_PASSWORD;
    form.appendChild(confirm);
    markVisible(confirm);
    expect(shouldSkipForm(form, null)).toBe(true);
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
    expect(password.value).toBe(PLACEHOLDER_PASSWORD);
  });

  it('B2：action=/change-password 命中改密特征跳过', () => {
    const { form } = createLoginForm();
    form.setAttribute('action', '/change-password');
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('B1：form.id/form.name 含 signup 特征跳过', () => {
    const { form } = createLoginForm();
    form.id = 'sign-up-form';
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
    form.id = '';
    form.name = 'registration';
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('submitter 的 name/value/id 命中注册特征也跳过', () => {
    const { form } = createLoginForm();
    const submitter = document.createElement('button');
    submitter.type = 'submit';
    submitter.name = 'action';
    submitter.value = 'register';
    form.appendChild(submitter);
    expect(extractSaveCandidate(form, submitter, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('跳过正则不得误杀 login/signin 正常登录页', () => {
    const { form } = createLoginForm();
    form.setAttribute('action', '/login');
    form.id = 'signin-form';
    form.name = 'login-form';
    const submitter = document.createElement('button');
    submitter.type = 'submit';
    submitter.value = 'Sign In';
    expect(shouldSkipForm(form, submitter)).toBe(false);
    expect(extractSaveCandidate(form, submitter, { href: PAGE_HREF, title: PAGE_TITLE })).not.toBeNull();
  });

  it('B6：只有密码框无用户名框跳过；空密码跳过', () => {
    const { form, username, password } = createLoginForm();
    username.remove();
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
    form.appendChild(username);
    markVisible(username);
    password.value = '';
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('B4：纯搜索框（无密码框）跳过；隐藏密码框跳过', () => {
    const { form, password, username } = createLoginForm();
    password.type = 'search';
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
    password.type = 'password';
    markVisible(password, false);
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
    markVisible(username, false);
    markVisible(password, true);
    expect(extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE })).toBeNull();
  });

  it('B3：严格限定 form 作用域，表单外部输入框不参与提取', () => {
    const { form } = createLoginForm();
    const outside = document.createElement('input');
    outside.type = 'password';
    outside.name = 'outside_password';
    outside.value = PLACEHOLDER_PASSWORD;
    document.body.appendChild(outside);
    markVisible(outside);
    const candidate = extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE });
    expect(candidate?.passwordInput).toBe(form.querySelector('input[type=password]'));
    expect(candidate?.passwordInput).not.toBe(outside);
  });

  it('忽略键格式：可注册域 :: 小写用户名', () => {
    expect(buildIgnoreKey('example.com', ' Alice ')).toBe('example.com::alice');
    expect(buildIgnoreKey('example.com', 'ALICE')).toBe('example.com::alice');
  });

  it('Q3：evil-example.com 不匹配 example.com', () => {
    const entries = [summary('e1', 'evil-example.com', 'alice', '2026-01-01T00:00:00.000Z')];
    expect(pickUpdateTarget(entries, 'example.com', 'alice')).toBeNull();
  });

  it('Q3：用户名忽略大小写（ALICE ≡ alice）', () => {
    const entries = [summary('e1', 'example.com', 'ALICE', '2026-01-01T00:00:00.000Z')];
    expect(pickUpdateTarget(entries, 'example.com', 'alice')?.id).toBe('e1');
  });

  it('Q3：多条同域同用户名按 updatedAt 降序取最近一条', () => {
    const entries = [
      summary('old', 'www.example.com', 'alice', '2025-01-01T00:00:00.000Z'),
      summary('new', 'example.com', 'ALICE', '2026-06-01T00:00:00.000Z'),
      summary('mid', 'example.com', 'Alice', '2026-03-01T00:00:00.000Z'),
    ];
    expect(pickUpdateTarget(entries, 'example.com', 'alice')?.id).toBe('new');
  });

  it('Q3：同域不同账号不误更新', () => {
    const entries = [summary('bob', 'example.com', 'bob', '2026-06-01T00:00:00.000Z')];
    expect(pickUpdateTarget(entries, 'example.com', 'alice')).toBeNull();
  });

  it('B8：站点名折叠空白、空值回退、超长截断至 100', () => {
    expect(buildSiteName('  Example   \n  Login ', 'example.com')).toBe('Example Login');
    expect(buildSiteName('   ', 'example.com')).toBe('example.com');
    const longTitle = '标'.repeat(150);
    expect(buildSiteName(longTitle, 'example.com').length).toBe(SITE_NAME_MAX_LENGTH);
  });

  it('脱敏掩码：长度等于真实长度且只含掩码字符', () => {
    expect(maskPassword(PLACEHOLDER_PASSWORD.length)).toBe(
      MASK_CHAR.repeat(PLACEHOLDER_PASSWORD.length),
    );
    expect(maskPassword(8)).toBe('••••••••');
    expect(maskPassword(0)).toBe('');
    expect(maskPassword(-3)).toBe('');
  });

  it('指纹：格式为 长度:十六进制，匹配与不匹配均可判定', () => {
    const fingerprint = fingerprintPassword(PLACEHOLDER_PASSWORD);
    expect(fingerprint.startsWith(`${PLACEHOLDER_PASSWORD.length}:`)).toBe(true);
    expect(fingerprint).not.toContain(PLACEHOLDER_PASSWORD);
    expect(fingerprintPassword('TEST_PLACEHOLDER_PWD_002')).not.toBe(fingerprint);
  });

  it('B5：5 秒窗口内域/用户/指纹一致才抑制', () => {
    const { form } = createLoginForm();
    const candidate = extractSaveCandidate(form, null, { href: PAGE_HREF, title: PAGE_TITLE });
    expect(candidate).not.toBeNull();
    const typed = candidate as SaveCandidate;
    const record: LastFilledRecord = {
      domain: typed.registrable,
      username: 'ALICE',
      fingerprint: fingerprintPassword(PLACEHOLDER_PASSWORD),
      at: 1000,
    };
    expect(matchesRecentFill(record, typed, 1000 + LAST_FILLED_TTL_MS)).toBe(true);
    expect(matchesRecentFill(record, typed, 1000 + LAST_FILLED_TTL_MS + 1)).toBe(false);
    expect(matchesRecentFill(null, typed, 1000)).toBe(false);
    expect(matchesRecentFill({ ...record, domain: 'evil-example.com' }, typed, 1000)).toBe(false);
    expect(matchesRecentFill({ ...record, username: 'bob' }, typed, 1000)).toBe(false);
    expect(matchesRecentFill({ ...record, fingerprint: '0:deadbeef' }, typed, 1000)).toBe(false);
  });
});
