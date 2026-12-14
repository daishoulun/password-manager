import { MESSAGE_TYPES } from '@/core/constants';
import { normalizeHost, registrableDomain } from '@/core/domain';
import { requestVault } from '@/core/messages';
import type { EntrySummary, Settings, VaultEntry, VaultStatus } from '@/core/types';
import { FillOverlay, SaveOverlay } from './overlay';
import {
  extractSaveCandidate,
  extractSaveCandidateFromScope,
  fingerprintPassword,
  LAST_FILLED_TTL_MS,
  matchesRecentFill,
  type LastFilledRecord,
  type SaveCandidate,
} from './save-fields';
import { SavePromptController } from './save-prompt';

type MessageType = typeof MESSAGE_TYPES[keyof typeof MESSAGE_TYPES];

const processedPasswordInputs = new WeakSet<HTMLInputElement>();
const autoFilledInputs = new WeakSet<HTMLInputElement>();
/** 登录动作特征：中英文登录按钮文案 / id / name / class。 */
const LOGIN_ACTION_PATTERN = /log[\s-]*in|sign[\s-]*in|登录|登[\s-]*入|登[\s-]*录/i;
/** 非登录动作：注册、改密、找回优先排除，防止登录样式按钮误触发。 */
const NON_LOGIN_ACTION_PATTERN =
  /sign[\s-]*up|register|注册|new[\s-]*password|change[\s-]*password|reset[\s-]*password|forgot|找回/i;
/** 同一登录动作去重窗口：click 与其派生的 submit 位于同一任务，短窗口足够。 */
const LOGIN_ACTION_DEDUP_MS = 300;
/** 无 form 时向上查找登录容器的最大层级。 */
const LOGIN_SCOPE_MAX_DEPTH = 8;
const DEFAULT_SETTINGS: Settings = {
  autoLockMinutes: 5,
  domainMatch: 'exact',
  autoFillEnabled: false,
  clipboardClearSeconds: 30,
  theme: 'system',
};

/** 在 React/Vue 等框架下使用原型原生 setter 赋值并派发标准事件。 */
function setNativeValue(input: HTMLInputElement, value: string): void {
  const prototype = HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function isVisible(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && window.getComputedStyle(element).visibility !== 'hidden';
}

function isTextualInput(input: HTMLInputElement): boolean {
  return ['text', 'email', 'tel', 'username', ''].includes(input.type);
}

/** 内容脚本控制器：表单检测、浮层注入、填充调度。 */
export class ContentController {
  private inputs: HTMLInputElement[] = [];
  private readonly overlays: FillOverlay[] = [];
  private observer: MutationObserver | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private readonly savePrompt = new SavePromptController({
    request: <T>(type: MessageType, payload?: unknown): Promise<T | null> => this.request<T>(type, payload),
    createOverlay: (anchor) => new SaveOverlay(anchor),
    onBeforeFillOverlay: () => this.hideAllFillOverlays(),
  });
  private lastFilled: LastFilledRecord | null = null;
  private fillSuppressTimer: ReturnType<typeof setTimeout> | null = null;
  /** 一个 content 实例只查询一次待保存项，避免 pageshow/MutationObserver 重复提示。 */
  private queriedPending = false;
  /** 最近一次登录动作的凭据键；与 savePrompt.busy 双重门控 click + submit。 */
  private loginActionKey = '';
  private loginActionTimer: ReturnType<typeof setTimeout> | null = null;

  /** 定位页面上的密码框及其相邻用户名框。 */
  detectForms(): void {
    const allInputs = Array.from(document.querySelectorAll('input'));
    this.inputs = allInputs.filter(
      (input): input is HTMLInputElement =>
        input.type === 'password' && isVisible(input),
    );

    for (const passwordInput of this.inputs) {
      if (processedPasswordInputs.has(passwordInput)) {
        continue;
      }
      processedPasswordInputs.add(passwordInput);
      const usernameInput = this.findUsernameInput(passwordInput, allInputs);
      void this.injectTrigger(passwordInput, usernameInput);
    }
    this.overlays.forEach((overlay) => overlay.updatePosition());
  }

  private findUsernameInput(
    passwordInput: HTMLInputElement,
    allInputs: HTMLInputElement[],
  ): HTMLInputElement | null {
    const form = passwordInput.closest('form');
    const candidates = Array.from(
      form?.querySelectorAll('input') ?? allInputs,
    ).filter((input): input is HTMLInputElement => isTextualInput(input) && isVisible(input));

    const preferred = candidates.filter((input) => {
      const identity = `${input.getAttribute('autocomplete') ?? ''} ${input.name} ${input.id}`;
      return /user|login|email|account|username/i.test(identity);
    });
    if (preferred.length > 0) {
      return preferred[preferred.length - 1] ?? null;
    }
    if (candidates.length > 0) {
      return candidates[candidates.length - 1] ?? null;
    }

    const passwordIndex = allInputs.indexOf(passwordInput);
    for (let index = passwordIndex - 1; index >= 0 && index >= passwordIndex - 5; index -= 1) {
      const candidate = allInputs[index];
      if (candidate && isTextualInput(candidate) && isVisible(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  /** 为密码框注入触发按钮和浮层，并按状态决定提示、候选或自动填充。 */
  async injectTrigger(
    passwordInput: HTMLInputElement,
    usernameInput: HTMLInputElement | null,
  ): Promise<void> {
    this.savePrompt.dismiss();
    const overlay = new FillOverlay(passwordInput);
    this.overlays.push(overlay);

    const status = await this.request<VaultStatus>(MESSAGE_TYPES.VAULT_STATUS);
    // B7 竞态守卫：异步链期间保存浮层可能已由 QUERY 命中而出现；此后面板一律不再露出。
    if (!this.canShowFillPanel()) {
      overlay.hide();
      return;
    }
    if (!status?.unlocked) {
      overlay.showMessage('请先解锁本地密码保险箱，再使用填充功能。');
      return;
    }

    const settings = await this.request<{ settings: Settings }>(MESSAGE_TYPES.GET_SETTINGS);
    if (settings?.settings) {
      this.settings = settings.settings;
    }

    const matched = await this.request<{ entries: EntrySummary[] }>(MESSAGE_TYPES.MATCH_ENTRIES, {
      url: window.location.href,
    });
    if (!this.canShowFillPanel()) {
      overlay.hide();
      return;
    }
    const entries = matched?.entries ?? [];

    if (this.settings.autoFillEnabled && entries.length === 1) {
      await this.autoFillIfSingle(entries[0], passwordInput, usernameInput);
      return;
    }

    overlay.showCandidates(entries, (entry) => {
      void this.fillFromCandidate(entry, passwordInput, usernameInput);
    });
  }

  /** 手动点击候选后按需获取明文并填充。 */
  async fillFromCandidate(
    entry: EntrySummary,
    passwordInput: HTMLInputElement,
    usernameInput: HTMLInputElement | null,
  ): Promise<void> {
    const detail = await this.request<{ entry: VaultEntry }>(MESSAGE_TYPES.GET_ENTRY, {
      id: entry.id,
    });
    if (detail?.entry) {
      this.fill(passwordInput, usernameInput, detail.entry);
    }
  }

  /** 仅在开启自动填充且恰好一条候选时填充，避免误填。 */
  async autoFillIfSingle(
    entry: EntrySummary | undefined,
    passwordInput: HTMLInputElement,
    usernameInput: HTMLInputElement | null,
  ): Promise<void> {
    if (!entry || autoFilledInputs.has(passwordInput)) {
      return;
    }
    autoFilledInputs.add(passwordInput);
    await this.fillFromCandidate(entry, passwordInput, usernameInput);
  }

  /** 使用原生 setter 填充用户名与密码，兼容主流前端框架的状态追踪。 */
  fill(
    passwordInput: HTMLInputElement,
    usernameInput: HTMLInputElement | null,
    entry: VaultEntry,
  ): void {
    if (usernameInput) {
      setNativeValue(usernameInput, entry.username);
    }
    setNativeValue(passwordInput, entry.password);
    this.lastFilled = {
      domain: registrableDomain(normalizeHost(window.location.href, true)) || normalizeHost(window.location.href, true),
      username: entry.username,
      fingerprint: fingerprintPassword(entry.password),
      at: Date.now(),
    };
    if (this.fillSuppressTimer !== null) {
      clearTimeout(this.fillSuppressTimer);
    }
    this.fillSuppressTimer = setTimeout(() => this.clearLastFilled(), LAST_FILLED_TTL_MS);
    passwordInput.focus();
    passwordInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
  }

  /** 打开浮层（供外部显式调用）。 */
  openOverlay(anchor: HTMLInputElement, matches: EntrySummary[]): void {
    this.savePrompt.dismiss();
    const overlay = new FillOverlay(anchor);
    this.overlays.push(overlay);
    overlay.showCandidates(matches, (entry) => {
      void this.fillFromCandidate(entry, anchor, null);
    });
  }

  /** 启动内容脚本：捕获登录点击与提交事件、立即检测一次，并监听 DOM 变化。 */
  start(): void {
    // REQ-S10：JS/AJAX 登录不触发 submit，捕获阶段补充 click 兜底。
    document.addEventListener('click', (event) => this.handleClick(event), true);
    // 捕获阶段监听：先于页面自身提交处理器，preventDefault 不影响事件派发（D1）。
    document.addEventListener('submit', (event) => this.handleSubmit(event), true);
    this.clearLoginAction();
    window.addEventListener('pagehide', () => {
      // 只让在途异步与浮层失效；绝不 DECIDE、绝不删除 background 中的 pending，
      // 否则整页跳转后新页面就无法恢复未确认的保存提示（本 Bug 的修复点）。
      this.savePrompt.dismiss();
      this.clearLastFilled();
      this.clearLoginAction();
    });
    this.detectForms();
    void this.queryPending();
    this.observer = new MutationObserver((records) => {
      const onlyOwnNodes = records.every((record) =>
        Array.from(record.addedNodes).every(
          (node) => node instanceof HTMLElement && node.hasAttribute('data-pv-overlay'),
        ),
      );
      if (onlyOwnNodes) {
        return;
      }
      if (this.debounceTimer !== null) {
        clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = setTimeout(() => this.detectForms(), 250);
    });
    this.observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('pageshow', () => this.detectForms());
    window.addEventListener('resize', () => this.overlays.forEach((overlay) => overlay.updatePosition()));
    window.addEventListener('scroll', () => this.overlays.forEach((overlay) => overlay.updatePosition()), true);
  }

  /**
   * 识别登录类按钮：submit 按钮、带登录文案/标识的 button 或 role=button。
   * 插件浮层内的按钮一律排除，避免保存提示自身被当作登录动作。
   */
  private asLoginButton(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element)) {
      return null;
    }
    const button = target.closest<HTMLElement>(
      'button, input[type="submit"], input[type="image"], [role="button"]',
    );
    if (!button || button.closest('[data-pv-overlay]')) {
      return null;
    }
    const tag = button.tagName.toLowerCase();
    const isSubmit =
      tag === 'input'
        ? ['submit', 'image'].includes((button as HTMLInputElement).type)
        : (button as HTMLButtonElement).type === 'submit';
    const identity = [
      button.textContent ?? '',
      button.getAttribute('aria-label') ?? '',
      button.getAttribute('value') ?? '',
      button.getAttribute('title') ?? '',
      button.id,
      button.getAttribute('name') ?? '',
      button.getAttribute('class') ?? '',
    ].join(' ');
    if (NON_LOGIN_ACTION_PATTERN.test(identity)) {
      return null;
    }
    if (!isSubmit && !LOGIN_ACTION_PATTERN.test(identity)) {
      return null;
    }
    return button;
  }

  /** 无 form 的 JS 登录页：从按钮向上找最小密码框容器作为字段提取作用域。 */
  private resolveLoginScope(button: HTMLElement): Element | null {
    const form = button.closest('form');
    const formHasPassword =
      form !== null &&
      Array.from(form.querySelectorAll<HTMLInputElement>('input[type="password"]')).some((input) =>
        isVisible(input),
      );
    if (form && formHasPassword) {
      return form;
    }
    let node: HTMLElement | null = button.parentElement;
    let depth = 0;
    while (node instanceof HTMLElement && depth < LOGIN_SCOPE_MAX_DEPTH) {
      const hasPassword = Array.from(
        node.querySelectorAll<HTMLInputElement>('input[type="password"]'),
      ).some((input) => isVisible(input));
      if (hasPassword) {
        return node;
      }
      if (node === document.body) {
        break;
      }
      node = node.parentElement;
      depth += 1;
    }
    return null;
  }

  /** click 兜底：识别登录按钮 → 定位作用域 → 复用统一暂存链。 */
  private handleClick(event: Event): void {
    const button = this.asLoginButton(event.target);
    if (!button) {
      return;
    }
    const scope = this.resolveLoginScope(button);
    if (!scope) {
      return;
    }
    const candidate = extractSaveCandidateFromScope(scope, button, {
      href: window.location.href,
      title: document.title,
    });
    if (!candidate) {
      return;
    }
    this.tryStageCandidate(candidate);
  }

  /**
   * click 与 submit 的统一入口：先按凭据键做同动作去重（含被 B5 抑制的动作），
   * 再做填充误报与忽略检查，最后才隐藏填充浮层并进入编排层。
   */
  private tryStageCandidate(candidate: SaveCandidate): void {
    const key = `${candidate.registrable}::${candidate.username.trim().toLowerCase()}::${fingerprintPassword(candidate.password)}`;
    if (this.loginActionKey === key) {
      return;
    }
    this.loginActionKey = key;
    if (this.loginActionTimer !== null) {
      clearTimeout(this.loginActionTimer);
    }
    this.loginActionTimer = setTimeout(() => this.clearLoginAction(), LOGIN_ACTION_DEDUP_MS);

    // 抑制检查在任何 IPC 之前完成（B5 / Q2）。
    if (matchesRecentFill(this.lastFilled, candidate, Date.now())) {
      this.clearLastFilled();
      return;
    }
    if (this.savePrompt.isIgnored(candidate.registrable, candidate.username)) {
      return;
    }
    this.hideAllFillOverlays();
    void this.savePrompt.stageAndPrompt(candidate);
  }

  /** 清除同一登录动作的去重标记。 */
  private clearLoginAction(): void {
    this.loginActionKey = '';
    if (this.loginActionTimer !== null) {
      clearTimeout(this.loginActionTimer);
      this.loginActionTimer = null;
    }
  }

  /** 捕获阶段处理表单提交：提取候选、抑制误报、隐藏填充浮层后交给编排层。 */
  private handleSubmit(event: Event): void {
    const target = event.target;
    const form = target instanceof HTMLFormElement
      ? target
      : target instanceof Element
        ? target.closest('form')
        : null;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }
    const submitter = (event as SubmitEvent).submitter;
    const candidate = extractSaveCandidate(
      form,
      submitter instanceof HTMLElement ? submitter : null,
      { href: window.location.href, title: document.title },
    );
    if (!candidate) {
      return;
    }
    this.tryStageCandidate(candidate);
  }

  /**
   * 新页面启动时查询 background 的待保存项（例如登录提交后发生了整页跳转）。
   * 命中后由 SavePromptController 复用 B7 互斥链弹窗；未命中则静默。
   */
  private async queryPending(): Promise<void> {
    if (this.queriedPending) {
      return;
    }
    this.queriedPending = true;
    const anchor = this.inputs.find(isVisible) ?? null;
    const requester = <T>(type: MessageType, payload?: unknown): Promise<T | null> =>
      this.request<T>(type, payload);
    await this.savePrompt.queryAndPrompt(requester, anchor);
  }

  /**
   * B7：保存提示处于 resolving/showing/saving 任一阶段时，填充面板不得出现。
   * injectTrigger 的每个 await 之后都要复核，避免晚到的候选响应重新露出面板。
   */
  private canShowFillPanel(): boolean {
    return !this.savePrompt.busy;
  }

  /** 只隐藏填充浮层的面板，不 destroy，避免破坏 detectForms 的 WeakSet 状态（B7）。 */
  private hideAllFillOverlays(): void {
    for (const overlay of this.overlays) {
      overlay.hide();
    }
  }

  /** 清除填充误报抑制记录与定时器。 */
  private clearLastFilled(): void {
    this.lastFilled = null;
    if (this.fillSuppressTimer !== null) {
      clearTimeout(this.fillSuppressTimer);
      this.fillSuppressTimer = null;
    }
  }

  private async request<T>(type: MessageType, payload?: unknown): Promise<T | null> {
    try {
      return await requestVault(type, payload as never) as T;
    } catch {
      return null;
    }
  }
}

const controller = new ContentController();

function bootstrap(): void {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => controller.start(), { once: true });
  } else {
    controller.start();
  }
}

bootstrap();

export { controller };
