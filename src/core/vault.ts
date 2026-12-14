import { BrowserAPI } from './browser';
import {
  ALLOWED_AUTO_LOCK_MINUTES,
  BACKUP_FORMAT,
  BACKUP_VERSION,
  DEFAULT_SETTINGS,
  ERROR_CODES,
  ERROR_MESSAGES,
  KDF,
  MIN_MASTER_PASSWORD_LENGTH,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  type ErrorCode,
} from './constants';
import { decrypt, deriveKey, encrypt, generateSalt, randomBytes } from './crypto';
import { normalizeHost } from './domain';
import type {
  BackupFile,
  EncryptedPayload,
  EntryInput,
  EntryPatch,
  EntrySummary,
  KdfParams,
  Settings,
  VaultData,
  VaultEntry,
  VaultMeta,
} from './types';

export class VaultError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message?: string) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = 'VaultError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isStringInRange(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

function isKdfParams(value: unknown): value is KdfParams {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.alg === KDF.ALG &&
    Number.isInteger(value.iterations) &&
    (value.iterations as number) >= KDF.ITERATIONS &&
    value.keyLength === KDF.KEY_LENGTH &&
    typeof value.salt === 'string' &&
    value.salt.length > 0
  );
}

function isVaultMeta(value: unknown): value is VaultMeta {
  if (!isRecord(value) || !isKdfParams(value.kdf)) {
    return false;
  }
  return (
    value.schemaVersion === SCHEMA_VERSION &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.v === 1 &&
    value.alg === 'AES-256-GCM' &&
    typeof value.iv === 'string' &&
    typeof value.authTag === 'string' &&
    typeof value.ct === 'string'
  );
}

function isVaultEntry(value: unknown): value is VaultEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    typeof value.siteName === 'string' &&
    typeof value.domain === 'string' &&
    typeof value.username === 'string' &&
    typeof value.password === 'string' &&
    typeof value.notes === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

function parseVaultData(json: string): VaultData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new VaultError('INVALID_BACKUP', '解密后的数据不是合法的 JSON。');
  }
  if (
    !isRecord(parsed) ||
    parsed.schemaVersion !== SCHEMA_VERSION ||
    !Array.isArray(parsed.entries) ||
    !parsed.entries.every(isVaultEntry)
  ) {
    throw new VaultError('INVALID_BACKUP', '解密后的数据结构不符合保险箱格式。');
  }
  return { schemaVersion: SCHEMA_VERSION, entries: parsed.entries.map((entry) => ({ ...entry })) };
}

function isBackupFile(value: unknown): value is BackupFile {
  if (!isRecord(value)) {
    return false;
  }
  return (
    value.format === BACKUP_FORMAT &&
    value.version === BACKUP_VERSION &&
    isKdfParams(value.kdf) &&
    isEncryptedPayload(value.payload) &&
    typeof value.exportedAt === 'string'
  );
}

function sanitizeSettings(value: unknown): Settings {
  const source = isRecord(value) ? value : {};
  const minutes = ALLOWED_AUTO_LOCK_MINUTES.includes(source.autoLockMinutes as number)
    ? (source.autoLockMinutes as Settings['autoLockMinutes'])
    : DEFAULT_SETTINGS.autoLockMinutes;
  const domainMatch =
    source.domainMatch === 'exact' || source.domainMatch === 'subdomain'
      ? source.domainMatch
      : DEFAULT_SETTINGS.domainMatch;
  const theme =
    source.theme === 'system' || source.theme === 'light' || source.theme === 'dark'
      ? source.theme
      : DEFAULT_SETTINGS.theme;
  return {
    autoLockMinutes: minutes,
    domainMatch,
    autoFillEnabled:
      typeof source.autoFillEnabled === 'boolean'
        ? source.autoFillEnabled
        : DEFAULT_SETTINGS.autoFillEnabled,
    clipboardClearSeconds:
      typeof source.clipboardClearSeconds === 'number' &&
      Number.isFinite(source.clipboardClearSeconds) &&
      source.clipboardClearSeconds >= 0 &&
      source.clipboardClearSeconds <= 300
        ? source.clipboardClearSeconds
        : DEFAULT_SETTINGS.clipboardClearSeconds,
    theme,
  };
}

function validateEntryInput(input: EntryInput): void {
  if (!isRecord(input)) {
    throw new VaultError('VALIDATION_ERROR');
  }
  if (typeof input.siteName !== 'string' || input.siteName.trim().length === 0 || input.siteName.length > 100) {
    throw new VaultError('VALIDATION_ERROR', '站点名称需在 1 到 100 个字符之间。');
  }
  if (typeof input.domain !== 'string' || !normalizeHost(input.domain)) {
    throw new VaultError('VALIDATION_ERROR', '请输入有效的域名。');
  }
  if (typeof input.username !== 'string' || !isStringInRange(input.username, 500)) {
    throw new VaultError('VALIDATION_ERROR', '用户名格式无效。');
  }
  if (typeof input.password !== 'string' || input.password.length === 0) {
    throw new VaultError('VALIDATION_ERROR', '密码不能为空。');
  }
  if (!isStringInRange(input.notes, 500)) {
    throw new VaultError('VALIDATION_ERROR', '备注不能超过 500 个字符。');
  }
}

function normalizeEntry(input: EntryInput): EntryInput {
  return {
    siteName: input.siteName.trim(),
    domain: normalizeHost(input.domain),
    username: input.username,
    password: input.password,
    notes: input.notes,
  };
}

function newId(): string {
  const webCrypto = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  const bytes = randomBytes(16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 保险箱管理器。
 * 唯一持有主密码派生密钥与明文缓存的类；所有加解密只在此处执行。
 */
export class VaultManager {
  private sessionKey: CryptoKey | null = null;
  private cache: VaultData | null = null;
  private meta: VaultMeta | null = null;
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private pendingPersist: Promise<void> = Promise.resolve();
  private pendingError: VaultError | null = null;

  /** 等待所有由同步 CRUD 触发的异步持久化完成；background 在回复消息前调用。 */
  async flush(): Promise<void> {
    await this.pendingPersist;
    if (this.pendingError) {
      const error = this.pendingError;
      this.pendingError = null;
      throw error;
    }
  }

  /** 从存储恢复元数据与设置（不含密钥）。 */
  async bootstrap(): Promise<void> {
    const storedSettings = await BrowserAPI.storageGet<Partial<Settings>>(STORAGE_KEYS.SETTINGS);
    this.settings = sanitizeSettings(storedSettings);
    const storedMeta = await BrowserAPI.storageGet<VaultMeta>(STORAGE_KEYS.META);
    this.meta = isVaultMeta(storedMeta) ? storedMeta : null;
  }

  async isInitialized(): Promise<boolean> {
    const storedMeta = await BrowserAPI.storageGet<VaultMeta>(STORAGE_KEYS.META);
    if (isVaultMeta(storedMeta)) {
      this.meta = storedMeta;
      return true;
    }
    this.meta = null;
    return false;
  }

  isUnlocked(): boolean {
    return this.sessionKey !== null && this.cache !== null;
  }

  /**
   * 用当前 sessionKey 与全新 IV 加密暂存密码。
   * 仅做内存加密，不触碰持久化队列与存储键。
   */
  async sealForPending(plain: string): Promise<EncryptedPayload> {
    return encrypt(plain, this.requireKey());
  }

  /** 解密暂存密码；密钥已轮换或锁定时抛 LOCKED。 */
  async unsealForPending(payload: EncryptedPayload): Promise<string> {
    return decrypt(payload, this.requireKey());
  }

  /** 首次设置主密码：生成盐、派生密钥、加密空保险箱并落盘。 */
  async setupMasterPassword(password: string): Promise<void> {
    if (await this.isInitialized()) {
      throw new VaultError('ALREADY_INITIALIZED');
    }
    this.validateMasterPassword(password);

    const kdf: KdfParams = {
      alg: KDF.ALG,
      iterations: KDF.ITERATIONS,
      salt: generateSalt(),
      keyLength: KDF.KEY_LENGTH,
    };
    const key = await deriveKey(password, kdf);
    const now = new Date().toISOString();
    const meta: VaultMeta = { schemaVersion: SCHEMA_VERSION, kdf, createdAt: now, updatedAt: now };
    const data: VaultData = { schemaVersion: SCHEMA_VERSION, entries: [] };
    const payload = await encrypt(JSON.stringify(data), key);

    try {
      await this.writeStorage(meta, payload);
    } catch (error) {
      this.sessionKey = null;
      this.cache = null;
      throw error;
    }
    this.sessionKey = key;
    this.cache = data;
    this.meta = meta;
  }

  /** 使用主密码解密存储；错误密码统一抛出 INVALID_PASSWORD。 */
  async unlock(password: string): Promise<void> {
    const storedMeta = await BrowserAPI.storageGet<VaultMeta>(STORAGE_KEYS.META);
    const storedPayload = await BrowserAPI.storageGet<EncryptedPayload>(STORAGE_KEYS.DATA);
    if (!isVaultMeta(storedMeta) || !isEncryptedPayload(storedPayload)) {
      throw new VaultError('NOT_INITIALIZED');
    }
    // 空密码属于认证失败，必须在进入 KDF 之前映射为协议错误码。
    if (typeof password !== 'string' || password.length === 0) {
      throw new VaultError('INVALID_PASSWORD');
    }

    let key: CryptoKey;
    let json: string;
    try {
      key = await deriveKey(password, storedMeta.kdf);
      json = await decrypt(storedPayload, key);
    } catch {
      throw new VaultError('INVALID_PASSWORD');
    }
    const data = parseVaultData(json);
    this.sessionKey = key;
    this.cache = data;
    this.meta = storedMeta;
  }

  /** 立即清零内存中的密钥与明文缓存（fail-safe）。 */
  lock(): void {
    this.sessionKey = null;
    this.cache = null;
  }

  listSummaries(): EntrySummary[] {
    const data = this.assertUnlocked();
    return data.entries.map((entry) => ({
      id: entry.id,
      siteName: entry.siteName,
      domain: entry.domain,
      username: entry.username,
      updatedAt: entry.updatedAt,
    }));
  }

  getEntry(id: string): VaultEntry {
    const data = this.assertUnlocked();
    const found = data.entries.find((entry) => entry.id === id);
    if (!found) {
      throw new VaultError('NOT_FOUND');
    }
    return { ...found };
  }

  createEntry(input: EntryInput): VaultEntry {
    const data = this.assertUnlocked();
    validateEntryInput(input);
    const now = new Date().toISOString();
    const entry: VaultEntry = {
      ...normalizeEntry(input),
      id: newId(),
      createdAt: now,
      updatedAt: now,
    };
    data.entries.push(entry);
    this.persistSyncGuard();
    return { ...entry };
  }

  updateEntry(id: string, patch: EntryPatch): VaultEntry {
    const data = this.assertUnlocked();
    const index = data.entries.findIndex((entry) => entry.id === id);
    if (index < 0) {
      throw new VaultError('NOT_FOUND');
    }
    const original = data.entries[index];
    if (!original) {
      throw new VaultError('NOT_FOUND');
    }
    const merged: EntryInput = {
      siteName: typeof patch.siteName === 'string' ? patch.siteName : original.siteName,
      domain: typeof patch.domain === 'string' ? patch.domain : original.domain,
      username: typeof patch.username === 'string' ? patch.username : original.username,
      password: typeof patch.password === 'string' ? patch.password : original.password,
      notes: typeof patch.notes === 'string' ? patch.notes : original.notes,
    };
    validateEntryInput(merged);
    const updated: VaultEntry = {
      ...original,
      ...normalizeEntry(merged),
      updatedAt: new Date().toISOString(),
    };
    data.entries[index] = updated;
    this.persistSyncGuard();
    return { ...updated };
  }

  deleteEntry(id: string): void {
    const data = this.assertUnlocked();
    const index = data.entries.findIndex((entry) => entry.id === id);
    if (index < 0) {
      throw new VaultError('NOT_FOUND');
    }
    data.entries.splice(index, 1);
    this.persistSyncGuard();
  }

  /** 修改主密码：先用旧密码验证，再换新盐新密钥重加密，旧密钥立即清零。 */
  async changeMasterPassword(oldPassword: string, newPassword: string): Promise<void> {
    this.assertUnlocked();
    this.validateMasterPassword(newPassword);
    const meta = this.requireMeta();
    const storedPayload = await BrowserAPI.storageGet<EncryptedPayload>(STORAGE_KEYS.DATA);
    if (!isEncryptedPayload(storedPayload)) {
      throw new VaultError('STORAGE_ERROR', '无法读取当前加密数据。');
    }

    let oldKey: CryptoKey;
    try {
      oldKey = await deriveKey(oldPassword, meta.kdf);
      await decrypt(storedPayload, oldKey);
    } catch {
      throw new VaultError('INVALID_PASSWORD');
    }

    const nextKdf: KdfParams = {
      alg: KDF.ALG,
      iterations: KDF.ITERATIONS,
      salt: generateSalt(),
      keyLength: KDF.KEY_LENGTH,
    };
    const nextKey = await deriveKey(newPassword, nextKdf);
    const data = this.requireCache();
    const payload = await encrypt(JSON.stringify(data), nextKey);
    const now = new Date().toISOString();
    const nextMeta: VaultMeta = {
      schemaVersion: SCHEMA_VERSION,
      kdf: nextKdf,
      createdAt: meta.createdAt,
      updatedAt: now,
    };
    await this.writeStorage(nextMeta, payload);
    this.sessionKey = null;
    oldKey = null as unknown as CryptoKey;
    this.sessionKey = nextKey;
    this.meta = nextMeta;
  }

  /** 用当前密钥与新 IV 重加密，导出可迁移的加密备份。 */
  async exportBackup(): Promise<BackupFile> {
    this.assertUnlocked();
    const payload = await encrypt(JSON.stringify(this.requireCache()), this.requireKey());
    return {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      kdf: this.requireMeta().kdf,
      payload,
      exportedAt: new Date().toISOString(),
    };
  }

  /** 校验备份、按备份 KDF 派生解密，覆盖当前保险箱。 */
  async importBackup(file: BackupFile, password: string): Promise<number> {
    if (!isBackupFile(file)) {
      throw new VaultError('INVALID_BACKUP');
    }
    let key: CryptoKey;
    try {
      key = await deriveKey(password, file.kdf);
    } catch {
      throw new VaultError('INVALID_BACKUP', '备份文件的 KDF 参数无效。');
    }
    let data: VaultData;
    try {
      data = parseVaultData(await decrypt(file.payload, key));
    } catch (error) {
      if (error instanceof VaultError && error.code === 'INVALID_BACKUP') {
        throw error;
      }
      throw new VaultError('INVALID_PASSWORD', '备份密码错误或完整性校验失败。');
    }

    const now = new Date().toISOString();
    const meta: VaultMeta = {
      schemaVersion: SCHEMA_VERSION,
      kdf: file.kdf,
      createdAt: now,
      updatedAt: now,
    };
    const payload = await encrypt(JSON.stringify(data), key);
    await this.writeStorage(meta, payload);
    this.sessionKey = key;
    this.cache = data;
    this.meta = meta;
    return data.entries.length;
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    if (!isRecord(patch)) {
      throw new VaultError('VALIDATION_ERROR');
    }
    this.settings = sanitizeSettings({ ...this.settings, ...patch });
    const settingsSnapshot = { ...this.settings };
    this.enqueuePersist(async () => {
      try {
        await BrowserAPI.storageSet({ [STORAGE_KEYS.SETTINGS]: settingsSnapshot });
      } catch {
        throw new VaultError('STORAGE_ERROR');
      }
    });
    return { ...this.settings };
  }

  private validateMasterPassword(password: string): void {
    if (typeof password !== 'string' || password.length < MIN_MASTER_PASSWORD_LENGTH) {
      throw new VaultError('WEAK_PASSWORD');
    }
  }

  private assertUnlocked(): VaultData {
    if (!this.isUnlocked()) {
      throw new VaultError('LOCKED');
    }
    return this.requireCache();
  }

  private requireCache(): VaultData {
    if (!this.cache) {
      throw new VaultError('LOCKED');
    }
    return this.cache;
  }

  private requireKey(): CryptoKey {
    if (!this.sessionKey) {
      throw new VaultError('LOCKED');
    }
    return this.sessionKey;
  }

  private requireMeta(): VaultMeta {
    if (!this.meta) {
      throw new VaultError('NOT_INITIALIZED');
    }
    return this.meta;
  }

  /**
   * 同步 CRUD 保持架构约定的同步签名：变更先落到内存缓存，加密写盘排入队列，
   * 消息层在响应前调用 flush() 确保持久化完成且错误可感知。
   */
  private persistSyncGuard(): void {
    this.enqueuePersist(() => this.persist());
  }

  private enqueuePersist(task: () => Promise<void>): void {
    this.pendingPersist = this.pendingPersist.then(async () => {
      try {
        await task();
      } catch (error) {
        this.pendingError = error instanceof VaultError ? error : new VaultError('STORAGE_ERROR');
      }
    });
  }

  private async persist(): Promise<void> {
    const data = this.assertUnlocked();
    const payload = await encrypt(JSON.stringify(data), this.requireKey());
    await this.writeStorage(this.requireMeta(), payload);
  }

  private async writeStorage(meta: VaultMeta, payload: EncryptedPayload): Promise<void> {
    try {
      await BrowserAPI.storageSet({
        [STORAGE_KEYS.META]: meta,
        [STORAGE_KEYS.DATA]: payload,
        [STORAGE_KEYS.SETTINGS]: this.settings,
      });
    } catch {
      throw new VaultError('STORAGE_ERROR');
    }
  }
}

/** 供调用方把任意异常映射为协议错误码。 */
export function toErrorCode(error: unknown): ErrorCode {
  if (error instanceof VaultError) {
    return error.code;
  }
  return ERROR_CODES.UNKNOWN_ERROR;
}
