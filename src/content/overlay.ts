import type { EntrySummary } from '@/core/types';
import { maskPassword, SAVE_PROMPT_AUTO_DISMISS_MS, type SavePromptView } from './save-fields';
import { OVERLAY_CSS, SAVE_PROMPT_CSS } from './styles';

/** 锚定在密码框旁的 Shadow DOM 浮层；候选列表由外部传入，数据只通过 textContent 写入。 */
export class FillOverlay {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly trigger: HTMLButtonElement;
  private readonly panel: HTMLDivElement;
  private readonly anchor: HTMLInputElement;
  private pickHandler: (entry: EntrySummary) => void = () => undefined;

  constructor(anchor: HTMLInputElement) {
    this.anchor = anchor;
    this.host = document.createElement('pv-vault-overlay');
    this.host.setAttribute('data-pv-overlay', 'true');
    this.root = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;

    this.trigger = document.createElement('button');
    this.trigger.type = 'button';
    this.trigger.className = 'pv-trigger';
    this.trigger.textContent = '🔐';
    this.trigger.setAttribute('aria-label', '从本地密码保险箱填充');
    this.trigger.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggle();
    });

    this.panel = document.createElement('div');
    this.panel.className = 'pv-panel';
    this.panel.hidden = true;

    this.root.append(style, this.trigger, this.panel);
    document.body.appendChild(this.host);
    this.updatePosition();
  }

  /** 显示提示文本（例如未解锁）。 */
  showMessage(messageText: string): void {
    this.panel.replaceChildren();
    const hint = document.createElement('div');
    hint.className = 'pv-hint';
    hint.textContent = messageText;
    this.panel.appendChild(hint);
    this.panel.hidden = false;
    this.updatePosition();
  }

  /** 显示候选条目，点击某条触发回调。 */
  showCandidates(entries: EntrySummary[], onPick: (entry: EntrySummary) => void): void {
    this.pickHandler = onPick;
    this.panel.replaceChildren();

    const title = document.createElement('div');
    title.className = 'pv-title';
    title.textContent = entries.length > 0
      ? `本地密码保险箱 · 找到 ${entries.length} 条`
      : '本地密码保险箱 · 当前站点无匹配条目';
    this.panel.appendChild(title);

    for (const entry of entries) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pv-item';

      const site = document.createElement('span');
      site.className = 'pv-site';
      site.textContent = entry.siteName;

      const meta = document.createElement('span');
      meta.className = 'pv-meta';
      meta.textContent = `${entry.domain} · ${entry.username}`;

      button.append(site, meta);
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.pickHandler(entry);
        this.hide();
      });
      this.panel.appendChild(button);
    }
    this.panel.hidden = false;
    this.updatePosition();
  }

  hide(): void {
    this.panel.hidden = true;
  }

  toggle(): void {
    if (this.panel.hidden) {
      this.panel.hidden = false;
      this.updatePosition();
    } else {
      this.hide();
    }
  }

  updatePosition(): void {
    const rect = this.anchor.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const triggerLeft = Math.max(0, Math.min(rect.right - 28, viewportWidth - 28));
    const triggerTop = Math.max(0, Math.min(rect.top + Math.max(0, rect.height - 24) / 2, viewportHeight - 24));
    this.trigger.style.left = `${triggerLeft}px`;
    this.trigger.style.top = `${triggerTop}px`;

    const panelLeft = Math.max(0, Math.min(rect.left, viewportWidth - 292));
    const panelTopCandidate = rect.bottom + 6;
    const panelTop = panelTopCandidate + 260 > viewportHeight
      ? Math.max(0, rect.top - 266)
      : panelTopCandidate;
    this.panel.style.left = `${panelLeft}px`;
    this.panel.style.top = `${panelTop}px`;
  }

  destroy(): void {
    this.host.remove();
  }
}

/** 保存浮层回调：浮层只转发用户意图，是否保存及写消息完全由控制器决定。 */
export interface SaveOverlayHandlers {
  onSave(): void;
  onIgnore(): void;
  onDismiss(): void;
}

type SaveOverlayCloseReason = 'timeout' | 'outside';

/**
 * 网页内保存提示浮层（Shadow DOM）。
 * 只接收 SavePromptView（含 maskedLength 数字），永不接收密码字符串；
 * 所有文本均通过 textContent 写入，避免宿主页 CSS 与 innerHTML 注入面。
 */
export class SaveOverlay {
  readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly panel: HTMLDivElement;
  /** 跳转后的成功页常常没有密码框；此时为 null，面板固定在视口上方居中。 */
  private readonly anchor: HTMLInputElement | null;
  private handlers: SaveOverlayHandlers = {
    onSave: () => undefined,
    onIgnore: () => undefined,
    onDismiss: () => undefined,
  };
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;
  private attachTimer: ReturnType<typeof setTimeout> | null = null;
  private externalListener: ((event: Event) => void) | null = null;
  private closed = false;

  constructor(anchor: HTMLInputElement | null) {
    this.anchor = anchor;
    this.host = document.createElement('pv-save-overlay');
    this.host.setAttribute('data-pv-overlay', 'true');
    this.root = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS + SAVE_PROMPT_CSS;

    this.panel = document.createElement('div');
    this.panel.className = 'pv-panel pv-save-panel';
    this.panel.hidden = true;

    this.root.append(style, this.panel);
    document.body.appendChild(this.host);
    this.updatePosition();
  }

  /** 渲染视图并安装自动关闭/外部点击监听。 */
  show(view: SavePromptView, handlers: SaveOverlayHandlers): void {
    this.handlers = handlers;
    this.render(view);
    this.panel.hidden = false;
    this.updatePosition();
    this.clearTimers();
    this.dismissTimer = setTimeout(() => this.close('timeout'), SAVE_PROMPT_AUTO_DISMISS_MS);
    // 延迟一个宏任务挂载，避免触发 submit 的那次点击立刻关闭刚弹出的浮层（A6）。
    this.attachTimer = setTimeout(() => {
      this.attachTimer = null;
      if (this.closed) {
        return;
      }
      this.externalListener = (event: Event): void => {
        const target = event.target;
        if (target instanceof Node && this.host.contains(target)) {
          return;
        }
        this.close('outside');
      };
      document.addEventListener('pointerdown', this.externalListener, true);
    }, 0);
  }

  /** 有密码框时沿用 FillOverlay 锚定算法；无锚点时固定视口上方居中。 */
  updatePosition(): void {
    if (!this.anchor) {
      this.panel.style.left = 'calc(50% - 140px)';
      this.panel.style.top = '24px';
      return;
    }
    const rect = this.anchor.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const panelLeft = Math.max(0, Math.min(rect.left, viewportWidth - 292));
    const panelTopCandidate = rect.bottom + 6;
    const panelTop = panelTopCandidate + 260 > viewportHeight
      ? Math.max(0, rect.top - 266)
      : panelTopCandidate;
    this.panel.style.left = `${panelLeft}px`;
    this.panel.style.top = `${panelTop}px`;
  }

  /** 外部主动关闭（保存/忽略/互斥/导航）：不回调 onDismiss，避免调用方重入。 */
  dismiss(): void {
    this.closed = true;
    this.clearTimers();
    this.host.remove();
  }

  private close(_reason: SaveOverlayCloseReason): void {
    if (this.closed) {
      return;
    }
    const handlers = this.handlers;
    this.dismiss();
    handlers.onDismiss();
  }

  private clearTimers(): void {
    if (this.dismissTimer !== null) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
    if (this.attachTimer !== null) {
      clearTimeout(this.attachTimer);
      this.attachTimer = null;
    }
    if (this.externalListener) {
      document.removeEventListener('pointerdown', this.externalListener, true);
      this.externalListener = null;
    }
  }

  private render(view: SavePromptView): void {
    this.panel.replaceChildren();

    const heading = document.createElement('div');
    heading.className = 'pv-save-heading';
    heading.textContent = view.mode === 'update'
      ? '🔐 本地保险箱 · 更新已保存的密码？'
      : '🔐 本地保险箱 · 是否保存此密码？';
    this.panel.appendChild(heading);

    const siteRow = document.createElement('div');
    siteRow.className = 'pv-save-row';
    siteRow.textContent = `站点：${view.site}`;
    this.panel.appendChild(siteRow);

    const userRow = document.createElement('div');
    userRow.className = 'pv-save-row';
    userRow.textContent = view.mode === 'update'
      ? `用户：${view.username}（已有条目）`
      : `用户：${view.username}`;
    this.panel.appendChild(userRow);

    const maskRow = document.createElement('div');
    maskRow.className = 'pv-save-row';
    maskRow.appendChild(document.createTextNode('密码：'));
    const mask = document.createElement('span');
    mask.className = 'pv-save-mask';
    // 只依赖长度生成掩码点，真实密码字符串从不进入 DOM / ShadowRoot。
    mask.textContent = maskPassword(view.maskedLength);
    maskRow.appendChild(mask);
    this.panel.appendChild(maskRow);

    if (view.mode === 'update' && view.existingSiteName) {
      const note = document.createElement('div');
      note.className = 'pv-save-note';
      note.textContent = `已有条目：${view.existingSiteName} · 仅更新密码`;
      this.panel.appendChild(note);
    }

    const actions = document.createElement('div');
    actions.className = 'pv-save-actions';

    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.className = 'pv-save-action';
    saveButton.textContent = view.mode === 'update' ? '更新' : '保存';
    saveButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const handlers = this.handlers;
      this.dismiss();
      handlers.onSave();
    });

    const ignoreButton = document.createElement('button');
    ignoreButton.type = 'button';
    ignoreButton.className = 'pv-save-ignore';
    ignoreButton.textContent = '忽略';
    ignoreButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const handlers = this.handlers;
      this.dismiss();
      handlers.onIgnore();
    });

    actions.append(saveButton, ignoreButton);
    this.panel.appendChild(actions);
  }
}
