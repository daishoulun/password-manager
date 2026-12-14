import { MESSAGE_TYPES, type MessageType } from '@/core/constants';
import type { EntrySummary, VaultStatus } from '@/core/types';
import type { SaveOverlayHandlers } from './overlay';
import { buildIgnoreKey, pickUpdateTarget, type SaveCandidate, type SavePromptView } from './save-fields';

/** 由 ContentController 注入的消息请求函数；返回 null 视为失败（既有封装行为）。 */
export type VaultRequester = <T>(type: MessageType, payload?: unknown) => Promise<T | null>;

/** 浮层的最小契约，便于单测注入 mock，同时与 SaveOverlay 完全兼容。 */
export interface SaveOverlayLike {
  show(view: SavePromptView, handlers: SaveOverlayHandlers): void;
  updatePosition(): void;
  dismiss(): void;
}

export interface SavePromptDeps {
  request: VaultRequester;
  createOverlay: (anchor: HTMLInputElement) => SaveOverlayLike;
  /** 展示保存浮层前隐藏填充浮层（B7 双向互斥）。 */
  onBeforeFillOverlay?: () => void;
}

type SavePromptState = 'idle' | 'resolving' | 'showing' | 'saving';

/**
 * 保存提示编排层：唯一持有明文候选与写消息意图的对象。
 * 复用既有四条消息（VAULT_STATUS / MATCH_ENTRIES / CREATE_ENTRY / UPDATE_ENTRY），协议零改动。
 */
export class SavePromptController {
  private readonly ignored = new Set<string>();
  private readonly request: VaultRequester;
  private readonly createOverlay: (anchor: HTMLInputElement) => SaveOverlayLike;
  private readonly onBeforeFillOverlay: () => void;
  private candidate: SaveCandidate | null = null;
  private updateTarget: EntrySummary | null = null;
  private overlay: SaveOverlayLike | null = null;
  private state: SavePromptState = 'idle';
  private flowId = 0;

  constructor(deps: SavePromptDeps) {
    this.request = deps.request;
    this.createOverlay = deps.createOverlay;
    this.onBeforeFillOverlay = deps.onBeforeFillOverlay ?? (() => undefined);
  }

  /** 本次页面会话内是否已忽略该凭据键（Q2，仅内存 Set）。 */
  isIgnored(registrable: string, username: string): boolean {
    return this.ignored.has(buildIgnoreKey(registrable, username));
  }

  /** 当前是否有流程在进行；非 idle 时新 submit 一律丢弃。 */
  get busy(): boolean {
    return this.state !== 'idle';
  }

  /** 接收已提取的候选并启动异步流程；重复提交在入口即被门控。 */
  async handleSubmit(candidate: SaveCandidate): Promise<void> {
    if (this.state !== 'idle') {
      return;
    }
    this.state = 'resolving';
    const flow = ++this.flowId;
    this.candidate = candidate;
    await this.resolve(candidate, flow);
  }

  /** 外部终止流程（互斥、导航）：使在途异步失效并解除所有引用。 */
  dismiss(): void {
    if (this.state === 'idle') {
      this.overlay?.dismiss();
      this.overlay = null;
      return;
    }
    this.flowId += 1;
    this.finish();
  }

  private async resolve(candidate: SaveCandidate, flow: number): Promise<void> {
    try {
      const status = await this.request<VaultStatus>(MESSAGE_TYPES.VAULT_STATUS);
      if (flow !== this.flowId) {
        return;
      }
      // Q1：未初始化/未解锁一律静默跳过，不发后续消息、不渲染任何浮层。
      if (!status?.initialized || !status.unlocked) {
        this.finish();
        return;
      }

      const matched = await this.request<{ entries: EntrySummary[] }>(MESSAGE_TYPES.MATCH_ENTRIES, {
        url: window.location.href,
      });
      if (flow !== this.flowId) {
        return;
      }

      const target = pickUpdateTarget(
        matched?.entries ?? [],
        candidate.registrable,
        candidate.username,
      );
      this.updateTarget = target;
      const view: SavePromptView = {
        mode: target ? 'update' : 'create',
        site: candidate.registrable,
        username: candidate.username,
        maskedLength: candidate.password.length,
        ...(target?.siteName ? { existingSiteName: target.siteName } : {}),
      };

      this.onBeforeFillOverlay();
      const overlay = this.createOverlay(candidate.passwordInput);
      this.overlay = overlay;
      this.state = 'showing';
      overlay.show(view, {
        onSave: () => {
          void this.confirm(flow);
        },
        onIgnore: () => {
          this.ignore();
        },
        onDismiss: () => {
          this.handleOverlayDismiss(flow);
        },
      });
    } catch {
      if (flow === this.flowId) {
        this.finish();
      }
    }
  }

  private async confirm(flow: number): Promise<void> {
    if (flow !== this.flowId || this.state !== 'showing' || !this.candidate) {
      return;
    }
    this.state = 'saving';
    this.overlay?.dismiss();
    this.overlay = null;

    const candidate = this.candidate;
    const target = this.updateTarget;
    try {
      if (target) {
        await this.request(MESSAGE_TYPES.UPDATE_ENTRY, {
          id: target.id,
          patch: { password: candidate.password },
        });
      } else {
        await this.request(MESSAGE_TYPES.CREATE_ENTRY, {
          entry: {
            siteName: candidate.siteName,
            domain: candidate.domain,
            username: candidate.username,
            password: candidate.password,
            notes: '',
          },
        });
      }
    } catch {
      // 写入失败同样进入终态清理，不保留明文引用。
    }
    if (flow !== this.flowId) {
      return;
    }
    this.finish();
  }

  private ignore(): void {
    if (!this.candidate) {
      this.finish();
      return;
    }
    this.ignored.add(buildIgnoreKey(this.candidate.registrable, this.candidate.username));
    this.finish();
  }

  private handleOverlayDismiss(flow: number): void {
    if (flow !== this.flowId || this.state !== 'showing') {
      return;
    }
    this.finish();
  }

  /** 所有终态统一走这里：关浮层 → 清明文 → 清目标 → 回 idle → 递增流程号。 */
  private finish(): void {
    this.overlay?.dismiss();
    this.overlay = null;
    this.candidate = null;
    this.updateTarget = null;
    this.state = 'idle';
    this.flowId += 1;
  }
}
