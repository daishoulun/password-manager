import { BrowserAPI } from './browser';
import { MESSAGE_TYPES, type ErrorCode, type MessageType } from './constants';
import type {
  BackupFile,
  EntryInput,
  EntryPatch,
  Settings,
  VaultEntry,
  VaultStatus,
} from './types';
import type {
  EntrySummary,
  PendingDecision,
  PendingSaveView,
  PendingMode,
  StageResult,
} from './types';

/** 统一请求信封。 */
export interface VaultMessage {
  type: MessageType;
  payload?: unknown;
  requestId: string;
}

/** 统一响应信封。 */
export interface MessageResponse<T = unknown> {
  ok: boolean;
  data?: T;
  errorCode?: ErrorCode;
}

export interface MessagePayloadMap {
  [MESSAGE_TYPES.VAULT_STATUS]: undefined;
  [MESSAGE_TYPES.SETUP_MASTER_PASSWORD]: { password: string };
  [MESSAGE_TYPES.UNLOCK]: { password: string };
  [MESSAGE_TYPES.LOCK]: undefined;
  [MESSAGE_TYPES.LIST_ENTRIES]: undefined;
  [MESSAGE_TYPES.GET_ENTRY]: { id: string };
  [MESSAGE_TYPES.CREATE_ENTRY]: { entry: EntryInput };
  [MESSAGE_TYPES.UPDATE_ENTRY]: { id: string; patch: EntryPatch };
  [MESSAGE_TYPES.DELETE_ENTRY]: { id: string };
  [MESSAGE_TYPES.MATCH_ENTRIES]: { url: string };
  [MESSAGE_TYPES.GET_SETTINGS]: undefined;
  [MESSAGE_TYPES.UPDATE_SETTINGS]: { patch: Partial<Settings> };
  [MESSAGE_TYPES.CHANGE_MASTER_PASSWORD]: { oldPassword: string; newPassword: string };
  [MESSAGE_TYPES.EXPORT_BACKUP]: undefined;
  [MESSAGE_TYPES.IMPORT_BACKUP]: { backup: BackupFile; password: string };
  [MESSAGE_TYPES.STAGE_PENDING]: {
    url: string;
    domain: string;
    registrable: string;
    siteName: string;
    username: string;
    /** 全项目唯一一次含明文密码的扩展内 IPC；background 收到后立即加密。 */
    password: string;
    maskedLength: number;
    mode: PendingMode;
    updateTargetId?: string;
    existingSiteName?: string;
  };
  [MESSAGE_TYPES.QUERY_PENDING]: { url: string };
  [MESSAGE_TYPES.DECIDE_PENDING]: { pendingId: string; decision: PendingDecision };
}

export interface MessageDataMap {
  [MESSAGE_TYPES.VAULT_STATUS]: VaultStatus;
  [MESSAGE_TYPES.SETUP_MASTER_PASSWORD]: { ok: true };
  [MESSAGE_TYPES.UNLOCK]: { ok: true };
  [MESSAGE_TYPES.LOCK]: { ok: true };
  [MESSAGE_TYPES.LIST_ENTRIES]: { entries: EntrySummary[] };
  [MESSAGE_TYPES.GET_ENTRY]: { entry: VaultEntry };
  [MESSAGE_TYPES.CREATE_ENTRY]: { entry: VaultEntry };
  [MESSAGE_TYPES.UPDATE_ENTRY]: { entry: VaultEntry };
  [MESSAGE_TYPES.DELETE_ENTRY]: { ok: true };
  [MESSAGE_TYPES.MATCH_ENTRIES]: { entries: EntrySummary[] };
  [MESSAGE_TYPES.GET_SETTINGS]: { settings: Settings };
  [MESSAGE_TYPES.UPDATE_SETTINGS]: { settings: Settings };
  [MESSAGE_TYPES.CHANGE_MASTER_PASSWORD]: { ok: true };
  [MESSAGE_TYPES.EXPORT_BACKUP]: { backup: BackupFile };
  [MESSAGE_TYPES.IMPORT_BACKUP]: { imported: number };
  [MESSAGE_TYPES.STAGE_PENDING]: StageResult;
  [MESSAGE_TYPES.QUERY_PENDING]: { pending: PendingSaveView | null };
  [MESSAGE_TYPES.DECIDE_PENDING]: { ok: true };
}

const VALID_TYPES = new Set<string>(Object.values(MESSAGE_TYPES));

function createRequestId(): string {
  const candidate = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (candidate && typeof candidate.randomUUID === 'function') {
    return candidate.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 构造合法请求信封。 */
export function createVaultMessage<T extends MessageType>(
  type: T,
  payload?: MessagePayloadMap[T],
  requestId: string = createRequestId(),
): VaultMessage {
  return { type, payload, requestId };
}

/** 运行时消息校验：拒绝未知 type 或非对象消息。 */
export function isVaultMessage(value: unknown): value is VaultMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<VaultMessage>;
  return (
    typeof candidate.type === 'string' &&
    VALID_TYPES.has(candidate.type) &&
    typeof candidate.requestId === 'string'
  );
}

/** 类型化消息发送工具。 */
export function sendVaultMessage<T extends MessageType>(
  type: T,
  payload?: MessagePayloadMap[T],
): Promise<MessageResponse<MessageDataMap[T]>> {
  return BrowserAPI.sendMessage<MessageResponse<MessageDataMap[T]>>(createVaultMessage(type, payload));
}

/** 请求失败时抛出的异常，携带协议错误码。 */
export class MessageError extends Error {
  readonly errorCode: ErrorCode;

  constructor(errorCode: ErrorCode, message: string) {
    super(message);
    this.name = 'MessageError';
    this.errorCode = errorCode;
  }
}

/** 发送并解包成功响应，失败时抛出 MessageError。 */
export async function requestVault<T extends MessageType>(
  type: T,
  payload?: MessagePayloadMap[T],
): Promise<MessageDataMap[T]> {
  const response = await sendVaultMessage(type, payload);
  if (!response || !response.ok) {
    const code = response?.errorCode ?? 'UNKNOWN_ERROR';
    throw new MessageError(code, code);
  }
  return response.data as MessageDataMap[T];
}
