import { describe, expect, it } from 'vitest';
import { DEFAULT_GENERATOR_OPTIONS } from '@/core/constants';
import { entropyBits, generate, strength } from '@/core/passwordGenerator';
import type { GeneratorOptions } from '@/core/types';

const ALL_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*()-_=+[]{};:,.?/';
const SYMBOLS = '!@#$%^&*()-_=+[]{};:,.?/';

describe('PasswordGenerator', () => {
  it('默认生成 16 位且覆盖四类字符', () => {
    const password = generate();
    expect(password).toHaveLength(16);
    expect(/[A-Z]/.test(password)).toBe(true);
    expect(/[a-z]/.test(password)).toBe(true);
    expect(/[0-9]/.test(password)).toBe(true);
    expect([...password].some((char) => SYMBOLS.includes(char))).toBe(true);
    expect([...password].every((char) => ALL_CHARS.includes(char))).toBe(true);
  });

  it('默认配置下理论熵 ≥ 80 bit', () => {
    expect(entropyBits('0123456789abcdef', DEFAULT_GENERATOR_OPTIONS)).toBeGreaterThanOrEqual(80);
    expect(strength(generate())).toBe('strong');
  });

  it('支持 8 至 64 位长度边界', () => {
    expect(generate({ ...DEFAULT_GENERATOR_OPTIONS, length: 8 })).toHaveLength(8);
    expect(generate({ ...DEFAULT_GENERATOR_OPTIONS, length: 64 })).toHaveLength(64);
    expect(() => generate({ ...DEFAULT_GENERATOR_OPTIONS, length: 7 })).toThrow();
    expect(() => generate({ ...DEFAULT_GENERATOR_OPTIONS, length: 65 })).toThrow();
  });

  it('只允许选中字符集中的字符', () => {
    const options: GeneratorOptions = {
      length: 24,
      uppercase: false,
      lowercase: false,
      digits: true,
      symbols: false,
    };
    const password = generate(options);
    expect(password).toMatch(/^[2-9]{24}$/);
    expect(entropyBits(password, options)).toBeCloseTo(24 * Math.log2(8), 5);
  });

  it('无可用字符集或空密码时安全失败', () => {
    expect(() =>
      generate({ length: 16, uppercase: false, lowercase: false, digits: false, symbols: false }),
    ).toThrow();
    expect(entropyBits('', DEFAULT_GENERATOR_OPTIONS)).toBe(0);
    expect(strength('')).toBe('weak');
  });
});
