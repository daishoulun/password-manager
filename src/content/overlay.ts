import type { EntrySummary } from '@/core/types';
import { OVERLAY_CSS } from './styles';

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
