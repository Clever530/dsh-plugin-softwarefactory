/**
 * vitest 配置（S03 自测运行器）。
 * 源码遵循 NodeNext 约定（相对导入带 .js 扩展名）；vitest 经本插件把 .js 映射回 .ts 源文件。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const tsJsExtension = {
  name: 'sf-ts-js-extension',
  resolveId(source: string, importer: string | undefined) {
    if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return null;
    const importerPath = importer.startsWith('file:') ? fileURLToPath(importer) : importer;
    const candidate = path.resolve(path.dirname(importerPath), `${source.slice(0, -3)}.ts`);
    return existsSync(candidate) ? candidate.split(path.sep).join('/') : null;
  },
};

export default defineConfig({
  plugins: [tsJsExtension],
  // 缓存与临时文件落在工作区内（沙箱仅允许工作区写入；避免系统 Temp 的 EPERM）。
  cacheDir: '.vitest-cache',
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
    tempDirectory: '.vitest-cache/tmp',
  },
});
