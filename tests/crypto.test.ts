import { describe, expect, it } from 'vitest';
import {
  assertPayload,
  base64ToBytes,
  bytesToBase64,
  decrypt,
  deriveKey,
  encrypt,
  generateSalt,
  randomBytes,
} from '@/core/crypto';
import { KDF } from '@/core/constants';
import type { KdfParams } from '@/core/types';

function makeKdf(salt: string = generateSalt()): KdfParams {
  return {
    alg: 'PBKDF2-SHA256',
    iterations: KDF.ITERATIONS,
    salt,
    keyLength: 256,
  };
}

describe('CryptoService', () => {
  it('相同密码与盐派生出等价密钥（确定性）', async () => {
    const params = makeKdf();
    const keyA = await deriveKey('correct horse battery staple', params);
    const keyB = await deriveKey('correct horse battery staple', params);
    const payload = await encrypt('{"secret":"value"}', keyA);
    await expect(decrypt(payload, keyB)).resolves.toBe('{"secret":"value"}');
  });

  it('不同盐派生密钥无法解密', async () => {
    const keyA = await deriveKey('same-password', makeKdf(generateSalt()));
    const keyB = await deriveKey('same-password', makeKdf(generateSalt()));
    const payload = await encrypt('data', keyA);
    await expect(decrypt(payload, keyB)).rejects.toThrow();
  });

  it('加解密往返与载荷格式符合约定', async () => {
    const key = await deriveKey('master-password', makeKdf());
    const plaintext = JSON.stringify({ entries: [{ password: 'a-b-c' }] });
    const payload = await encrypt(plaintext, key);
    expect(payload.v).toBe(1);
    expect(payload.alg).toBe('AES-256-GCM');
    expect(base64ToBytes(payload.iv)).toHaveLength(12);
    expect(base64ToBytes(payload.authTag)).toHaveLength(16);
    expect(payload.ct).not.toContain('a-b-c');
    await expect(decrypt(payload, key)).resolves.toBe(plaintext);
  });

  it('篡改密文或认证标签必定失败', async () => {
    const key = await deriveKey('master-password', makeKdf());
    const payload = await encrypt('important plaintext', key);
    const raw = base64ToBytes(payload.ct);
    raw[0] = (raw[0] ?? 0) ^ 0xff;
    await expect(decrypt({ ...payload, ct: bytesToBase64(raw) }, key)).rejects.toThrow();
    await expect(decrypt({ ...payload, authTag: bytesToBase64(randomBytes(16)) }, key)).rejects.toThrow();
  });

  it('拒绝非 v1 或非 AES-256-GCM 载荷', async () => {
    const key = await deriveKey('master-password', makeKdf());
    const payload = await encrypt('text', key);
    expect(() => assertPayload({ ...payload, v: 2 })).toThrow();
    expect(() => assertPayload({ ...payload, alg: 'AES-128-CBC' as never })).toThrow();
    expect(() => assertPayload({ ...payload, iv: 'not-base64!' })).toThrow();
  });

  it('随机字节每次不同且长度正确', () => {
    const first = randomBytes(16);
    const second = randomBytes(16);
    expect(first).toHaveLength(16);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
    expect(bytesToBase64(new Uint8Array([0, 1, 2]))).toBe('AAEC');
  });
});
