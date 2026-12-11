import { DEFAULT_GENERATOR_OPTIONS } from './constants';
import { randomBytes } from './crypto';
import type { GeneratorOptions } from './types';

const CHARSETS = {
  uppercase: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  lowercase: 'abcdefghijkmnopqrstuvwxyz',
  digits: '23456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/',
} as const;

export type PasswordStrength = 'weak' | 'medium' | 'strong';

function selectedCharsets(options: GeneratorOptions): string[] {
  return [
    options.uppercase ? CHARSETS.uppercase : '',
    options.lowercase ? CHARSETS.lowercase : '',
    options.digits ? CHARSETS.digits : '',
    options.symbols ? CHARSETS.symbols : '',
  ].filter((charset) => charset.length > 0);
}

function assertOptions(options: GeneratorOptions): string[] {
  if (!options || !Number.isInteger(options.length) || options.length < 8 || options.length > 64) {
    throw new Error('密码长度必须是 8 到 64 之间的整数。');
  }
  const charsets = selectedCharsets(options);
  if (charsets.length === 0) {
    throw new Error('请至少选择一种字符类型。');
  }
  return charsets;
}

/** 无偏随机整数：[0, max)，使用拒绝采样避免取模偏差。 */
function randomIndex(max: number): number {
  if (max <= 0) {
    return 0;
  }
  const limit = 256 - (256 % max);
  const bytes = randomBytes(16);
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index] ?? 0;
    if (value < limit) {
      return value % max;
    }
  }
  return randomIndex(max);
}

function pickChar(charset: string): string {
  return charset.charAt(randomIndex(charset.length));
}

/** 生成强随机密码，并保证每个选中的字符类别至少出现一次。 */
export function generate(options: GeneratorOptions = DEFAULT_GENERATOR_OPTIONS): string {
  const charsets = assertOptions(options);
  const characters: string[] = charsets.map((charset) => pickChar(charset));
  const pool = charsets.join('');
  while (characters.length < options.length) {
    characters.push(pickChar(pool));
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1);
    const current = characters[index] ?? '';
    characters[index] = characters[swapIndex] ?? '';
    characters[swapIndex] = current;
  }
  return characters.join('');
}

/** 计算密码空间的理论熵（bit）。 */
export function entropyBits(password: string, options: GeneratorOptions = DEFAULT_GENERATOR_OPTIONS): number {
  if (typeof password !== 'string' || password.length === 0) {
    return 0;
  }
  const poolSize = selectedCharsets(options).join('').length;
  if (poolSize <= 1) {
    return 0;
  }
  return password.length * Math.log2(poolSize);
}

/** 按熵值分级：弱 / 中 / 强。 */
export function strength(password: string, options?: GeneratorOptions): PasswordStrength {
  if (typeof password !== 'string' || password.length === 0) {
    return 'weak';
  }
  const bits = options
    ? entropyBits(password, options)
    : Math.min(entropyBits(password, { ...DEFAULT_GENERATOR_OPTIONS, length: password.length }), 130);
  if (bits < 60) {
    return 'weak';
  }
  if (bits < 90) {
    return 'medium';
  }
  return 'strong';
}
