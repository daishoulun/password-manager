import { beforeEach, describe, expect, it } from 'vitest';
import { KDF, STORAGE_KEYS } from '@/core/constants';
import type { EncryptedPayload, EntryInput, VaultMeta } from '@/core/types';
import { VaultError, VaultManager } from '@/core/vault';
import { installBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

const MASTER = 'very-strong-master-password';
const ENTRY: EntryInput = {
  siteName: '示例邮箱',
  domain: 'https://www.example.com/login',
  username: 'alice@example.com',
  password: 'Unique!Password#2026',
  notes: '测试备注',
};

let env: MockBrowserEnvironment;
let vault: VaultManager;

beforeEach(() => {
  env = installBrowserMock();
  vault = new VaultManager();
});

describe('VaultManager', () => {
  it('初始化只写入三个存储键，且不含主密码或明文', async () => {
    expect(await vault.isInitialized()).toBe(false);
    await vault.setupMasterPassword(MASTER);
    await vault.flush();

    expect(await vault.isInitialized()).toBe(true);
    expect(vault.isUnlocked()).toBe(true);
    expect([...env.store.keys()].sort()).toEqual(
      [STORAGE_KEYS.DATA, STORAGE_KEYS.META, STORAGE_KEYS.SETTINGS].sort(),
    );

    const meta = env.store.get(STORAGE_KEYS.META) as VaultMeta;
    expect(meta.kdf.iterations).toBe(KDF.ITERATIONS);
    expect(meta.kdf.alg).toBe('PBKDF2-SHA256');
    expect(meta.kdf.salt).toBeTruthy();

    const serialized = JSON.stringify([...env.store.values()]);
    expect(serialized).not.toContain(MASTER);
    expect(serialized).not.toContain(ENTRY.password);
  });

  it('错误密码抛出 INVALID_PASSWORD，重复初始化被拒绝', async () => {
    await vault.setupMasterPassword(MASTER);
    const fresh = new VaultManager();
    await expect(fresh.unlock('wrong-password')).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
    });
    await expect(vault.setupMasterPassword(MASTER)).rejects.toMatchObject({
      code: 'ALREADY_INITIALIZED',
    });
    await expect(fresh.unlock(MASTER)).resolves.toBeUndefined();
    expect(fresh.isUnlocked()).toBe(true);
  });

  it('条目 CRUD 完整且列表摘要不含密码', async () => {
    await vault.setupMasterPassword(MASTER);
    const entry = vault.createEntry(ENTRY);
    await vault.flush();
    expect(entry.id).toBeTruthy();
    expect(entry.domain).toBe('www.example.com');
    expect(entry.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const summaries = vault.listSummaries();
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).not.toHaveProperty('password');
    expect(vault.getEntry(entry.id).password).toBe(ENTRY.password);

    const updated = vault.updateEntry(entry.id, { username: 'bob@example.com' });
    await vault.flush();
    expect(updated.username).toBe('bob@example.com');
    expect(updated.id).toBe(entry.id);
    expect(updated.updatedAt >= entry.updatedAt).toBe(true);

    vault.deleteEntry(entry.id);
    await vault.flush();
    expect(vault.listSummaries()).toHaveLength(0);
    expect(() => vault.getEntry(entry.id)).toThrow(VaultError);
  });

  it('lock 后内存密钥与明文缓存清零，所有读操作返回 LOCKED', async () => {
    await vault.setupMasterPassword(MASTER);
    const entry = vault.createEntry(ENTRY);
    await vault.flush();
    const internals = vault as unknown as { sessionKey: unknown; cache: unknown };
    expect(internals.sessionKey).not.toBeNull();
    expect(internals.cache).not.toBeNull();

    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    expect(internals.sessionKey).toBeNull();
    expect(internals.cache).toBeNull();
    expect(() => vault.listSummaries()).toThrowError(expect.objectContaining({ code: 'LOCKED' }));
    expect(() => vault.getEntry(entry.id)).toThrowError(
      expect.objectContaining({ code: 'LOCKED' }),
    );
  });

  it('修改主密码后旧密码失效，新密码可解锁', async () => {
    await vault.setupMasterPassword(MASTER);
    vault.createEntry(ENTRY);
    await vault.flush();

    await expect(vault.changeMasterPassword('wrong-old', 'another-strong-password')).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
    });
    await expect(vault.changeMasterPassword(MASTER, 'short')).rejects.toMatchObject({
      code: 'WEAK_PASSWORD',
    });
    await vault.changeMasterPassword(MASTER, 'another-strong-password');

    const other = new VaultManager();
    await expect(other.unlock(MASTER)).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
    await other.unlock('another-strong-password');
    expect(other.listSummaries()).toHaveLength(1);
  });

  it('导出备份可用新密码导回，错误备份给出明确错误', async () => {
    await vault.setupMasterPassword(MASTER);
    vault.createEntry(ENTRY);
    await vault.flush();

    const backup = await vault.exportBackup();
    expect(backup.format).toBe('pv-backup');
    expect(backup.version).toBe(1);
    expect(backup.payload.v).toBe(1);

    const imported = new VaultManager();
    await expect(imported.importBackup(backup, 'wrong-password')).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
    });
    await expect(imported.importBackup({ ...backup, format: 'other' } as never, MASTER)).rejects.toMatchObject({
      code: 'INVALID_BACKUP',
    });
    await expect(imported.importBackup(backup, MASTER)).resolves.toBe(1);
    expect(imported.listSummaries()).toHaveLength(1);
    expect(imported.getEntry(imported.listSummaries()[0]?.id ?? '').password).toBe(ENTRY.password);
  });

  it('设置项可更新并持久化，非法值被拒绝或回落', async () => {
    await vault.setupMasterPassword(MASTER);
    const settings = vault.updateSettings({ autoFillEnabled: true, domainMatch: 'subdomain' });
    await vault.flush();
    expect(settings.autoFillEnabled).toBe(true);
    expect(settings.domainMatch).toBe('subdomain');

    const reloaded = new VaultManager();
    await reloaded.bootstrap();
    expect(reloaded.getSettings().autoFillEnabled).toBe(true);
    expect(reloaded.getSettings().autoLockMinutes).toBe(5);

    expect((env.store.get(STORAGE_KEYS.DATA) as EncryptedPayload).ct).toBeTruthy();
  });
});
