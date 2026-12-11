import { BrowserAPI } from '@/core/browser';
import { AUTO_LOCK_ALARM, ERROR_CODES, MESSAGE_TYPES, type ErrorCode, type MessageType } from '@/core/constants';
import { matches } from '@/core/domain';
import { isVaultMessage, type MessageResponse } from '@/core/messages';
import type { EntrySummary, Settings, VaultStatus } from '@/core/types';
import { toErrorCode, VaultManager } from '@/core/vault';

function ok<T>(data: T): MessageResponse<T> {
  return { ok: true, data };
}

function fail(errorCode: ErrorCode): MessageResponse<never> {
  return { ok: false, errorCode };
}

/** 后台控制器：消息路由、域名匹配、自动锁定。 */
export class BackgroundController {
  private readonly vault = new VaultManager();
  private readonly lockAlarmName: string = AUTO_LOCK_ALARM;

  async bootstrap(): Promise<void> {
    await this.vault.bootstrap();
  }

  async onMessage(message: unknown): Promise<MessageResponse> {
    if (!isVaultMessage(message)) {
      return fail(ERROR_CODES.VALIDATION_ERROR);
    }

    const type: MessageType = message.type;
    if (type !== MESSAGE_TYPES.LOCK) {
      this.resetAutoLock();
    }

    try {
      return await this.route(type, message.payload);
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

  /** 定时到点或被用户手动锁定时立即清零内存。 */
  handleAlarm(alarmName: string = this.lockAlarmName): void {
    if (alarmName !== this.lockAlarmName) {
      return;
    }
    this.vault.lock();
    BrowserAPI.setBadgeText('');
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

  private async route(type: MessageType, payload: unknown): Promise<MessageResponse> {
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
        await this.scheduleAutoLock();
        return ok({ imported });
      }
      default:
        return fail(ERROR_CODES.VALIDATION_ERROR);
    }
  }
}

/** 启动后台：注册消息、定时任务与长连接端口。 */
export function startBackground(): BackgroundController {
  const controller = new BackgroundController();
  BrowserAPI.onMessage((message) => controller.onMessage(message));
  BrowserAPI.alarmsOnAlarm((alarm) => controller.handleAlarm(alarm.name));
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
