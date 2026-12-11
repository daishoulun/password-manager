import { beforeEach, describe, expect, it } from 'vitest';
import { BackgroundController } from '@/background';
import { BrowserAPI } from '@/core/browser';
import { AUTO_LOCK_ALARM, MESSAGE_TYPES, STORAGE_KEYS } from '@/core/constants';
import { isVaultMessage, MessageError, requestVault } from '@/core/messages';
import type { BackupFile, EntryInput } from '@/core/types';
import { installBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

const MASTER = 'integration-master-password';
const ENTRY: EntryInput = {
  siteName: '示例站点',
  domain: 'www.example.com',
  username: 'tester',
  password: 'Generated#Value42',
  notes: '集成测试条目',
};

let env: MockBrowserEnvironment;
let controller: BackgroundController;

beforeEach(async () => {
  env = installBrowserMock();
  controller = new BackgroundController();
  BrowserAPI.onMessage((message) => controller.onMessage(message));
  BrowserAPI.alarmsOnAlarm((alarm) => controller.handleAlarm(alarm.name));
  await controller.bootstrap();
});

describe('端到端消息链路', () => {
  it('setup → unlock → CRUD → 匹配 → 备份 → lock 全链路通过', async () => {
    expect(await requestVault(MESSAGE_TYPES.VAULT_STATUS)).toEqual({
      initialized: false,
      unlocked: false,
    });

    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER });
    expect(await requestVault(MESSAGE_TYPES.VAULT_STATUS)).toEqual({
      initialized: true,
      unlocked: true,
    });

    const created = await requestVault(MESSAGE_TYPES.CREATE_ENTRY, { entry: ENTRY });
    expect(created.entry.password).toBe(ENTRY.password);
    const listed = await requestVault(MESSAGE_TYPES.LIST_ENTRIES);
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).not.toHaveProperty('password');

    const matched = await requestVault(MESSAGE_TYPES.MATCH_ENTRIES, {
      url: 'https://www.example.com/signin',
    });
    expect(matched.entries).toHaveLength(1);
    const phishing = await requestVault(MESSAGE_TYPES.MATCH_ENTRIES, {
      url: 'https://evil-example.com/signin',
    });
    expect(phishing.entries).toHaveLength(0);

    const detail = await requestVault(MESSAGE_TYPES.GET_ENTRY, { id: created.entry.id });
    expect(detail.entry.username).toBe('tester');

    await requestVault(MESSAGE_TYPES.UPDATE_ENTRY, {
      id: created.entry.id,
      patch: { siteName: '更新后的站点' },
    });
    expect((await requestVault(MESSAGE_TYPES.LIST_ENTRIES)).entries[0]?.siteName).toBe('更新后的站点');

    const backupResponse = await requestVault(MESSAGE_TYPES.EXPORT_BACKUP);
    const backup = backupResponse.backup as BackupFile;
    expect(backup.format).toBe('pv-backup');

    await requestVault(MESSAGE_TYPES.LOCK);
    expect((await requestVault(MESSAGE_TYPES.VAULT_STATUS)).unlocked).toBe(false);
    await expect(requestVault(MESSAGE_TYPES.LIST_ENTRIES)).rejects.toBeInstanceOf(MessageError);

    await requestVault(MESSAGE_TYPES.IMPORT_BACKUP, { backup, password: MASTER });
    expect((await requestVault(MESSAGE_TYPES.LIST_ENTRIES)).entries).toHaveLength(1);

    await requestVault(MESSAGE_TYPES.DELETE_ENTRY, { id: created.entry.id });
    expect((await requestVault(MESSAGE_TYPES.LIST_ENTRIES)).entries).toHaveLength(0);

    expect([...env.store.keys()].sort()).toEqual(
      [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
    );
    expect(JSON.stringify([...env.store.values()])).not.toContain(ENTRY.password);
  });

  it('错误码、消息校验与自动锁定均按协议工作', async () => {
    const response = await BrowserAPI.sendMessage({ type: 'UNKNOWN_TYPE', requestId: 'bad' });
    expect(response).toMatchObject({ ok: false, errorCode: 'VALIDATION_ERROR' });
    expect(isVaultMessage({ type: 'LOCK', requestId: 'x' })).toBe(true);
    expect(isVaultMessage({ type: 'LOCK' })).toBe(false);

    await expect(requestVault(MESSAGE_TYPES.UNLOCK)).rejects.toMatchObject({
      errorCode: 'NOT_INITIALIZED',
    });
    await requestVault(MESSAGE_TYPES.SETUP_MASTER_PASSWORD, { password: MASTER });
    expect(env.createdAlarms.some((item) => item.name === AUTO_LOCK_ALARM)).toBe(true);

    env.fireAlarm(AUTO_LOCK_ALARM);
    expect((await requestVault(MESSAGE_TYPES.VAULT_STATUS)).unlocked).toBe(false);

    const settings = await requestVault(MESSAGE_TYPES.UPDATE_SETTINGS, {
      patch: { autoLockMinutes: 15, domainMatch: 'subdomain', autoFillEnabled: true },
    });
    expect(settings.settings.autoLockMinutes).toBe(15);
    expect(settings.settings.autoFillEnabled).toBe(true);
  });
});
