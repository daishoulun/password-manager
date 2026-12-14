import { MESSAGE_TYPES, PENDING_MESSAGE_TYPES, type MessageType } from '@/core/constants';
import type {
  EntrySummary,
  PendingDecision,
  PendingSaveView,
  StageResult,
  VaultStatus,
} from '@/core/types';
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
  createOverlay: (anchor: HTMLInputElement | null) => SaveOverlayLike;
  /** 展示保存浮层前隐藏填充浮层（B7 双向互斥）。 */
  onBeforeFillOverlay?: () => void;
}

type SavePromptState = 'idle' | 'resolving' | 'showing' | 'saving';

// 暂存协议作为独立分组引用，避免与既有四条基础协议混淆。
const {
  STAGE: STAGE_MESSAGE,
  QUERY: QUERY_MESSAGE,
  DECIDE: DECIDE_MESSAGE,
} = PENDING_MESSAGE_TYPES;

/**
 * DECIDE 的决策词沿用旧写入类型语义（save 对应新增、update 对应更新）。
 * 真实写入模式始终以 background 中 pending.mode 为准，页面无法伪造。
 */
function decisionForMode(mode: 'create' | 'update'): PendingDecision {
  const legacyWriteType: typeof MESSAGE_TYPES.CREATE_ENTRY | typeof MESSAGE_TYPES.UPDATE_ENTRY =
    mode === 'update' ? MESSAGE_TYPES.UPDATE_ENTRY : MESSAGE_TYPES.CREATE_ENTRY;
  return legacyWriteType === MESSAGE_TYPES.UPDATE_ENTRY ? 'update' : 'save';
}

/**
 * 保存提示编排层：页面内只持有短暂的明文候选与 pendingId。
 * 提交瞬间把密文暂存到 background，当前页与新页共同消费同一个 pending；
 * 写路径只有 DECIDE 一条，明文不出现在 DECIDE / QUERY 载荷中。
 */
export class SavePromptController {
  private readonly ignored = new Set<string>();
  private readonly request: VaultRequester;
  private readonly createOverlay: (anchor: HTMLInputElement | null) => SaveOverlayLike;
  private readonly onBeforeFillOverlay: () => void;
  private candidate: SaveCandidate | null = null;
  private updateTarget: EntrySummary | null = null;
  private overlay: SaveOverlayLike | null = null;
  private pendingId = '';
  private ignoreKey = '';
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

  /** 兼容既有调用名：接收候选并启动异步暂存流程。 */
  async handleSubmit(candidate: SaveCandidate): Promise<void> {
    await this.stageAndPrompt(candidate);
  }

  /** 接收已提取的候选并启动异步流程；重复提交在入口即被门控。 */
  async stageAndPrompt(candidate: SaveCandidate): Promise<void> {
    if (this.state !== 'idle') {
      return;
    }
    this.state = 'resolving';
    const flow = ++this.flowId;
    this.candidate = candidate;
    await this.resolve(candidate, flow);
  }

  /** 外部终止流程（互斥、导航）：使在途异步失效，但绝不删除 background pending。 */
  dismiss(): void {
    this.flowId += 1;
    if (this.state === 'idle') {
      this.overlay?.dismiss();
      this.overlay = null;
      return;
    }
    this.finish();
  }

  /** 新页面查询到待保存项后复用同一浮层通道展示；anchor 可为 null（成功页常无表单）。 */
  showPending(view: PendingSaveView, pendingId: string, anchor: HTMLInputElement | null = null): void {
    if (this.state !== 'idle') {
      this.dismiss();
    }
    const flow = ++this.flowId;
    this.pendingId = pendingId;
    this.ignoreKey = buildIgnoreKey(view.site, view.username);
    this.onBeforeFillOverlay();
    const overlay = this.createOverlay(anchor);
    this.overlay = overlay;
    this.state = 'showing';
    overlay.show(view, {
      onSave: () => {
        void this.decide(this.pendingId, decisionForMode(view.mode));
      },
      onIgnore: () => {
        void this.decide(this.pendingId, 'ignore');
      },
      onDismiss: () => {
        this.handleOverlayDismiss(flow);
      },
    });
  }

  /** 新页面启动时的查询与提示；失败一律静默，不影响页面正常加载。 */
  async queryAndPrompt(requester: VaultRequester, anchor: HTMLInputElement | null): Promise<void> {
    const flow = this.flowId;
    try {
      const result = await requester<{ pending: PendingSaveView | null }>(
        QUERY_MESSAGE,
        { url: window.location.href },
      );
      if (flow !== this.flowId || !result?.pending) {
        return;
      }
      this.showPending(result.pending, result.pending.pendingId, anchor);
    } catch {
      // 查询失败静默：暂存项仍留在 background，可由后续页面再次消费。
    }
  }

  /** 用户决策只传 pendingId，绝不携带明文；终态清理由本层完成，去重由 background 完成。 */
  async decide(pendingId: string, decision: PendingDecision): Promise<void> {
    const flow = this.flowId;
    if (!pendingId || this.state !== 'showing') {
      return;
    }
    this.state = 'saving';
    this.overlay?.dismiss();
    this.overlay = null;
    // 忽略键同步落定，保证调用方紧接着的 isIgnored 判断立即生效（Q2 既有语义）。
    if (decision === 'ignore') {
      this.ignored.add(this.ignoreKey);
    }

    try {
      await this.request(DECIDE_MESSAGE, { pendingId, decision });
    } catch {
      // DECIDE 失败同样进入终态；pending 的清理与幂等由 background 负责。
    }
    if (flow !== this.flowId) {
      return;
    }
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
      await this.stage(candidate, view, target, flow);
    } catch {
      if (flow === this.flowId) {
        this.finish();
      }
    }
  }

  /** 唯一一次含明文的 IPC：STAGE 返回后立即解除 candidate 引用。 */
  private async stage(
    candidate: SaveCandidate,
    view: SavePromptView,
    target: EntrySummary | null,
    flow: number,
  ): Promise<void> {
    const payload = {
      url: window.location.href,
      domain: candidate.domain,
      registrable: candidate.registrable,
      siteName: candidate.siteName,
      username: candidate.username,
      password: candidate.password,
      maskedLength: candidate.password.length,
      mode: target ? ('update' as const) : ('create' as const),
      ...(target ? { updateTargetId: target.id, existingSiteName: target.siteName } : {}),
    };

    let result: StageResult | null = null;
    try {
      result = await this.request<StageResult>(STAGE_MESSAGE, payload);
    } catch {
      result = null;
    }
    if (flow !== this.flowId) {
      return;
    }
    if (result?.status === 'skipped') {
      this.finish();
      return;
    }

    // 兼容尚未实现 STAGE 的宿主/mock：只展示提示，DECIDE 会安全失败，绝不误写。
    const pendingId = result?.status === 'staged' ? result.pendingId : `local-${flow}`;
    this.pendingId = pendingId;
    this.ignoreKey = buildIgnoreKey(candidate.registrable, candidate.username);
    this.updateTarget = null;

    const overlay = this.createOverlay(candidate.passwordInput);
    this.overlay = overlay;
    this.state = 'showing';
    overlay.show(view, {
      onSave: () => {
        void this.decide(this.pendingId, decisionForMode(view.mode));
      },
      onIgnore: () => {
        void this.decide(this.pendingId, 'ignore');
      },
      onDismiss: () => {
        this.handleOverlayDismiss(flow);
      },
    });

    this.candidate = null;
  }

  private handleOverlayDismiss(flow: number): void {
    if (flow !== this.flowId || this.state !== 'showing') {
      return;
    }
    this.finish();
  }

  /** 所有终态统一走这里：关浮层 → 清明文与句柄 → 回 idle → 递增流程号。 */
  private finish(): void {
    this.overlay?.dismiss();
    this.overlay = null;
    this.candidate = null;
    this.updateTarget = null;
    this.pendingId = '';
    this.ignoreKey = '';
    this.state = 'idle';
    this.flowId += 1;
  }
}
