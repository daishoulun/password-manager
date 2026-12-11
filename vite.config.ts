import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, build as viteBuild, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { getManifest, type TargetBrowser } from './src/manifest';

const rootDir: string = fileURLToPath(new URL('.', import.meta.url));

interface AuxEntry {
  name: 'background' | 'content';
  input: string;
  fileName: string;
}

/**
 * 主构建负责 popup / options 两个 HTML 入口（ES Module）。
 * 随后在两个独立的 Vite 构建中以 IIFE 单文件形式产出 background 与 content，
 * 保证 MV3 Service Worker 与各类浏览器的经典内容脚本均可直接加载。
 */
function auxiliaryBuildPlugin(target: TargetBrowser): Plugin {
  return {
    name: 'pv:auxiliary-iife-build',
    apply: 'build',
    async closeBundle(): Promise<void> {
      const entries: AuxEntry[] = [
        {
          name: 'background',
          input: resolve(rootDir, 'src/background/index.ts'),
          fileName: 'assets/background.js',
        },
        {
          name: 'content',
          input: resolve(rootDir, 'src/content/index.ts'),
          fileName: 'assets/content.js',
        },
      ];

      for (const entry of entries) {
        await viteBuild({
          configFile: false,
          root: rootDir,
          mode: target,
          logLevel: 'warn',
          resolve: {
            alias: { '@': resolve(rootDir, 'src') },
          },
          build: {
            outDir: `dist/${target}`,
            emptyOutDir: false,
            target: 'es2020',
            cssCodeSplit: false,
            lib: {
              entry: entry.input,
              formats: ['iife'],
              name: entry.name === 'background' ? 'PVBackground' : 'PVContent',
              fileName: (): string => entry.fileName,
            },
          },
        });
      }

      const manifestPath = resolve(rootDir, 'dist', target, 'manifest.json');
      writeFileSync(manifestPath, `${JSON.stringify(getManifest(target), null, 2)}\n`, 'utf8');
    },
  };
}

export default defineConfig(({ mode }) => {
  const target: TargetBrowser = mode === 'firefox' ? 'firefox' : 'chrome';

  return {
    // 扩展页面使用相对路径，避免以 "/" 开头的资源 URL 在 chrome-extension /
    // moz-extension 场景下因根路径解析差异导致脚本加载失败。
    base: './',
    plugins: [react(), auxiliaryBuildPlugin(target)],
    resolve: {
      alias: { '@': resolve(rootDir, 'src') },
    },
    build: {
      outDir: `dist/${target}`,
      emptyOutDir: true,
      target: 'es2020',
      // 关闭 modulepreload polyfill：它会注入 fetch()，违反零网络请求的硬约束。
      modulePreload: { polyfill: false },
      rollupOptions: {
        input: {
          popup: resolve(rootDir, 'popup.html'),
          options: resolve(rootDir, 'options.html'),
        },
      },
    },
  };
});
