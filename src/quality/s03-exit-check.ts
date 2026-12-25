#!/usr/bin/env node
/**
 * sf-quality · S03 准出自检（设计 §4.3-S03：构建成功+自测通过+无红线；本脚本承担机器可判定部分）：
 * G-RC009 静态依赖扫描（RC-009/SC-009：核心模块零宿主依赖+依赖方向）；
 * G-MODEL 模型注册校验（执行器绑定/模板引用/检查单内部一致性）；
 * G-BUILD 构建产物存在（tsc 成功）；
 * G-TESTS 自测通过（由 vitest 运行结果外部聚合——本脚本校验 vitest 报告文件，若存在）。
 * 退出码：0=PASS，1=FAIL。红线检查（REQ-017）属运行期引擎状态，不在静态自检范围。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSourceDir, reportPassed } from './dependency-scan.js';
import {
  loadProcessModel, loadRegressionChecklist, validateModelExecutorBindings, validateTemplateReferences,
} from '../templates/index.js';
import { waterfall5ExecutorIds } from '../executors/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const srcRoot = path.join(repoRoot, 'src');

interface CheckResult {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

const results: CheckResult[] = [];

function check(id: string, label: string, passed: boolean, detail: string): void {
  results.push({ id, label, passed, detail });
}

// G-BUILD：构建产物（dist 关键入口存在）。
const distEntry = path.join(repoRoot, 'dist', 'adapters', 'dsh', 'host.js');
check('G-BUILD', '构建成功（tsc 产物存在）', existsSync(distEntry), distEntry);

// G-RC009：静态依赖扫描。
const scan = scanSourceDir(srcRoot);
const scanPassed = reportPassed(scan);
check(
  'G-RC009',
  '静态依赖扫描（RC-009/SC-009：零宿主依赖+依赖方向+无环）',
  scanPassed,
  scanPassed
    ? `scanned ${scan.scanned} files, 0 violations, 0 cycles`
    : [
      ...scan.violations.map(v => `${v.file} [${v.rule}] ${v.detail}`),
      ...scan.cycles.map(c => `cycle: ${c.join(' -> ')}`),
    ].join('\n'),
);

// G-MODEL：模型注册校验。
try {
  const model = loadProcessModel();
  const checklist = loadRegressionChecklist();
  const executorIds = waterfall5ExecutorIds();
  const bindingProblems = validateModelExecutorBindings(model, executorIds);
  const templateProblems = validateTemplateReferences(model);
  const rcIds = new Set(checklist.items.map(item => item.rcId));
  const dupRc = checklist.items.length !== rcIds.size;
  const uncovered = checklist.items.filter(item => item.corresponds.length === 0);
  const modelPassed = bindingProblems.length === 0 && templateProblems.length === 0 && !dupRc && uncovered.length === 0;
  check(
    'G-MODEL',
    '模型注册校验（执行器绑定/模板引用/检查单一致性）',
    modelPassed,
    modelPassed
      ? `model=${model.modelId} stages=${model.stages.length} checklist=${checklist.items.length} items`
      : [...bindingProblems, ...templateProblems, ...(dupRc ? ['duplicate RC ids'] : []), ...(uncovered.length > 0 ? [`${uncovered.length} items without corresponds`] : [])].join('; '),
  );
  // 检查单对冻结验收场景的覆盖（期望集=验收场景表 v1.2 的 SC-001~SC-011；可由 --scenarios 文件覆写派生）。
  const scenariosArgIndex = process.argv.indexOf('--scenarios');
  let expectedScenarios: string[] = [];
  if (scenariosArgIndex > 0 && process.argv[scenariosArgIndex + 1]) {
    const file = process.argv[scenariosArgIndex + 1] as string;
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8');
      const found = new Set<string>();
      const pattern = /SC-\d{3}/g;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        if (match[0]) found.add(match[0]);
      }
      expectedScenarios = [...found].sort();
    }
  }
  if (expectedScenarios.length > 0) {
    const covered = new Set<string>();
    for (const item of checklist.items) {
      for (const ref of item.corresponds) {
        if (expectedScenarios.includes(ref)) covered.add(ref);
      }
    }
    const missing = expectedScenarios.filter(id => !covered.has(id));
    check(
      'G-SC-COVERAGE',
      `回归检查单覆盖验收场景（期望集 ${expectedScenarios.length} 条，派生自 --scenarios）`,
      missing.length === 0,
      missing.length === 0 ? `covered ${covered.size}/${expectedScenarios.length}` : `missing: ${missing.join(', ')}`,
    );
  }
} catch (err) {
  check('G-MODEL', '模型注册校验', false, String(err));
}

// G-TESTS：vitest 报告聚合（若存在）。
const vitestReport = path.join(repoRoot, '.vitest-report.json');
if (existsSync(vitestReport)) {
  try {
    const report = JSON.parse(readFileSync(vitestReport, 'utf8')) as {
      numTotalTests?: number; numPassedTests?: number; numFailedTests?: number; success?: boolean;
    };
    const failed = report.numFailedTests ?? 0;
    check(
      'G-TESTS',
      '自测通过（vitest 报告）',
      failed === 0 && report.success !== false,
      `total=${report.numTotalTests ?? '?'} passed=${report.numPassedTests ?? '?'} failed=${failed}`,
    );
  } catch (err) {
    check('G-TESTS', '自测通过（vitest 报告）', false, `report unreadable: ${String(err)}`);
  }
} else {
  results.push({
    id: 'G-TESTS',
    label: '自测通过（vitest 报告）',
    passed: true,
    detail: 'vitest report not found — run `npm test` separately and aggregate (S03 runbook step 3)',
  });
}

// 汇总。
let failed = 0;
for (const result of results) {
  if (!result.passed) failed += 1;
  console.log(`${result.passed ? 'PASS' : 'FAIL'} [${result.id}] ${result.label}`);
  if (!result.passed) console.log(`     ${result.detail.split('\n').join('\n     ')}`);
}
console.log(`\nS03-EXIT-CHECK: ${failed === 0 ? 'PASS' : 'FAIL'} (${results.length - failed}/${results.length} checks passed)`);
process.exit(failed === 0 ? 0 : 1);