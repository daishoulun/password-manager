import { CIPHER, KDF } from './constants';
import type { EncryptedPayload, KdfParams } from './types';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** 适配不同 TypeScript DOM 库中 Uint8Array 与 BufferSource 的泛型差异。 */
function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource;
}

function getWebCrypto(): Crypto {
  const candidate = (globalThis as unknown as { crypto?: Crypto }).crypto;
  if (!candidate || !candidate.subtle || typeof candidate.getRandomValues !== 'function') {
    throw new Error('当前运行环境不支持 Web Crypto API。');
  }
  return candidate;
}

/** 标准 base64（带 padding）编码。 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] ?? 0);
  }
  return btoa(binary);
}

/** 标准 base64（带 padding）解码，格式错误时抛异常。 */
export function base64ToBytes(value: string): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  ) {
    throw new Error('无效的 base64 编码。');
  }
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * 密文字段解码：AES-GCM 加密空明文时密文为空串（仅保留 16 字节认证标签），
 * 这是合法载荷；base64ToBytes 本身仍拒绝空串，以免盐/IV/tag 等字段被绕过校验。
 */
function decodeCiphertext(value: string): Uint8Array {
  return value === '' ? new Uint8Array(0) : base64ToBytes(value);
}

/** 使用密码学安全随机源生成随机字节。 */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new Error('随机字节长度必须是正整数。');
  }
  const bytes = new Uint8Array(length);
  getWebCrypto().getRandomValues(bytes);
  return bytes;
}

/** 生成 16 字节随机盐（base64）。 */
export function generateSalt(): string {
  return bytesToBase64(randomBytes(KDF.SALT_BYTES));
}

function assertKdfParams(params: KdfParams): void {
  if (!params || params.alg !== KDF.ALG) {
    throw new Error('不支持的 KDF 算法。');
  }
  if (!Number.isInteger(params.iterations) || params.iterations < KDF.ITERATIONS) {
    throw new Error('KDF 迭代次数不符合安全要求。');
  }
  if (!Number.isInteger(params.keyLength) || params.keyLength !== KDF.KEY_LENGTH) {
    throw new Error('KDF 密钥长度不符合要求。');
  }
  if (base64ToBytes(params.salt).length !== KDF.SALT_BYTES) {
    throw new Error('KDF 盐长度不符合要求。');
  }
}

/** 从主密码与 KDF 参数派生 AES-256-GCM 密钥（密钥不可导出，仅存内存）。 */
export async function deriveKey(password: string, params: KdfParams): Promise<CryptoKey> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('主密码不能为空。');
  }
  assertKdfParams(params);
  const webCrypto = getWebCrypto();
  const baseKey = await webCrypto.subtle.importKey(
    'raw',
    textEncoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );
  return webCrypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: asBufferSource(base64ToBytes(params.salt)),
      iterations: params.iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: params.keyLength },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** 校验载荷版本与算法，防止降级攻击。 */
export function assertPayload(payload: EncryptedPayload): void {
  if (!payload || typeof payload !== 'object') {
    throw new Error('加密载荷格式无效。');
  }
  if (payload.v !== CIPHER.VERSION || payload.alg !== CIPHER.ALG) {
    throw new Error('不支持的加密载荷版本或算法。');
  }
  if (
    base64ToBytes(payload.iv).length !== CIPHER.IV_BYTES ||
    base64ToBytes(payload.authTag).length !== CIPHER.TAG_BYTES
  ) {
    throw new Error('加密载荷的 IV 或认证标签长度无效。');
  }
  decodeCiphertext(payload.ct);
}

/** 加密 UTF-8 文本，返回固定格式载荷（tag 从 Web Crypto 输出末尾切分）。 */
export async function encrypt(plainText: string, key: CryptoKey): Promise<EncryptedPayload> {
  if (typeof plainText !== 'string') {
    throw new Error('待加密内容必须是字符串。');
  }
  const iv = randomBytes(CIPHER.IV_BYTES);
  const raw = new Uint8Array(
    await getWebCrypto().subtle.encrypt(
      { name: 'AES-GCM', iv: asBufferSource(iv), tagLength: CIPHER.TAG_LENGTH_BITS },
      key,
      asBufferSource(textEncoder.encode(plainText)),
    ),
  );
  const ciphertext = raw.slice(0, raw.length - CIPHER.TAG_BYTES);
  const authTag = raw.slice(raw.length - CIPHER.TAG_BYTES);
  return {
    v: CIPHER.VERSION,
    alg: CIPHER.ALG,
    iv: bytesToBase64(iv),
    authTag: bytesToBase64(authTag),
    ct: bytesToBase64(ciphertext),
  };
}

/** 解密载荷；密码错误或数据被篡改时 Web Crypto 会抛出 OperationError。 */
export async function decrypt(payload: EncryptedPayload, key: CryptoKey): Promise<string> {
  assertPayload(payload);
  const iv = base64ToBytes(payload.iv);
  const authTag = base64ToBytes(payload.authTag);
  const ciphertext = decodeCiphertext(payload.ct);
  const raw = new Uint8Array(ciphertext.length + authTag.length);
  raw.set(ciphertext, 0);
  raw.set(authTag, ciphertext.length);
  const plain = await getWebCrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: asBufferSource(iv), tagLength: CIPHER.TAG_LENGTH_BITS },
    key,
    asBufferSource(raw),
  );
  return textDecoder.decode(plain);
}
