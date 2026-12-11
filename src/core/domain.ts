import { getDomain } from 'tldts';

export type DomainMatchMode = 'exact' | 'subdomain';

function isAscii(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    if ((value.charCodeAt(index) ?? 0) > 127) {
      return false;
    }
  }
  return true;
}

/**
 * 把 URL 或主机名规范化为小写主机名（去协议、凭据、端口、路径）。
 * toAscii=true 时额外执行 IDNA 转换，把非 ASCII 主机名转为 punycode，
 * 供域名匹配使用；默认保持原书写形式，避免改变公开工具的返回约定。
 */
export function normalizeHost(input: string, toAscii: boolean = false): string {
  if (typeof input !== 'string') {
    return '';
  }
  let value = input.trim().toLowerCase();
  if (!value) {
    return '';
  }
  if (value.includes('://')) {
    try {
      value = new URL(value).hostname;
    } catch {
      return '';
    }
  }
  const credentialIndex = value.lastIndexOf('@');
  if (credentialIndex >= 0) {
    value = value.slice(credentialIndex + 1);
  }
  const pathIndex = value.search(/[/?#]/);
  if (pathIndex >= 0) {
    value = value.slice(0, pathIndex);
  }
  if (value.startsWith('[')) {
    const closeIndex = value.indexOf(']');
    value = closeIndex >= 0 ? value.slice(0, closeIndex + 1) : '';
  } else {
    const portIndex = value.indexOf(':');
    if (portIndex >= 0) {
      value = value.slice(0, portIndex);
    }
  }
  const canonical = value.replace(/\.+$/, '');
  if (!toAscii || isAscii(canonical)) {
    return canonical;
  }
  // 浏览器地址栏与 URL.hostname 使用 punycode；IDN 必须归一化后才能比较。
  try {
    return new URL(`http://${canonical}`).hostname.replace(/\.+$/, '');
  } catch {
    return canonical;
  }
}

/** 计算 eTLD+1（可注册域）；无法解析时退化为规范化主机名。 */
export function registrableDomain(host: string): string {
  const normalized = normalizeHost(host);
  if (!normalized) {
    return '';
  }
  // 必须计入 PSL 私有后缀：github.io / netlify.app 等共享主机下，
  // 每个租户的子域才是可注册域，否则不同租户会互相匹配造成凭据误填。
  const domain = getDomain(normalized, { allowPrivateDomains: true });
  return (domain ?? normalized).toLowerCase();
}

/**
 * 域名匹配（A5）：
 * - exact：比较 eTLD+1，防止 evil-example.com 匹配 example.com；
 * - subdomain：eTLD+1 相同，或当前主机是所存域名的子域。
 */
export function matches(entryDomain: string, url: string, mode: DomainMatchMode): boolean {
  // 匹配路径统一走 IDNA punycode，确保 Unicode 书写形式与浏览器 URL 同源比较。
  const stored = normalizeHost(entryDomain, true);
  const current = normalizeHost(url, true);
  if (!stored || !current) {
    return false;
  }
  if (stored === current) {
    return true;
  }
  const storedRegistrable = registrableDomain(stored);
  const currentRegistrable = registrableDomain(current);
  if (storedRegistrable && currentRegistrable && storedRegistrable === currentRegistrable) {
    return true;
  }
  if (mode === 'subdomain') {
    return current === stored || current.endsWith(`.${stored}`);
  }
  return false;
}
