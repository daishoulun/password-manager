import { webcrypto } from 'node:crypto';

/** jsdom 的 crypto 可能缺少 subtle，测试环境补齐 Node 原生 Web Crypto。 */
const globalWithCrypto = globalThis as unknown as { crypto?: Crypto };
if (!globalWithCrypto.crypto?.subtle) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: webcrypto,
  });
}
