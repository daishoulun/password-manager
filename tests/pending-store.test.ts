import { beforeEach, describe, expect, it } from 'vitest';
import { PENDING_TTL_MS } from '@/core/constants';
import type { EncryptedPayload, PendingSave, PendingSaveView } from '@/core/types';
import { buildPendingView, PendingStore } from '@/background/pending-store';

const NOW = 1_800_000_000_000;
const PLACEHOLDER_SEALED_CT = 'TEST_PLACEHOLDER_CIPHERTEXT_ONLY';

function sealed(): EncryptedPayload {
  return {
    v: 1,
    alg: 'AES-256-GCM',
    iv: 'AAAAAAAAAAAAAAAAAAAAAA==',
    authTag: 'AAAAAAAAAAAAAAAAAAAAAA==',
    ct: PLACEHOLDER_SEALED_CT,
  };
}

function makePending(overrides: Partial<PendingSave> = {}): PendingSave {
  return {
    pendingId: 'pending-1',
    tabId: 7,
    domain: 'www.example.com',
    registrable: 'example.com',
    siteName: 'Example Login',
    username: 'alice',
    sealedPassword: sealed(),
    maskedLength: 12,
    mode: 'create',
    createdAt: NOW,
    status: 'pending',
    ...overrides,
  };
}

describe('PendingStore：内存密文仓库', () => {
  let store: PendingStore;

  beforeEach(() => {
    store = new PendingStore();
  });

  it('只持有密文结构，脱敏视图不含密文或明文密码字段', () => {
    store.set(makePending());
    const pending = store.get('pending-1') as PendingSave;
    expect(pending.sealedPassword.ct).toBe(PLACEHOLDER_SEALED_CT);
    const view = buildPendingView(pending);
    expect(view).toEqual({
      pendingId: 'pending-1',
      mode: 'create',
      site: 'example.com',
      username: 'alice',
      maskedLength: 12,
    });
    expect(JSON.stringify(view)).not.toContain(PLACEHOLDER_SEALED_CT);
    expect(Object.keys(view)).not.toContain('password');
    expect(Object.keys(view)).not.toContain('sealedPassword');
  });

  it('TTL 过期项在任意入口被 sweepExpired 清除', () => {
    store.set(makePending({ createdAt: NOW - PENDING_TTL_MS - 1 }));
    expect(store.query(7, 'https://www.example.com/home', NOW)).toBeNull();
    expect(store.size).toBe(0);
  });

  it('TTL 边界内仍可消费', () => {
    store.set(makePending({ createdAt: NOW - PENDING_TTL_MS }));
    expect(store.query(7, 'https://example.com', NOW)?.pendingId).toBe('pending-1');
  });

  it('tabId 隔离：其它 tab 不能 query 也不能 consume', () => {
    store.set(makePending());
    expect(store.query(8, 'https://example.com', NOW)).toBeNull();
    expect(store.consume('pending-1', 8, NOW)).toBeNull();
    expect((store.get('pending-1') as PendingSave).status).toBe('pending');
    expect(store.consume('pending-1', 7, NOW)?.pendingId).toBe('pending-1');
  });

  it('防钓鱼：evil-example.com 不消费 example.com，www/app 子域正常消费', () => {
    store.set(makePending());
    expect(store.query(7, 'https://evil-example.com/login', NOW)).toBeNull();
    expect(store.query(7, 'https://example.com/home', NOW)?.pendingId).toBe('pending-1');
    expect(store.query(7, 'https://app.example.com/home', NOW)?.pendingId).toBe('pending-1');
    expect(store.query(7, 'not a url', NOW)).toBeNull();
  });

  it('状态机：consume 原子置 confirmed，二次 consume 返回 null（只保存一次）', () => {
    store.set(makePending());
    const taken = store.consume('pending-1', 7, NOW);
    expect(taken?.status).toBe('confirmed');
    expect(store.consume('pending-1', 7, NOW)).toBeNull();
    expect(store.query(7, 'https://example.com', NOW)).toBeNull();
  });

  it('ignore 终态后同一 pending 不再提示', () => {
    store.set(makePending());
    expect(store.consume('pending-1', 7, NOW)).not.toBeNull();
    store.setStatus('pending-1', 'ignored');
    expect((store.get('pending-1') as PendingSave).status).toBe('ignored');
    expect(store.query(7, 'https://example.com', NOW)).toBeNull();
  });

  it('写入失败回落 pending 可解锁后重试', () => {
    store.set(makePending());
    store.consume('pending-1', 7, NOW);
    store.setStatus('pending-1', 'pending');
    expect(store.query(7, 'https://example.com', NOW)?.pendingId).toBe('pending-1');
  });

  it('重复 STAGE 复用同 tab + 域 + 用户名（忽略大小写）的活跃项', () => {
    store.set(makePending());
    expect(store.findReusable(7, 'example.com', ' ALICE ', NOW)?.pendingId).toBe('pending-1');
    expect(store.findReusable(7, 'example.com', 'bob', NOW)).toBeNull();
    expect(store.findReusable(8, 'example.com', 'alice', NOW)).toBeNull();
    expect(store.findReusable(7, 'evil-example.com', 'alice', NOW)).toBeNull();
  });

  it('query 取同域最新的活跃项', () => {
    store.set(makePending({ pendingId: 'older', createdAt: NOW - 1000 }));
    store.set(makePending({ pendingId: 'newer', createdAt: NOW }));
    const view: PendingSaveView | null = store.query(7, 'https://example.com', NOW);
    expect(view?.pendingId).toBe('newer');
  });

  it('removeByTab 只清理指定标签页；clearAll 清理全部', () => {
    store.set(makePending({ pendingId: 'p7', tabId: 7 }));
    store.set(makePending({ pendingId: 'p8', tabId: 8 }));
    store.removeByTab(7);
    expect(store.get('p7')).toBeUndefined();
    expect(store.get('p8')).toBeDefined();
    store.clearAll();
    expect(store.size).toBe(0);
  });

  it('终态项同样按 createdAt 过期移除，避免内存长期驻留', () => {
    store.set(makePending({ status: 'confirmed', createdAt: NOW - PENDING_TTL_MS - 1 }));
    store.sweepExpired(NOW);
    expect(store.size).toBe(0);
  });
});
