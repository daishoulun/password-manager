import { PENDING_TTL_MS } from '@/core/constants';
import { normalizeHost, registrableDomain } from '@/core/domain';
import type { PendingSave, PendingSaveView, PendingStatus } from '@/core/types';

/** 由待保存项生成脱敏视图；绝不携带 sealedPassword 或任何明文。 */
export function buildPendingView(pending: PendingSave): PendingSaveView {
  return {
    pendingId: pending.pendingId,
    mode: pending.mode,
    site: pending.registrable,
    username: pending.username,
    maskedLength: pending.maskedLength,
    ...(pending.existingSiteName ? { existingSiteName: pending.existingSiteName } : {}),
  };
}

/**
 * 待保存项内存仓库。
 * 仅持有 AES-GCM 密文；不写 storage、不写日志、不做网络请求。
 * 状态机与去重全部集中在此处，background 只负责加解密与既有写入链路。
 */
export class PendingStore {
  private readonly items = new Map<string, PendingSave>();

  /** 写入或覆盖一个待保存项。 */
  set(pending: PendingSave): void {
    this.items.set(pending.pendingId, pending);
  }

  /** 按 pendingId 读取；不存在返回 undefined。 */
  get(pendingId: string): PendingSave | undefined {
    return this.items.get(pendingId);
  }

  /**
   * 查询当前 tab 可消费的最新待保存项，返回脱敏视图。
   * 域匹配统一采用 eTLD+1 相等，防止 evil-example.com 消费 example.com 的凭据。
   */
  query(tabId: number, url: string, now: number = Date.now()): PendingSaveView | null {
    this.sweepExpired(now);
    let latest: PendingSave | null = null;
    for (const pending of this.items.values()) {
      if (pending.tabId !== tabId || pending.status !== 'pending') {
        continue;
      }
      if (!this.canConsume(pending, url)) {
        continue;
      }
      if (!latest || pending.createdAt >= latest.createdAt) {
        latest = pending;
      }
    }
    return latest ? buildPendingView(latest) : null;
  }

  /**
   * 原子消费：校验 tabId、状态与 TTL 后立即置为 confirmed，
   * 保证并发 DECIDE 只有第一次能拿到待保存项（只保存一次）。
   */
  consume(pendingId: string, tabId: number, now: number = Date.now()): PendingSave | null {
    this.sweepExpired(now);
    const pending = this.items.get(pendingId);
    if (!pending) {
      return null;
    }
    if (pending.tabId !== tabId || pending.status !== 'pending') {
      return null;
    }
    if (now - pending.createdAt > PENDING_TTL_MS) {
      return null;
    }
    pending.status = 'confirmed';
    return pending;
  }

  /** DECIDE 分支落定终态：ignore 或写入失败后的 fail-safe。 */
  setStatus(pendingId: string, status: PendingStatus): void {
    const pending = this.items.get(pendingId);
    if (pending) {
      pending.status = status;
    }
  }

  /** 去重：同 tab + 可注册域 + 用户名的活跃项直接复用，避免重复暂存。 */
  findReusable(
    tabId: number,
    registrable: string,
    username: string,
    now: number = Date.now(),
  ): PendingSave | null {
    this.sweepExpired(now);
    const wanted = username.trim().toLowerCase();
    let latest: PendingSave | null = null;
    for (const pending of this.items.values()) {
      if (
        pending.tabId === tabId &&
        pending.status === 'pending' &&
        pending.registrable === registrable &&
        pending.username.trim().toLowerCase() === wanted
      ) {
        if (!latest || pending.createdAt >= latest.createdAt) {
          latest = pending;
        }
      }
    }
    return latest;
  }

  /** 标签页关闭：立即销毁该 tab 的全部暂存密文。 */
  removeByTab(tabId: number): void {
    for (const [id, pending] of [...this.items.entries()]) {
      if (pending.tabId === tabId) {
        this.items.delete(id);
      }
    }
  }

  /** 锁定 / 改密 / 导入备份：密钥不可再用，全部密文立即销毁。 */
  clearAll(): void {
    this.items.clear();
  }

  /** 惰性清理过期项；终态项同样按 createdAt 过期移除。 */
  sweepExpired(now: number = Date.now()): void {
    for (const [id, pending] of [...this.items.entries()]) {
      if (now - pending.createdAt > PENDING_TTL_MS) {
        this.items.delete(id);
      }
    }
  }

  /** 当前活跃项数量，供测试与诊断使用。 */
  get size(): number {
    return this.items.size;
  }

  /** eTLD+1 相等才允许消费；非法 URL 一律拒绝。 */
  private canConsume(pending: PendingSave, url: string): boolean {
    const host = normalizeHost(url, true);
    if (!host) {
      return false;
    }
    return registrableDomain(host) === pending.registrable;
  }
}
