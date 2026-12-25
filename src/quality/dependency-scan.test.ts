/**
 * 静态依赖扫描测试（RC-009/SC-009：零宿主依赖+依赖方向+环检测；§11.2）。
 * 关键元检查：对 src 自身扫描必须零违规（自证）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reportPassed, scanSourceDir } from './dependency-scan.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-scan-test-'));
  tempRoots.push(root);
  return root;
}

function write(rel: string, content: string): void {
  const full = path.join(tempRoots[tempRoots.length - 1] as string, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('自证扫描（RC-009 元检查）', () => {
  it('src 自身零违规零环（构建门禁 G-RC009 的判定基础）', () => {
    const report = scanSourceDir(SRC_ROOT);
    const detail = [
      ...report.violations.map(v => `${v.file} [${v.rule}] ${v.detail}`),
      ...report.cycles.map(c => `cycle: ${c.join(' -> ')}`),
    ].join('\n');
    expect(report.violations, detail).toEqual([]);
    expect(report.cycles, detail).toEqual([]);
    expect(reportPassed(report)).toBe(true);
  });
});

describe('方向规则（§11.2）', () => {
  it('core 不得 import domain（依赖方向违规）', () => {
    makeRoot();
    write('core/a.ts', "import { x } from '../domain/b.js';\nexport const a = x;\n");
    write('domain/b.ts', 'export const x = 1;\n');
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations.some(v => v.rule === 'dependency-direction' && v.module === 'core')).toBe(true);
  });

  it('templates 零依赖：连 core 也不得 import（设计 §2）', () => {
    makeRoot();
    write('templates/t.ts', "import { ValidationError } from '../core/errors.js';\nvoid ValidationError;\n");
    write('core/errors.ts', 'export class ValidationError extends Error {}\n');
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations.some(v => v.rule === 'dependency-direction' && v.module === 'templates')).toBe(true);
  });

  it('executors 允许 core+templates，不允许 domain', () => {
    makeRoot();
    write('executors/e.ts', "import { compute } from '../domain/five-state.js';\nvoid compute;\n");
    write('domain/five-state.ts', 'export const compute = 1;\n');
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations.some(v => v.rule === 'dependency-direction' && v.module === 'executors')).toBe(true);
  });

  it('宿主/UI 包全域禁止（REQ-015）', () => {
    makeRoot();
    // 夹具字符串不得在本测试源文件中形成真实的 from-导入字面量（避免自扫描误报）。
    const hostImport = ['import', '{ something } from', "'@deepseek-ai/cordis';"].join(' ');
    const reactImport = ['import', '{ useState } from', "'react';"].join(' ');
    write('core/host.ts', `${hostImport}\nvoid something;\n`);
    write('domain/ui.ts', `${reactImport}\nvoid useState;\n`);
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    const forbidden = report.violations.filter(v => v.rule === 'forbidden-host-package');
    expect(forbidden).toHaveLength(2);
  });

  it('零运行时依赖：非白名单 bare 包拒绝（bundle 零依赖）', () => {
    makeRoot();
    const lodashImport = ['import', 'lodash from', "'lodash';"].join(' ');
    write('core/util.ts', `${lodashImport}\nvoid lodash;\n`);
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations.some(v => v.rule === 'zero-runtime-dependency')).toBe(true);
  });

  it('测试文件豁免方向规则但允许 vitest；仍禁宿主包', () => {
    makeRoot();
    write('core/a.test.ts', ['import', "{ it } from 'vitest';", "import { x } from '../domain/b.js';", "it('x', () => void x);"].join('\n'));
    write('domain/b.ts', 'export const x = 1;\n');
    const hostImport = ['import', '{ something } from', "'@deepseek-ai/cordis';"].join(' ');
    write('core/b.test.ts', `${hostImport}\nvoid something;\n`);
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations.filter(v => v.rule === 'dependency-direction')).toHaveLength(0);
    expect(report.violations.filter(v => v.rule === 'forbidden-host-package')).toHaveLength(1);
  });

  it('环检测：跨模块双向依赖报环', () => {
    makeRoot();
    write('storage/s.ts', "import { d } from '../domain/d.js';\nvoid d;\n");
    write('domain/d.ts', "import { s } from '../storage/s.js';\nvoid s;\n");
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.cycles.length).toBeGreaterThan(0);
    expect(report.cycles[0]).toContain('storage');
    expect(report.cycles[0]).toContain('domain');
  });

  it('同模块内相对导入合法（不算方向违规）', () => {
    makeRoot();
    write('core/a.ts', "import { b } from './b.js';\nvoid b;\n");
    write('core/b.ts', 'export const b = 1;\n');
    const report = scanSourceDir(tempRoots[tempRoots.length - 1] as string);
    expect(report.violations).toEqual([]);
  });
});
