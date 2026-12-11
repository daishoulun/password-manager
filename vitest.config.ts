import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir: string = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: { '@': resolve(rootDir, 'src') },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [resolve(rootDir, 'tests/setup.ts')],
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
