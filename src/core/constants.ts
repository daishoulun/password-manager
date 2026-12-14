import type { GeneratorOptions, Settings } from './types';

/** 存储键：全项目只允许这三个键。 */
export const STORAGE_KEYS = {
  META: 'pv.meta',
  DATA: 'pv.data',
  SETTINGS: 'pv.settings',
} as const;

/**
 * 暂存保存流程专用消息类型分组。
 * 同时并入 MESSAGE_TYPES，使 isVaultMessage 的 VALID_TYPES 自动覆盖。
 */
export const PENDING_MESSAGE_TYPES = {
  STAGE: 'STAGE_PENDING',
  QUERY: 'QUERY_PENDING',
  DECIDE: 'DECIDE_PENDING',
} as const;

/** 消息类型枚举（UPPER_SNAKE_CASE）。 */
export const MESSAGE_TYPES = {
  VAULT_STATUS: 'VAULT_STATUS',
  SETUP_MASTER_PASSWORD: 'SETUP_MASTER_PASSWORD',
  UNLOCK: 'UNLOCK',
  LOCK: 'LOCK',
  LIST_ENTRIES: 'LIST_ENTRIES',
  GET_ENTRY: 'GET_ENTRY',
  CREATE_ENTRY: 'CREATE_ENTRY',
  UPDATE_ENTRY: 'UPDATE_ENTRY',
  DELETE_ENTRY: 'DELETE_ENTRY',
  MATCH_ENTRIES: 'MATCH_ENTRIES',
  GET_SETTINGS: 'GET_SETTINGS',
  UPDATE_SETTINGS: 'UPDATE_SETTINGS',
  CHANGE_MASTER_PASSWORD: 'CHANGE_MASTER_PASSWORD',
  EXPORT_BACKUP: 'EXPORT_BACKUP',
  IMPORT_BACKUP: 'IMPORT_BACKUP',
  STAGE_PENDING: PENDING_MESSAGE_TYPES.STAGE,
  QUERY_PENDING: PENDING_MESSAGE_TYPES.QUERY,
  DECIDE_PENDING: PENDING_MESSAGE_TYPES.DECIDE,
} as const;

export type MessageType = (typeof MESSAGE_TYPES)[keyof typeof MESSAGE_TYPES];

/** 错误码枚举。 */
export const ERROR_CODES = {
  ALREADY_INITIALIZED: 'ALREADY_INITIALIZED',
  WEAK_PASSWORD: 'WEAK_PASSWORD',
  STORAGE_ERROR: 'STORAGE_ERROR',
  NOT_INITIALIZED: 'NOT_INITIALIZED',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
  LOCKED: 'LOCKED',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_BACKUP: 'INVALID_BACKUP',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** 面向用户的中文错误提示。 */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  ALREADY_INITIALIZED: '保险箱已初始化，不能重复设置主密码。',
  WEAK_PASSWORD: '主密码强度不足，请至少输入 8 个字符。',
  STORAGE_ERROR: '本地存储写入失败，请检查浏览器存储权限。',
  NOT_INITIALIZED: '保险箱尚未初始化，请先设置主密码。',
  INVALID_PASSWORD: '主密码错误，请重试。',
  LOCKED: '保险箱已锁定，请先解锁。',
  NOT_FOUND: '未找到对应的凭据条目。',
  VALIDATION_ERROR: '输入内容不合法，请检查后重试。',
  INVALID_BACKUP: '备份文件格式无效或已损坏。',
  UNKNOWN_ERROR: '操作失败，请稍后重试。',
};

/** KDF 固定参数。 */
export const KDF = {
  ALG: 'PBKDF2-SHA256',
  ITERATIONS: 600000,
  KEY_LENGTH: 256,
  SALT_BYTES: 16,
} as const;

/** AES-GCM 载荷固定参数。 */
export const CIPHER = {
  VERSION: 1,
  ALG: 'AES-256-GCM',
  IV_BYTES: 12,
  TAG_BYTES: 16,
  TAG_LENGTH_BITS: 128,
} as const;

export const SCHEMA_VERSION = 1;
export const BACKUP_FORMAT = 'pv-backup';
export const BACKUP_VERSION = 1;
export const MIN_MASTER_PASSWORD_LENGTH = 8;
export const AUTO_LOCK_ALARM = 'pv-auto-lock';
export const KEEP_ALIVE_PORT = 'pv-keep-alive';
/** 暂存待保存项的存活时长（5 分钟）；超时即惰性清理，fail-safe。 */
export const PENDING_TTL_MS = 300_000;

export const DEFAULT_SETTINGS: Settings = {
  autoLockMinutes: 5,
  domainMatch: 'exact',
  autoFillEnabled: false,
  clipboardClearSeconds: 30,
  theme: 'system',
};

export const DEFAULT_GENERATOR_OPTIONS: GeneratorOptions = {
  length: 16,
  uppercase: true,
  lowercase: true,
  digits: true,
  symbols: true,
};

export const ALLOWED_AUTO_LOCK_MINUTES: readonly number[] = [1, 5, 15, 30];
