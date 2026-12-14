import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CIPHER, KDF, MESSAGE_TYPES, STORAGE_KEYS } from '@/core/constants';
import { getManifest } from '@/manifest';

/** Vitest 会把 import.meta.url 改写为非 file scheme，测试进程工作目录即项目根目录。 */
const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(resolve(ROOT, relativePath), 'utf8');
}

const FORBIDDEN_PATTERNS: Array<[string, RegExp]> = [
  ['网络请求（fetch）', /\bfetch\s*\(/],
  ['网络请求（XMLHttpRequest）', /XMLHttpRequest/],
  ['网络请求（sendBeacon）', /sendBeacon/],
  ['网络请求（WebSocket）', /WebSocket/],
  ['日志输出（console）', /\bconsole\s*\./],
  ['日志输出（logger）', /\blogger\s*\(/],
  ['HTML 注入写入（innerHTML 赋值）', /innerHTML\s*=/],
  ['HTML 注入写入（insertAdjacentHTML）', /insertAdjacentHTML\s*\(/],
  ['宿主浏览器私有命名空间（chrome.*）', /\bchrome\s*\./],
  ['宿主浏览器私有命名空间（browser.*）', /\bbrowser\s*\./],
  ['Web Storage（localStorage/sessionStorage）', /\b(?:localStorage|sessionStorage)\b/],
  ['额外存储写入（storageSet/setItem）', /\b(?:storageSet|setItem)\s*\(/],
];

describe('QA 补测：安全红线静态扫描', () => {
  it.each([
    'src/content/save-fields.ts',
    'src/content/save-prompt.ts',
    'src/content/overlay.ts',
    'src/content/styles.ts',
    'src/content/index.ts',
  ])('%s 不含网络/日志/明文 DOM 写入/额外存储写入/私有命名空间', (relativePath) => {
    const source = readSource(relativePath);
    for (const [label, pattern] of FORBIDDEN_PATTERNS) {
      expect(source, `${relativePath} 命中：${label}`).not.toMatch(pattern);
    }
  });

  it('保存编排层只复用既有四条消息类型，不新增协议', () => {
    const source = readSource('src/content/save-prompt.ts');
    const used = [...source.matchAll(/MESSAGE_TYPES\.([A-Z_]+)/g)].map((match) => match[1]);
    expect(new Set(used)).toEqual(new Set([
      'VAULT_STATUS',
      'MATCH_ENTRIES',
      'CREATE_ENTRY',
      'UPDATE_ENTRY',
    ]));
    expect(MESSAGE_TYPES.CREATE_ENTRY).toBe('CREATE_ENTRY');
  });

  it('浮层只按 maskedLength 渲染掩码，不接收 password 字段', () => {
    const overlay = readSource('src/content/overlay.ts');
    expect(overlay).toContain('maskPassword(view.maskedLength)');
    expect(overlay).toContain('textContent');
    expect(overlay).not.toMatch(/view\.password|handlers\.password/);
  });

  it('存储键仍仅 pv.meta / pv.data / pv.settings 三键', () => {
    expect(Object.values(STORAGE_KEYS).sort()).toEqual(
      ['pv.data', 'pv.meta', 'pv.settings'].sort(),
    );
  });

  it('加密参数保持 PBKDF2-SHA256 600k + AES-256-GCM v1', () => {
    expect(KDF.ALG).toBe('PBKDF2-SHA256');
    expect(KDF.ITERATIONS).toBe(600_000);
    expect(KDF.KEY_LENGTH).toBe(256);
    expect(CIPHER.ALG).toBe('AES-256-GCM');
    expect(CIPHER.VERSION).toBe(1);
  });

  it.each(['chrome', 'firefox'] as const)('%s manifest 无 host_permissions、无网络权限、沿用 all_urls 内容脚本', (target) => {
    const manifest = getManifest(target);
    expect(manifest).not.toHaveProperty('host_permissions');
    expect(manifest.permissions).toEqual(['storage', 'alarms', 'activeTab', 'scripting']);
    expect(manifest.content_scripts[0]?.matches).toEqual(['<all_urls>']);
    expect(manifest.manifest_version).toBe(3);
  });

  it.each(['chrome', 'firefox'] as const)('构建产物 dist/%s/manifest.json 无 host_permissions', (target) => {
    const path = resolve(ROOT, 'dist', target, 'manifest.json');
    if (!existsSync(path)) {
      return;
    }
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & {
      permissions: string[];
    };
    expect(manifest).not.toHaveProperty('host_permissions');
    expect(manifest.permissions).toEqual(['storage', 'alarms', 'activeTab', 'scripting']);
  });
});
