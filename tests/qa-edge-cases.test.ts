/**
 * QA 独立验证用例（fresh eyes）。
 * 全部口令使用明显占位串，避免复述任何真实凭据。
 * 断言以 ARCHITECTURE.md 3.5 节加密格式、第 8 节安全红线与 PRD P0 为准。
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { BackgroundController } from '@/background/index';
import { ERROR_CODES, KDF, MESSAGE_TYPES } from '@/core/constants';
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
import { matches, normalizeHost, registrableDomain } from '@/core/domain';
import { isVaultMessage } from '@/core/messages';
import { entropyBits, generate, strength } from '@/core/passwordGenerator';
import type { KdfParams } from '@/core/types';
import { toErrorCode, VaultError, VaultManager } from '@/core/vault';
import { installBrowserMock, type MockBrowserEnvironment } from './__mocks__/browser';

const PWD_A = 'TEST_PLACEHOLDER_PWD_001';
const PWD_B = 'TEST_PLACEHOLDER_PWD_002';
const ENTRY_PWD = 'TEST_PLACEHOLDER_ENTRY_PWD_003';

function makeKdf(salt: string = generateSalt()): KdfParams {
  return { alg: 'PBKDF2-SHA256', iterations: KDF.ITERATIONS, salt, keyLength: 256 };
}

async function freshVault(password: string = PWD_A): Promise<{ vault: VaultManager; env: MockBrowserEnvironment }> {
  const env = installBrowserMock();
  const vault = new VaultManager();
  await vault.setupMasterPassword(password);
  return { vault, env };
}

// ---------------------------------------------------------------------------
// 1. 加密边界
// ---------------------------------------------------------------------------
describe('QA · 加密格式与边界', () => {
  let key: CryptoKey;
  let otherKey: CryptoKey;

  beforeAll(async () => {
    key = await deriveKey(PWD_A, makeKdf());
    otherKey = await deriveKey(PWD_B, makeKdf());
  });

  it('空字符串明文加密后应能无损往返', async () => {
    const payload = await encrypt('', key);
    // 格式字段仍必须合法
    expect(payload.v).toBe(1);
    expect(payload.alg).toBe('AES-256-GCM');
    await expect(decrypt(payload, key)).resolves.toBe('');
  });

  it('超长字符串（100KB）与特殊 Unicode 明文可无损往返', async () => {
    const longText = 'A'.repeat(100_000);
    const unicodeText = '密码🔐Pässwörd🙂漢字' + '\u0000\u0001\n\t';
    await expect(decrypt(await encrypt(longText, key), key)).resolves.toBe(longText);
    await expect(decrypt(await encrypt(unicodeText, key), key)).resolves.toBe(unicodeText);
  });

  it('含特殊 Unicode 的主密码可派生并解密，错误密码必失败', async () => {
    const unicodePwd = '主密码🔐Pässwörd09';
    const unicodeKey = await deriveKey(unicodePwd, makeKdf());
    const payload = await encrypt('qa-unicode-secret', unicodeKey);
    await expect(decrypt(payload, unicodeKey)).resolves.toBe('qa-unicode-secret');
    await expect(decrypt(payload, key)).rejects.toThrow();
    await expect(decrypt(payload, otherKey)).rejects.toThrow();
  });

  it('重复加密同一明文使用不同 IV，但均可正确解密', async () => {
    const first = await encrypt('same-plaintext', key);
    const second = await encrypt('same-plaintext', key);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
    await expect(decrypt(first, key)).resolves.toBe('same-plaintext');
    await expect(decrypt(second, key)).resolves.toBe('same-plaintext');
  });

  it('篡改 IV 长度、authTag 长度、ct 编码或载荷字段均被拒绝', async () => {
    const payload = await encrypt('tamper-me', key);
    expect(() => assertPayload({ ...payload, iv: bytesToBase64(randomBytes(13)) })).toThrow();
    expect(() => assertPayload({ ...payload, authTag: bytesToBase64(randomBytes(15)) })).toThrow();
    expect(() => assertPayload({ ...payload, ct: 'not-base64!' })).toThrow();
    expect(() => assertPayload({ ...payload, v: 0 })).toThrow();
    expect(() => assertPayload({ ...payload, alg: 'AES-128-GCM' as never })).toThrow();
    expect(() => assertPayload(null as never)).toThrow();

    // 合法长度但内容错误的 IV / tag 应在解密阶段失败
    await expect(decrypt({ ...payload, iv: bytesToBase64(randomBytes(12)) }, key)).rejects.toThrow();
    await expect(decrypt({ ...payload, authTag: bytesToBase64(randomBytes(16)) }, key)).rejects.toThrow();
  });

  it('KDF 参数异常（空盐/短盐/低迭代/错误算法/空密码）被拒绝', async () => {
    const emptySalt = makeKdf('');
    const shortSalt = makeKdf(bytesToBase64(randomBytes(15)));
    expect(deriveKey(PWD_A, emptySalt as never)).rejects.toThrow();
    expect(deriveKey(PWD_A, shortSalt)).rejects.toThrow();
    expect(deriveKey(PWD_A, { ...makeKdf(), iterations: 1000 })).rejects.toThrow();
    expect(deriveKey(PWD_A, { ...makeKdf(), alg: 'PBKDF2-SHA1' as never })).rejects.toThrow();
    expect(deriveKey('', makeKdf())).rejects.toThrow();
    expect(deriveKey(PWD_A as never, makeKdf())).resolves.toBeDefined();
  });

  it('randomBytes / base64 工具拒绝非法输入', () => {
    expect(() => randomBytes(0)).toThrow();
    expect(() => randomBytes(-1)).toThrow();
    expect(() => randomBytes(1.5)).toThrow();
    expect(() => base64ToBytes('')).toThrow();
    expect(() => base64ToBytes('abc')).toThrow();
    expect(bytesToBase64(base64ToBytes('AAEC'))).toBe('AAEC');
    expect(Array.from(base64ToBytes(bytesToBase64(new Uint8Array([0, 127, 255]))))).toEqual([0, 127, 255]);
  });
});

// ---------------------------------------------------------------------------
// 2. 域名匹配边界
// ---------------------------------------------------------------------------
describe('QA · 域名匹配与防钓鱼边界', () => {
  it('规范化：端口、路径、查询、片段、尾部点、凭据均被剥离且大小写统一', () => {
    expect(normalizeHost('HTTPS://User:Pwd@WWW.Example.COM:8443/a/b?q=1#f')).toBe('www.example.com');
    expect(normalizeHost('example.com.')).toBe('example.com');
    expect('EXAMPLE.com'.toLowerCase()).toBe(normalizeHost('EXAMPLE.com'));
    expect(normalizeHost('http://[::1]:8080/path')).toBe('[::1]');
  });

  it('相似域名与同形字攻击绝不越过 exact / subdomain 模式', () => {
    // 连字符相似域名
    expect(matches('example.com', 'https://evil-example.com/login', 'exact')).toBe(false);
    expect(matches('example.com', 'https://evil-example.com/login', 'subdomain')).toBe(false);
    // 后缀伪装
    expect(matches('example.com', 'https://example.com.attacker.test', 'exact')).toBe(false);
    expect(matches('example.com', 'https://example.com.attacker.test', 'subdomain')).toBe(false);
    // 前缀伪装
    expect(matches('example.com', 'https://example.com@attacker.test', 'subdomain')).toBe(false);
    // 西里尔字母 е 同形字
    expect(matches('example.com', 'https://\u0435xample.com', 'exact')).toBe(false);
    expect(matches('example.com', 'https://\u0435xample.com', 'subdomain')).toBe(false);
    // 子域前缀拼接伪装
    expect(matches('example.com', 'https://notexample.com', 'subdomain')).toBe(false);
  });

  it('多租户公共后缀下不同租户不得互相匹配（共享主机防串号）', () => {
    // GitHub Pages / Netlify 等共享平台，各租户应视为不同站点
    expect(matches('alice.github.io', 'https://attacker.github.io/', 'exact')).toBe(false);
    expect(matches('alice.github.io', 'https://attacker.github.io/', 'subdomain')).toBe(false);
    expect(matches('myapp.netlify.app', 'https://evil.netlify.app/', 'exact')).toBe(false);
  });

  it('国际化域名：Unicode 书写形式与 Punycode 形式应视为同一站点', () => {
    const unicodeHost = '\u4f8b\u5b50.\u4e2d\u56fd'; // 例子.中国
    const punyHost = 'xn--fsqu00a.xn--fiqs8s';
    expect(registrableDomain(unicodeHost)).toBe(unicodeHost);
    expect(matches(punyHost, `https://${unicodeHost}/`, 'exact')).toBe(true);
    expect(matches(unicodeHost, `https://${unicodeHost}/`, 'exact')).toBe(true);
  });

  it('同一可注册域内的父子域按 A5 视为匹配，跨可注册域不因 subdomain 模式放宽', () => {
    expect(matches('example.com', 'https://a.b.example.com', 'subdomain')).toBe(true);
    expect(matches('example.com', 'https://a.b.example.com', 'exact')).toBe(true);
    // A5 明确 eTLD+1 相同即匹配，因此同域父子/兄弟子域在两种模式下均匹配（设计既定）
    expect(matches('a.example.com', 'https://example.com', 'subdomain')).toBe(true);
    expect(matches('a.example.com', 'https://b.example.com', 'subdomain')).toBe(true);
    expect(matches('a.example.com', 'https://a.other.test', 'subdomain')).toBe(false);
  });

  it('精确主机名、本机、IP 与空值边界', () => {
    expect(matches('example.com', 'https://EXAMPLE.com:443/', 'exact')).toBe(true);
    expect(matches('localhost', 'http://localhost:8080', 'exact')).toBe(true);
    expect(matches('127.0.0.1', 'http://127.0.0.1:3000', 'exact')).toBe(true);
    expect(matches('localhost', 'http://127.0.0.1:3000', 'exact')).toBe(false);
    expect(matches('', 'https://example.com', 'subdomain')).toBe(false);
    expect(matches('example.com', '', 'subdomain')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. 密码生成器边界
// ---------------------------------------------------------------------------
describe('QA · 密码生成器边界', () => {
  it('长度边界 8 / 64 均合规，7 / 65 / 非整数被拒绝', () => {
    expect(generate({ length: 8, uppercase: true, lowercase: true, digits: true, symbols: true })).toHaveLength(8);
    expect(generate({ length: 64, uppercase: true, lowercase: true, digits: true, symbols: true })).toHaveLength(64);
    for (const badLength of [7, 65, 0, 16.5, NaN]) {
      expect(() => generate({ length: badLength, uppercase: true, lowercase: true, digits: true, symbols: true })).toThrow();
    }
  });

  it('禁用全部字符类型时安全失败；仅单一字符集时只输出该集合', () => {
    expect(() =>
      generate({ length: 16, uppercase: false, lowercase: false, digits: false, symbols: false }),
    ).toThrow('请至少选择一种字符类型。');
    const onlyLower = { length: 12, uppercase: false, lowercase: true, digits: false, symbols: false };
    const password = generate(onlyLower);
    expect(password).toMatch(/^[a-z]{12}$/);
    // 小写池已剔除易混淆字符 'l'（25 个），熵按实际池大小计算
    expect(entropyBits(password, onlyLower)).toBeCloseTo(12 * Math.log2(25), 6);
  });

  it('熵计算按实际字符池大小精确计算，且分级阈值正确', () => {
    const onlyUpper = { length: 16, uppercase: true, lowercase: false, digits: false, symbols: false };
    expect(entropyBits('ABCDEFGHJKLMNPQR', onlyUpper)).toBeCloseTo(16 * Math.log2(24), 6);
    const fourClass = { length: 16, uppercase: true, lowercase: true, digits: true, symbols: true };
    expect(entropyBits('x'.repeat(16), fourClass)).toBeGreaterThanOrEqual(80);
    expect(strength('x'.repeat(4), onlyUpper)).toBe('weak');
    expect(strength('x'.repeat(16), onlyUpper)).toBe('medium');
    expect(strength('x'.repeat(16), fourClass)).toBe('strong');
    expect(entropyBits('', fourClass)).toBe(0);
    expect(strength('')).toBe('weak');
  });

  it('多次生成同一配置结果不同（随机性）', () => {
    const opts = { length: 32, uppercase: true, lowercase: true, digits: true, symbols: true };
    const samples = Array.from({ length: 8 }, () => generate(opts));
    expect(new Set(samples).size).toBe(samples.length);
  });
});

// ---------------------------------------------------------------------------
// 4. Vault 状态机与错误路径
// ---------------------------------------------------------------------------
describe('QA · Vault 状态机与错误路径', () => {
  it('未初始化即 unlock 返回 NOT_INITIALIZED，重复 setup 返回 ALREADY_INITIALIZED', async () => {
    const env = installBrowserMock();
    const vault = new VaultManager();
    await expect(vault.unlock(PWD_A)).rejects.toMatchObject({ code: ERROR_CODES.NOT_INITIALIZED });
    await vault.setupMasterPassword(PWD_A);
    await expect(vault.setupMasterPassword(PWD_B)).rejects.toMatchObject({ code: ERROR_CODES.ALREADY_INITIALIZED });
    expect(vault.isUnlocked()).toBe(true);
    expect([...env.store.keys()].sort()).toEqual(['pv.data', 'pv.meta', 'pv.settings']);
  });

  it('删除/更新/读取不存在的条目返回 NOT_FOUND，修改不影响已有条目', async () => {
    const { vault } = await freshVault();
    const entry = vault.createEntry({
      siteName: 'QA 站点',
      domain: 'https://example.com/login',
      username: 'qa-user',
      password: ENTRY_PWD,
      notes: '占位备注',
    });
    // CRUD 方法是同步抛错，必须用 toThrow 断言而非 rejects
    expect(() => vault.deleteEntry('QA_NOT_EXIST_ID')).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NOT_FOUND }),
    );
    expect(() => vault.updateEntry('QA_NOT_EXIST_ID', { siteName: '改' })).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NOT_FOUND }),
    );
    expect(() => vault.getEntry('QA_NOT_EXIST_ID')).toThrowError(
      expect.objectContaining({ code: ERROR_CODES.NOT_FOUND }),
    );
    expect(vault.getEntry(entry.id).password).toBe(ENTRY_PWD);
    expect(vault.listSummaries()).toHaveLength(1);
  });

  it('同域名多账号均被保留，且摘要不含密码字段', async () => {
    const { vault } = await freshVault();
    for (const user of ['qa-user-1', 'qa-user-2', 'qa-user-3']) {
      vault.createEntry({
        siteName: 'QA 同域多账号',
        domain: 'example.com',
        username: user,
        password: ENTRY_PWD,
        notes: '',
      });
    }
    const summaries = vault.listSummaries();
    expect(summaries).toHaveLength(3);
    expect(summaries.every((item) => !('password' in item))).toBe(true);
    expect(new Set(summaries.map((item) => item.username))).toEqual(new Set(['qa-user-1', 'qa-user-2', 'qa-user-3']));
  });

  it('lock() 清零 sessionKey 与 cache，锁定后所有读操作返回 LOCKED', async () => {
    const { vault } = await freshVault();
    vault.createEntry({
      siteName: 'QA 锁定测试',
      domain: 'example.com',
      username: 'qa-user',
      password: ENTRY_PWD,
      notes: '',
    });
    const internals = vault as unknown as { sessionKey: CryptoKey | null; cache: unknown };
    expect(internals.sessionKey).not.toBeNull();
    expect(internals.cache).not.toBeNull();
    vault.lock();
    expect(vault.isUnlocked()).toBe(false);
    expect(internals.sessionKey).toBeNull();
    expect(internals.cache).toBeNull();
    expect(() => vault.listSummaries()).toThrow(new VaultError(ERROR_CODES.LOCKED));
    expect(() => vault.getEntry('any')).toThrow(new VaultError(ERROR_CODES.LOCKED));
  });

  it('修改主密码后旧密码失效、新密码可用，且 storage 中无任何明文口令', async () => {
    const { vault, env } = await freshVault(PWD_A);
    vault.createEntry({
      siteName: 'QA 改密测试',
      domain: 'example.com',
      username: 'qa-user',
      password: ENTRY_PWD,
      notes: '',
    });
    await vault.flush();
    await vault.changeMasterPassword(PWD_A, PWD_B);
    vault.lock();
    await expect(vault.unlock(PWD_A)).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PASSWORD });
    await expect(vault.unlock(PWD_B)).resolves.toBeUndefined();
    expect(vault.listSummaries()).toHaveLength(1);

    const storedJson = JSON.stringify([...env.store.entries()]);
    expect(storedJson).not.toContain(PWD_A);
    expect(storedJson).not.toContain(PWD_B);
    expect(storedJson).not.toContain(ENTRY_PWD);
    expect([...env.store.keys()].sort()).toEqual(['pv.data', 'pv.meta', 'pv.settings']);
  });

  it('错误密码统一映射 INVALID_PASSWORD；未知异常映射 UNKNOWN_ERROR', async () => {
    await expect(toErrorCode(new VaultError(ERROR_CODES.INVALID_PASSWORD))).toBe(ERROR_CODES.INVALID_PASSWORD);
    expect(toErrorCode(new Error('some runtime error'))).toBe(ERROR_CODES.UNKNOWN_ERROR);
    const { vault } = await freshVault(PWD_A);
    vault.lock();
    await expect(vault.unlock(PWD_B)).rejects.toMatchObject({ code: ERROR_CODES.INVALID_PASSWORD });
  });
});

// ---------------------------------------------------------------------------
// 5. 消息协议边界
// ---------------------------------------------------------------------------
describe('QA · 消息协议边界', () => {
  it('未知 type / 缺 requestId / 非对象消息均被 isVaultMessage 拒绝', () => {
    expect(isVaultMessage({ type: 'UNKNOWN_TYPE', requestId: 'qa-1' })).toBe(false);
    expect(isVaultMessage({ type: MESSAGE_TYPES.UNLOCK })).toBe(false);
    expect(isVaultMessage(null)).toBe(false);
    expect(isVaultMessage([])).toBe(false);
    expect(isVaultMessage({ type: MESSAGE_TYPES.UNLOCK, requestId: 'qa-1' })).toBe(true);
  });

  it('background 对未知 type 返回 VALIDATION_ERROR，对缺 payload 的写操作返回明确错误码', async () => {
    installBrowserMock();
    const controller = new BackgroundController();
    await controller.bootstrap();

    const unknown = await controller.onMessage({ type: 'UNKNOWN_TYPE', requestId: 'qa-2' });
    expect(unknown).toEqual({ ok: false, errorCode: ERROR_CODES.VALIDATION_ERROR });

    const status = await controller.onMessage({ type: MESSAGE_TYPES.VAULT_STATUS, requestId: 'qa-3' });
    expect(status).toEqual({ ok: true, data: { initialized: false, unlocked: false } });

    // 锁定态下写操作先返回 LOCKED（协议表中 CREATE_ENTRY 明确允许 LOCKED）
    const badCreate = await controller.onMessage({ type: MESSAGE_TYPES.CREATE_ENTRY, requestId: 'qa-4' });
    expect(badCreate).toMatchObject({ ok: false, errorCode: ERROR_CODES.LOCKED });

    const badDelete = await controller.onMessage({ type: MESSAGE_TYPES.DELETE_ENTRY, requestId: 'qa-5' });
    expect(badDelete).toMatchObject({ ok: false, errorCode: ERROR_CODES.LOCKED });
  });

  it('UNLOCK 空密码应返回 INVALID_PASSWORD（与错误密码一致），不得泄漏 UNKNOWN_ERROR', async () => {
    installBrowserMock();
    const controller = new BackgroundController();
    await controller.bootstrap();
    await controller.onMessage({
      type: MESSAGE_TYPES.SETUP_MASTER_PASSWORD,
      payload: { password: PWD_A },
      requestId: 'qa-6',
    });
    const emptyUnlock = await controller.onMessage({
      type: MESSAGE_TYPES.UNLOCK,
      payload: { password: '' },
      requestId: 'qa-7',
    });
    expect(emptyUnlock).toMatchObject({ ok: false, errorCode: ERROR_CODES.INVALID_PASSWORD });
  });

  it('MATCH_ENTRIES 使用配置的匹配模式，锁定后返回空列表', async () => {
    installBrowserMock();
    const controller = new BackgroundController();
    await controller.bootstrap();
    await controller.onMessage({
      type: MESSAGE_TYPES.SETUP_MASTER_PASSWORD,
      payload: { password: PWD_A },
      requestId: 'qa-8',
    });
    await controller.onMessage({
      type: MESSAGE_TYPES.CREATE_ENTRY,
      payload: {
        entry: {
          siteName: 'QA 匹配测试',
          domain: 'example.com',
          username: 'qa-user',
          password: ENTRY_PWD,
          notes: '',
        },
      },
      requestId: 'qa-9',
    });

    const exactHit = (await controller.onMessage({
      type: MESSAGE_TYPES.MATCH_ENTRIES,
      payload: { url: 'https://www.example.com/login' },
      requestId: 'qa-10',
    })) as { data: { entries: unknown[] } };
    expect(exactHit.data.entries).toHaveLength(1);

    const phishingMiss = (await controller.onMessage({
      type: MESSAGE_TYPES.MATCH_ENTRIES,
      payload: { url: 'https://evil-example.com/login' },
      requestId: 'qa-11',
    })) as { data: { entries: unknown[] } };
    expect(phishingMiss.data.entries).toHaveLength(0);

    await controller.onMessage({ type: MESSAGE_TYPES.LOCK, requestId: 'qa-12' });
    const lockedMiss = (await controller.onMessage({
      type: MESSAGE_TYPES.MATCH_ENTRIES,
      payload: { url: 'https://www.example.com/login' },
      requestId: 'qa-13',
    })) as { data: { entries: unknown[] } };
    expect(lockedMiss.data.entries).toHaveLength(0);
  });
});
