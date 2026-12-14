import { normalizeHost, registrableDomain } from '@/core/domain';
import type { EntrySummary } from '@/core/types';

/** 浮层自动消失窗口（REQ-S04）。 */
export const SAVE_PROMPT_AUTO_DISMISS_MS = 10_000;
/** 插件填充后的误报抑制窗口（B5）。 */
export const LAST_FILLED_TTL_MS = 5_000;
/** 指纹拼接符。 */
export const FINGERPRINT_SEPARATOR = ':';
/** 忽略键拼接符。 */
export const IGNORE_KEY_SEPARATOR = '::';
/** 与 VaultManager.validateEntryInput 的 siteName 上限一致（B8）。 */
export const SITE_NAME_MAX_LENGTH = 100;
/** 脱敏预览字符；DOM 中只出现该字符，绝不出现明文。 */
export const MASK_CHAR = '•';

/** 注册/改密/找回类特征。刻意不包含 login/signin，避免误杀正常登录页。 */
const SUSPICIOUS_FIELD_PATTERN =
  /(sign-?up|signinup|register|registration|change-?password|reset-?password|forgot|recover|update-?password)/i;
/** autocomplete 分词命中即跳过（new-password 可能带额外 token）。 */
const SKIP_AUTOCOMPLETE_TOKEN = /^(new-password|signup|sign-?up|register|registration)$/i;
/** 用户名框启发式；沿用既有 findUsernameInput 的判定口径。 */
const USERNAME_IDENTITY_PATTERN = /user|login|email|account|username/i;
/** 验证码/OTP 框特征：此类文本框绝不参与用户名框候选（含验证码的登录页）。 */
const VERIFICATION_CODE_PATTERN =
  /(verification[\s_-]*code|verify[\s_-]*code|validation[\s_-]*code|captcha|\botp\b|one[\s_-]*time|验证码|校验码)/i;
const TEXTUAL_INPUT_TYPES = ['text', 'email', 'tel', 'username', ''];

/** 提交候选：含明文密码，只在内容脚本内存中流转，绝不传入浮层。 */
export interface SaveCandidate {
  /** 字段提取作用域：标准表单为 <form>，无 form 的 JS 登录页为按钮容器。 */
  form: Element;
  passwordInput: HTMLInputElement;
  usernameInput: HTMLInputElement | null;
  username: string;
  password: string;
  domain: string;
  registrable: string;
  siteName: string;
}

/** 浮层视图：唯一允许传给渲染层的数据结构，不含明文。 */
export interface SavePromptView {
  mode: 'create' | 'update';
  site: string;
  username: string;
  maskedLength: number;
  existingSiteName?: string;
}

/** 填充抑制记录：仅存密码指纹，不存明文。 */
export interface LastFilledRecord {
  domain: string;
  username: string;
  fingerprint: string;
  at: number;
}

/** 提取表单时注入的页面上下文，便于纯函数单测。 */
export interface SaveCandidateContext {
  href: string;
  title: string;
}

/** 与现有 index.ts isVisible() 同口径的可见性判定（独立副本，避免改动既有函数）。 */
export function isVisibleLike(element: HTMLElement): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && window.getComputedStyle(element).visibility !== 'hidden';
}

/** 文本类输入框判定（含 type 缺省的文本框）。 */
export function isTextualInputLike(input: HTMLInputElement): boolean {
  return TEXTUAL_INPUT_TYPES.includes(input.type);
}

/** 验证码框判定：autocomplete/name/id/placeholder 任一命中即排除。 */
function isVerificationCodeInput(input: HTMLInputElement): boolean {
  const identity = [
    input.getAttribute('autocomplete') ?? '',
    input.name,
    input.id,
    input.getAttribute('placeholder') ?? '',
  ].join(' ');
  return VERIFICATION_CODE_PATTERN.test(identity);
}

/**
 * 在限定作用域的输入框集合中定位用户名框。
 * 优先 autocomplete/name/id/placeholder 启发式，其次取密码框之前最多 5 个位置内的文本框。
 * 验证码/OTP 文本框一律排除，避免紧邻密码框时被误当成用户名。
 */
function findUsernameLike(
  inputs: HTMLInputElement[],
  passwordInput: HTMLInputElement,
): HTMLInputElement | null {
  const candidates = inputs.filter(
    (input) => isTextualInputLike(input) && !isVerificationCodeInput(input),
  );
  const preferred = candidates.filter((input) => {
    const identity = [
      input.getAttribute('autocomplete') ?? '',
      input.name,
      input.id,
      input.getAttribute('placeholder') ?? '',
    ].join(' ');
    return USERNAME_IDENTITY_PATTERN.test(identity);
  });
  if (preferred.length > 0) {
    return preferred[preferred.length - 1] ?? null;
  }
  const passwordIndex = inputs.indexOf(passwordInput);
  for (let index = passwordIndex - 1; index >= 0 && index >= passwordIndex - 5; index -= 1) {
    const candidate = inputs[index];
    if (candidate && isTextualInputLike(candidate) && !isVerificationCodeInput(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * 否定信号扫描：注册页、改密页、找回页、纯搜索页一律跳过。
 * 只处理 event.target 对应的 form，所有查询严格限定在该 form 内（B3）。
 */
export function shouldSkipForm(form: HTMLFormElement, submitter: HTMLElement | null): boolean {
  return shouldSkipScope(form, submitter);
}

/** shouldSkipForm 的作用域泛化版本：form 或登录按钮所在容器均适用。 */
function shouldSkipScope(scope: Element, submitter: HTMLElement | null): boolean {
  const inputs = Array.from(scope.querySelectorAll('input'));
  const visible = inputs.filter(isVisibleLike);
  const passwordInputs = visible.filter((input) => input.type === 'password');
  if (passwordInputs.length !== 1) {
    return true;
  }
  const passwordInput = passwordInputs[0];
  if (!passwordInput) {
    return true;
  }

  for (const input of inputs) {
    const tokens = (input.getAttribute('autocomplete') ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter((token) => token.length > 0);
    if (tokens.some((token) => SKIP_AUTOCOMPLETE_TOKEN.test(token))) {
      return true;
    }
  }

  const identityFields: string[] = [
    scope.id,
    scope.getAttribute('name') ?? '',
    scope.getAttribute('action') ?? '',
  ];
  for (const input of inputs) {
    identityFields.push(input.name, input.id);
  }
  if (submitter instanceof HTMLElement) {
    identityFields.push(
      submitter.getAttribute('name') ?? '',
      submitter.getAttribute('value') ?? '',
      submitter.id,
    );
  }
  if (identityFields.some((value) => SUSPICIOUS_FIELD_PATTERN.test(value))) {
    return true;
  }

  return findUsernameLike(visible, passwordInput) === null;
}

/** 清洗并截断站点名：title 折叠空白后非空取之，否则回退可注册域（B8）。 */
export function buildSiteName(title: string, fallback: string): string {
  const cleaned = (typeof title === 'string' ? title : '').replace(/\s+/g, ' ').trim();
  return (cleaned || fallback).slice(0, SITE_NAME_MAX_LENGTH);
}

/**
 * 从提交表单提取保存候选；任何否定信号、空字段或无效域名均返回 null。
 * 明文密码只保存在返回对象的 password 字段中，渲染层永远拿不到它。
 */
export function extractSaveCandidate(
  form: HTMLFormElement,
  submitter: HTMLElement | null,
  context: SaveCandidateContext,
): SaveCandidate | null {
  return extractSaveCandidateFromScope(form, submitter, context);
}

/**
 * 从任意作用域（<form> 或 JS 登录按钮所在容器）提取保存候选。
 * 复用与标准表单完全相同的跳过信号、字段启发式与明文边界。
 */
export function extractSaveCandidateFromScope(
  scope: Element,
  submitter: HTMLElement | null,
  context: SaveCandidateContext,
): SaveCandidate | null {
  if (shouldSkipScope(scope, submitter)) {
    return null;
  }
  const visible = Array.from(scope.querySelectorAll('input')).filter(isVisibleLike);
  const passwordInput = visible.find((input) => input.type === 'password');
  if (!passwordInput) {
    return null;
  }
  const usernameInput = findUsernameLike(visible, passwordInput);
  if (!usernameInput) {
    return null;
  }
  const username = usernameInput.value.trim();
  const password = passwordInput.value;
  if (!username || password.length === 0) {
    return null;
  }
  const domain = normalizeHost(context.href, true);
  if (!domain) {
    return null;
  }
  const registrable = registrableDomain(domain) || domain;
  return {
    form: scope,
    passwordInput,
    usernameInput,
    username,
    password,
    domain,
    registrable,
    siteName: buildSiteName(context.title, registrable),
  };
}

/** 会话级忽略键：可注册域 + 小写用户名，仅内存 Set 使用（Q2）。 */
export function buildIgnoreKey(registrable: string, username: string): string {
  return `${registrable}${IGNORE_KEY_SEPARATOR}${username.trim().toLowerCase()}`;
}

/**
 * Q3 更新目标判定：可注册域相同 + 用户名忽略大小写精确相等；
 * 多条命中按 updatedAt 降序取最近一条。evil-example.com 绝不匹配 example.com。
 */
export function pickUpdateTarget(
  entries: EntrySummary[],
  registrable: string,
  username: string,
): EntrySummary | null {
  const wantedUser = username.trim().toLowerCase();
  const hits = entries.filter((entry) => {
    const stored = registrableDomain(normalizeHost(entry.domain, true));
    return stored === registrable && entry.username.trim().toLowerCase() === wantedUser;
  });
  hits.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return hits[0] ?? null;
}

/** 按真实长度生成掩码点；浮层只接收长度，不接收密码字符串。 */
export function maskPassword(length: number): string {
  if (!Number.isFinite(length) || length <= 0) {
    return '';
  }
  return MASK_CHAR.repeat(Math.floor(length));
}

/** FNV-1a 32 位哈希；仅用于 B5 的相等判定，非加密用途。 */
function fnv1a(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** 指纹格式：长度 + 分隔符 + FNV-1a 十六进制，非可逆且不含原文。 */
export function fingerprintPassword(password: string): string {
  return `${password.length}${FINGERPRINT_SEPARATOR}${fnv1a(password).toString(16)}`;
}

/** 5 秒窗口内，域/用户名/指纹三者一致才抑制保存提示（B5）。 */
export function matchesRecentFill(
  record: LastFilledRecord | null,
  candidate: SaveCandidate,
  now: number,
): boolean {
  if (!record) {
    return false;
  }
  const elapsed = now - record.at;
  if (elapsed < 0 || elapsed > LAST_FILLED_TTL_MS) {
    return false;
  }
  if (record.domain !== candidate.registrable) {
    return false;
  }
  if (record.username.trim().toLowerCase() !== candidate.username.trim().toLowerCase()) {
    return false;
  }
  return record.fingerprint === fingerprintPassword(candidate.password);
}
