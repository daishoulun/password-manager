import { BrowserAPI } from '@/core/browser';
import {
  AUTO_LOCK_ALARM,
  ERROR_CODES,
  MESSAGE_TYPES,
  type ErrorCode,
  type MessageType,
} from '@/core/constants';
import { matches } from '@/core/domain';
import { isVaultMessage, type MessageResponse } from '@/core/messages';
import type {
  EntryInput,
  EntrySummary,
  PendingDecision,
  PendingMode,
  PendingSave,
  Settings,
  StageResult,
  VaultStatus,
} from '@/core/types';
import { toErrorCode, VaultManager } from '@/core/vault';
import { buildPendingView, PendingStore } from './pending-store';

/** 未透传 sender 的旧宿主/测试监听器使用统一回退 tab；真实内容脚本始终带 tab.id。 */
const FALLBACK_TAB_ID = 0;

function ok<T>(data: T): MessageResponse<T> {
  return { ok: true, data };
}

function fail(errorCode: ErrorCode): MessageResponse<never> {
  return { ok: false, errorCode };
}

/** 从宿主 sender 提取 tabId；sender 缺失时回退，sender 存在但无 tab 时拒绝。 */
function senderTabId(sender: unknown): number | null {
  if (sender === undefined || sender === null) {
    return FALLBACK_TAB_ID;
  }
  if (typeof sender !== 'object') {
    return null;
  }
  const tab = (sender as { tab?: unknown }).tab;
  if (!tab || typeof tab !== 'object') {
    return null;
  }
  const id = (tab as { id?: unknown }).id;
  return typeof id === 'number' && Number.isFinite(id) ? id : null;
}

/** 生成全局唯一的 pendingId。 */
function newPendingId(): string {
  const webCrypto = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  return `pending-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isPendingDecision(value: unknown): value is PendingDecision {
  return value === 'save' || value === 'update' || value === 'ignore';
}

/** 后台控制器：消息路由、域名匹配、自动锁定与待保存项生命周期。 */
export class BackgroundController {
  private readonly vault = new VaultManager();
  private readonly pendingStore = new PendingStore();
  private readonly lockAlarmName: string = AUTO_LOCK_ALARM;

  async bootstrap(): Promise<void> {
    await this.vault.bootstrap();
  }

  async onMessage(message: unknown, sender?: unknown): Promise<MessageResponse> {
    if (!isVaultMessage(message)) {
      return fail(ERROR_CODES.VALIDATION_ERROR);
    }

    const type: MessageType = message.type;
    if (type !== MESSAGE_TYPES.LOCK) {
      this.resetAutoLock();
    }

    try {
      return await this.route(type, message.payload, senderTabId(sender));
    } catch (error) {
      return fail(toErrorCode(error));
    }
  }

  /** 任意合法消息都重置自动锁定计时（LOCK 本身除外）。 */
  resetAutoLock(): void {
    if (this.vault.isUnlocked()) {
      void this.scheduleAutoLock();
    }
  }

  async scheduleAutoLock(): Promise<void> {
    const settings: Settings = this.vault.getSettings();
    await BrowserAPI.alarmsCreate(this.lockAlarmName, {
      delayInMinutes: settings.autoLockMinutes,
    });
  }

  /** 定时到点或被用户手动锁定时立即清零内存与暂存密文。 */
  handleAlarm(alarmName: string = this.lockAlarmName): void {
    if (alarmName !== this.lockAlarmName) {
      return;
    }
    this.vault.lock();
    this.pendingStore.clearAll();
    BrowserAPI.setBadgeText('');
  }

  /** 标签页关闭时由 browser.tabs.onRemoved 调用。 */
  removePendingByTab(tabId: number): void {
    this.pendingStore.removeByTab(tabId);
  }

  async handleMatchRequest(url: string): Promise<EntrySummary[]> {
    if (!this.vault.isUnlocked()) {
      return [];
    }
    const mode = this.vault.getSettings().domainMatch;
    return this.vault
      .listSummaries()
      .filter((entry) => matches(entry.domain, url, mode));
  }

  private async route(
    type: MessageType,
    payload: unknown,
    tabId: number | null,
  ): Promise<MessageResponse> {
    const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;

    switch (type) {
      case MESSAGE_TYPES.VAULT_STATUS: {
        const data: VaultStatus = {
          initialized: await this.vault.isInitialized(),
          unlocked: this.vault.isUnlocked(),
        };
        return ok(data);
      }
      case MESSAGE_TYPES.SETUP_MASTER_PASSWORD: {
        await this.vault.setupMasterPassword(String(body.password ?? ''));
        await this.vault.flush();
        await this.scheduleAutoLock();
        return ok({ ok: true });
      }
      case MESSAGE_TYPES.UNLOCK: {
        await this.vault.unlock(String(body.password ?? ''));
        await this.scheduleAutoLock();
        BrowserAPI.setBadgeText('');
        return ok({ ok: true });
      }
      case MESSAGE_TYPES.LOCK: {
        this.handleAlarm();
        await BrowserAPI.alarmsClear(this.lockAlarmName);
        return ok({ ok: true });
      }
      case MESSAGE_TYPES.LIST_ENTRIES:
        return ok({ entries: this.vault.listSummaries() });
      case MESSAGE_TYPES.GET_ENTRY:
        return ok({ entry: this.vault.getEntry(String(body.id ?? '')) });
      case MESSAGE_TYPES.CREATE_ENTRY: {
        const entry = this.vault.createEntry(body.entry as never);
        await this.vault.flush();
        return ok({ entry });
      }
      case MESSAGE_TYPES.UPDATE_ENTRY: {
        const entry = this.vault.updateEntry(String(body.id ?? ''), body.patch as never);
        await this.vault.flush();
        return ok({ entry });
      }
      case MESSAGE_TYPES.DELETE_ENTRY: {
        this.vault.deleteEntry(String(body.id ?? ''));
        await this.vault.flush();
        return ok({ ok: true });
      }
      case MESSAGE_TYPES.MATCH_ENTRIES:
        return ok({ entries: await this.handleMatchRequest(String(body.url ?? '')) });
      case MESSAGE_TYPES.GET_SETTINGS:
        return ok({ settings: this.vault.getSettings() });
      case MESSAGE_TYPES.UPDATE_SETTINGS: {
        const settings = this.vault.updateSettings(body.patch as Partial<Settings>);
        await this.vault.flush();
        if (this.vault.isUnlocked()) {
          await this.scheduleAutoLock();
        }
        return ok({ settings });
      }
      case MESSAGE_TYPES.CHANGE_MASTER_PASSWORD: {
        await this.vault.changeMasterPassword(
          String(body.oldPassword ?? ''),
          String(body.newPassword ?? ''),
        );
        await this.vault.flush();
        this.pendingStore.clearAll();
        await this.scheduleAutoLock();
        return ok({ ok: true });
      }
      case MESSAGE_TYPES.EXPORT_BACKUP:
        return ok({ backup: await this.vault.exportBackup() });
      case MESSAGE_TYPES.IMPORT_BACKUP: {
        const imported = await this.vault.importBackup(
          body.backup as never,
          String(body.password ?? ''),
        );
        this.pendingStore.clearAll();
        await this.scheduleAutoLock();
        return ok({ imported });
      }
      case MESSAGE_TYPES.STAGE_PENDING: {
        const now = Date.now();
        this.pendingStore.sweepExpired(now);
        if (tabId === null) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }
        if (!this.vault.isUnlocked()) {
          return ok<StageResult>({ status: 'skipped', reason: 'locked' });
        }

        const domain = String(body.domain ?? '').trim();
        const registrable = String(body.registrable ?? '').trim();
        const siteName = String(body.siteName ?? '').trim();
        const username = String(body.username ?? '').trim();
        let password = typeof body.password === 'string' ? body.password : '';
        const maskedLength = Number(body.maskedLength);
        const mode: PendingMode = body.mode === 'update' ? 'update' : 'create';
        const updateTargetId =
          typeof body.updateTargetId === 'string' && body.updateTargetId
            ? body.updateTargetId
            : undefined;
        const existingSiteName =
          typeof body.existingSiteName === 'string' && body.existingSiteName
            ? body.existingSiteName
            : undefined;

        if (
          !domain ||
          !registrable ||
          !siteName ||
          siteName.length > 100 ||
          !username ||
          !password ||
          !Number.isInteger(maskedLength) ||
          maskedLength < 0
        ) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }

        const reused = this.pendingStore.findReusable(tabId, registrable, username, now);
        if (reused) {
          return ok<StageResult>({
            status: 'staged',
            pendingId: reused.pendingId,
            view: buildPendingView(reused),
          });
        }

        const sealedPassword = await this.vault.sealForPending(password);
        password = '';

        const pending: PendingSave = {
          pendingId: newPendingId(),
          tabId,
          domain,
          registrable,
          siteName,
          username,
          sealedPassword,
          maskedLength,
          mode,
          ...(updateTargetId ? { updateTargetId } : {}),
          ...(existingSiteName ? { existingSiteName } : {}),
          createdAt: now,
          status: 'pending',
        };
        this.pendingStore.set(pending);
        return ok<StageResult>({
          status: 'staged',
          pendingId: pending.pendingId,
          view: buildPendingView(pending),
        });
      }
      case MESSAGE_TYPES.QUERY_PENDING: {
        const now = Date.now();
        this.pendingStore.sweepExpired(now);
        if (tabId === null) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }
        if (!this.vault.isUnlocked()) {
          return ok({ pending: null });
        }
        const url = typeof body.url === 'string' ? body.url : '';
        if (!url) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }
        return ok({ pending: this.pendingStore.query(tabId, url, now) });
      }
      case MESSAGE_TYPES.DECIDE_PENDING: {
        const now = Date.now();
        this.pendingStore.sweepExpired(now);
        if (tabId === null) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }
        const pendingId = typeof body.pendingId === 'string' ? body.pendingId : '';
        const decision: unknown = body.decision;
        if (!pendingId || !isPendingDecision(decision)) {
          return fail(ERROR_CODES.VALIDATION_ERROR);
        }

        const pending = this.pendingStore.consume(pendingId, tabId, now);
        if (!pending) {
          return fail(ERROR_CODES.NOT_FOUND);
        }
        if (decision === 'ignore') {
          this.pendingStore.setStatus(pendingId, 'ignored');
          return ok({ ok: true });
        }
        if (!this.vault.isUnlocked()) {
          // 保留待保存项供解锁后重试；明文仍未离开 background。
          this.pendingStore.setStatus(pendingId, 'pending');
          return fail(ERROR_CODES.LOCKED);
        }

        try {
          let plain = await this.vault.unsealForPending(pending.sealedPassword);
          // 复用既有写入路由，确保 background 内部只有一条落盘链路。
          const writeMessage =
            pending.mode === 'update' && pending.updateTargetId
              ? {
                  type: MESSAGE_TYPES.UPDATE_ENTRY,
                  payload: { id: pending.updateTargetId, patch: { password: plain } },
                  requestId: `pending-${pendingId}`,
                }
              : {
                  type: MESSAGE_TYPES.CREATE_ENTRY,
                  payload: {
                    entry: {
                      siteName: pending.siteName,
                      domain: pending.domain,
                      username: pending.username,
                      password: plain,
                      notes: '',
                    } as EntryInput,
                  },
                  requestId: `pending-${pendingId}`,
                };
          plain = '';
          const written = await this.onMessage(writeMessage);
          if (!written.ok) {
            this.pendingStore.setStatus(pendingId, 'ignored');
            return fail(written.errorCode ?? ERROR_CODES.STORAGE_ERROR);
          }
          await this.vault.flush();
          this.pendingStore.setStatus(pendingId, 'confirmed');
          return ok({ ok: true });
        } catch (error) {
          // fail-safe：写入失败不保留无法写入的密文。
          this.pendingStore.setStatus(pendingId, 'ignored');
          return fail(toErrorCode(error));
        }
      }
      default:
        return fail(ERROR_CODES.VALIDATION_ERROR);
    }
  }
}

/** 启动后台：注册消息、定时任务、标签页清理与长连接端口。 */
export function startBackground(): BackgroundController {
  const controller = new BackgroundController();
  BrowserAPI.onMessage((message, sender) => controller.onMessage(message, sender));
  BrowserAPI.alarmsOnAlarm((alarm) => controller.handleAlarm(alarm.name));
  BrowserAPI.tabsOnRemoved((tabId) => controller.removePendingByTab(tabId));
  // 保持长连接即可让 MV3 Service Worker 在弹窗打开期间存活。
  BrowserAPI.onConnect(() => undefined);
  void controller.bootstrap().catch(() => undefined);
  return controller;
}

let defaultController: BackgroundController | null = null;
try {
  defaultController = startBackground();
} catch {
  // 在非扩展宿主（如单元测试）中模块可被安全导入，由测试自行注入宿主环境。
}

export { defaultController };
