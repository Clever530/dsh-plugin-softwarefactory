/**
 * sf-quality · 构建后处理：把模板数据 JSON 拷贝到 dist（tsc 不发射非 TS 资产）。
 * 运行：node dist/quality/copy-data.js（npm run build 链尾）。
 */
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcData = path.resolve(here, '../../src/templates/data');
const distData = path.resolve(here, '../templates/data');

if (!existsSync(srcData)) {
  console.error(`[copy-data] source data directory missing: ${srcData}`);
  process.exit(1);
}
mkdirSync(path.dirname(distData), { recursive: true });
cpSync(srcData, distData, { recursive: true });
console.log(`[copy-data] ${srcData} -> ${distData}`);