/**
 * 受控调试日志：生产构建完全关闭；日志内容经过脱敏，
 * 绝不输出主密码、派生密钥、明文条目或密文。
 */

const DEBUG_ENABLED: boolean = Boolean(
  (globalThis as unknown as { import?: { meta?: { env?: { DEV?: boolean } } } }).import?.meta?.env?.DEV ??
    (typeof import.meta !== 'undefined' && import.meta.env?.DEV),
);

const PREFIX = '[本地密码保险箱]';

const SENSITIVE_KEYS = new Set([
  'password',
  'masterpassword',
  'oldpassword',
  'newpassword',
  'secret',
  'token',
  'key',
  'cryptokey',
  'salt',
  'iv',
  'authtag',
  'ct',
  'ciphertext',
  'plaintext',
  'payload',
]);

function sanitize(value: unknown, depth: number = 0): unknown {
  if (depth > 3) {
    return '[已省略]';
  }
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return value.length > 120 ? `${value.slice(0, 120)}...` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitize(item, depth + 1));
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
      result[name] = SENSITIVE_KEYS.has(name.toLowerCase())
        ? '[已隐藏]'
        : sanitize(item, depth + 1);
    }
    return result;
  }
  return '[不可序列化]';
}

function format(args: unknown[]): unknown[] {
  return [PREFIX, ...args.map((arg) => sanitize(arg))];
}

export const logger = {
  debug(...args: unknown[]): void {
    if (DEBUG_ENABLED) {
      console.debug(...format(args));
    }
  },
  info(...args: unknown[]): void {
    if (DEBUG_ENABLED) {
      console.info(...format(args));
    }
  },
  warn(...args: unknown[]): void {
    if (DEBUG_ENABLED) {
      console.warn(...format(args));
    }
  },
  error(...args: unknown[]): void {
    if (DEBUG_ENABLED) {
      console.error(...format(args));
    }
  },
};
