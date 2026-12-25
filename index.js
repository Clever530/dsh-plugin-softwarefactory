/**
 * Host 入口（bundle 根）：转导出 DSH 适配层的 apply/inject。
 * 构建：npm run build（tsc → dist/）；本文件仅为稳定导出面。
 */
export { apply, inject } from './dist/adapters/dsh/host.js';