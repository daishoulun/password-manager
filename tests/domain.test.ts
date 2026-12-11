import { describe, expect, it } from 'vitest';
import { matches, normalizeHost, registrableDomain } from '@/core/domain';

describe('DomainMatcher', () => {
  it('规范化主机：去协议、端口、路径、大小写', () => {
    expect(normalizeHost('https://WWW.Example.COM:8443/login?next=/a')).toBe('www.example.com');
    expect(normalizeHost('user:pass@Sub.Example.com/path')).toBe('sub.example.com');
    expect(normalizeHost('example.com.')).toBe('example.com');
    expect(normalizeHost('')).toBe('');
  });

  it('计算 eTLD+1', () => {
    expect(registrableDomain('www.example.com')).toBe('example.com');
    expect(registrableDomain('shop.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('localhost')).toBe('localhost');
  });

  it('精确模式比较可注册域', () => {
    expect(matches('example.com', 'https://www.example.com/login', 'exact')).toBe(true);
    expect(matches('https://Example.com:443/path', 'http://sub.example.com', 'exact')).toBe(true);
  });

  it('防钓鱼：evil-example.com 不匹配 example.com', () => {
    expect(matches('example.com', 'https://evil-example.com/login', 'exact')).toBe(false);
    expect(matches('example.com', 'https://evil-example.com/login', 'subdomain')).toBe(false);
    expect(matches('example.com', 'https://example.com.evil.test', 'exact')).toBe(false);
  });

  it('子域模式允许当前主机为所存域的子域', () => {
    expect(matches('example.com', 'https://deep.sub.example.com', 'subdomain')).toBe(true);
    expect(matches('mail.example.com', 'https://mail.example.com', 'exact')).toBe(true);
  });

  it('本机与 IP 地址按规范化主机精确判定', () => {
    expect(matches('localhost', 'http://localhost:8080/login', 'exact')).toBe(true);
    expect(matches('127.0.0.1', 'http://127.0.0.1:3000', 'exact')).toBe(true);
    expect(matches('localhost', 'http://127.0.0.1:3000', 'exact')).toBe(false);
  });

  it('空输入一律不匹配', () => {
    expect(matches('', 'https://example.com', 'exact')).toBe(false);
    expect(matches('example.com', '', 'exact')).toBe(false);
  });
});
