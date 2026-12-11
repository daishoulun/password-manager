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
