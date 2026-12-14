/** 一条完整凭据；password 仅存在于进程内存中，落盘前整体加密。 */
export interface VaultEntry {
  id: string;
  siteName: string;
  domain: string;
  username: string;
  password: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

/** 新增条目时的输入（服务端生成 id 与时间戳）。 */
export type EntryInput = Omit<VaultEntry, 'id' | 'createdAt' | 'updatedAt'>;

/** 编辑条目时允许修改的字段。 */
export type EntryPatch = Partial<EntryInput>;

/** 列表页使用的摘要，绝不包含密码字段。 */
export interface EntrySummary {
  id: string;
  siteName: string;
  domain: string;
  username: string;
  updatedAt: string;
}

/** 内存中解密后的整个保险箱数据。 */
export interface VaultData {
  schemaVersion: number;
  entries: VaultEntry[];
}

/** 主密码派生参数。 */
export interface KdfParams {
  alg: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  keyLength: number;
}

/** AES-256-GCM 密文载荷；base64 字段均为标准带 padding 编码。 */
export interface EncryptedPayload {
  v: number;
  alg: 'AES-256-GCM';
  iv: string;
  authTag: string;
  ct: string;
}

/** 持久化元数据（盐可明文保存）。 */
export interface VaultMeta {
  schemaVersion: number;
  kdf: KdfParams;
  createdAt: string;
  updatedAt: string;
}

/** 用户可配置项。 */
export interface Settings {
  autoLockMinutes: 1 | 5 | 15 | 30;
  domainMatch: 'exact' | 'subdomain';
  autoFillEnabled: boolean;
  clipboardClearSeconds: number;
  theme: 'system' | 'light' | 'dark';
}

/** 加密备份文件格式。 */
export interface BackupFile {
  format: 'pv-backup';
  version: number;
  kdf: KdfParams;
  payload: EncryptedPayload;
  exportedAt: string;
}

/** 密码生成器选项。 */
export interface GeneratorOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  digits: boolean;
  symbols: boolean;
}

/** 保险箱状态。 */
export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
}

/** 待保存项的模式：新增或更新既有条目。 */
export type PendingMode = 'create' | 'update';

/** 待保存项状态机；仅 pending 可被查询与消费。 */
export type PendingStatus = 'pending' | 'confirmed' | 'ignored';

/** 用户决策；save/update 仅为语义提示，实际写入模式以 pending.mode 为准。 */
export type PendingDecision = 'save' | 'update' | 'ignore';

/**
 * background 内存中的待保存项。
 * sealedPassword 为 AES-GCM 密文，本结构绝不持有明文密码。
 */
export interface PendingSave {
  pendingId: string;
  tabId: number;
  domain: string;
  registrable: string;
  siteName: string;
  username: string;
  sealedPassword: EncryptedPayload;
  maskedLength: number;
  mode: PendingMode;
  updateTargetId?: string;
  existingSiteName?: string;
  createdAt: number;
  status: PendingStatus;
}

/** 待保存项的脱敏视图；可安全跨 IPC 传入页面，绝不含密码或密文。 */
export interface PendingSaveView {
  pendingId: string;
  mode: PendingMode;
  site: string;
  username: string;
  maskedLength: number;
  existingSiteName?: string;
}

/** 暂存结果：成功仅返回句柄与脱敏视图；跳过不携带任何凭据信息。 */
export type StageResult =
  | { status: 'staged'; pendingId: string; view: PendingSaveView }
  | { status: 'skipped'; reason: 'locked' | 'invalid' };
