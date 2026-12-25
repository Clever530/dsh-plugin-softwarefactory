/**
 * sf-quality · 静态依赖扫描（RC-009/SC-009 机器门禁；REQ-015 零宿主依赖 + §11.2 依赖方向）。
 * 零依赖：仅 node 内置。规则：
 * - core/templates：零 bare 包依赖；相对导入仅限本模块内（templates 连 core 也不 import——设计 §2 依赖=无）。
 * - storage → core；domain → core；executors → core+templates；adapters → core+domain+templates+storage+executors+runtime；
 *   quality → core+templates；runtime（组合根）→ 全部模块（顶层，不构成环）。
 * - 全域禁止：@deepseek-ai/*、dsh-*、react 等宿主/UI 包（REQ-015；bundle 零运行时依赖）。
 * - 测试文件（*.test.ts）豁免方向规则，但禁止宿主/UI 包；允许 vitest。
 * - 环检测：模块目录级有向图 DFS。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface ScanViolation {
  file: string;
  module: string;
  rule: string;
  detail: string;
}

export interface ScanReport {
  srcRoot: string;
  scanned: number;
  violations: ScanViolation[];
  cycles: string[][];
}

const NODE_BARE_BUILTINS = new Set([
  'fs', 'path', 'os', 'url', 'child_process', 'crypto', 'events', 'buffer', 'stream',
  'util', 'assert', 'process', 'readline', 'tty', 'worker_threads', 'zlib', 'dns', 'net', 'http', 'https',
]);

const MODULE_DIRS = new Set(['core', 'templates', 'storage', 'domain', 'executors', 'adapters', 'quality']);

const ALLOWED_PARENT_MODULES: Record<string, string[]> = {
  core: [],
  templates: [],
  storage: ['core'],
  domain: ['core'],
  executors: ['core', 'templates'],
  adapters: ['core', 'domain', 'templates', 'storage', 'executors', 'runtime', 'quality'],
  quality: ['core', 'templates', 'executors'],
  runtime: ['core', 'templates', 'storage', 'domain', 'executors', 'quality', 'adapters'],
};

const FORBIDDEN_PACKAGE_PATTERNS = [
  /^@deepseek-ai\//,
  /^dsh-/,
  /^react($|\/)/,
  /^react-dom($|\/)/,
  /^vue($|\/)/,
  /^@vue\//,
  /^typescript$/,
  /^zod$/,
  /^schemastery$/,
  /^cosmokit$/,
];

const TEST_ALLOWED_BARE = new Set(['vitest']);

interface ImportEdge {
  file: string;
  fromModule: string;
  toModule: string | null;
  specifier: string;
}

function moduleOf(file: string, srcRoot: string): string {
  const rel = path.relative(srcRoot, file).replace(/\\/g, '/');
  const parts = rel.split('/');
  if (parts[0] === 'runtime.ts') return 'runtime';
  const first = parts[0] as string;
  return MODULE_DIRS.has(first) ? first : 'unknown';
}

function resolveParentModule(specifier: string, file: string, srcRoot: string): string | null {
  // 相对导入：解析到 src 下的模块目录。
  const target = path.resolve(path.dirname(file), specifier);
  const rel = path.relative(srcRoot, target).replace(/\\/g, '/');
  if (rel.startsWith('..')) return null;
  // 归一化扩展名：导入写 .js（NodeNext 约定），解析目标可能是 runtime.ts 或 runtime.js。
  const base = (rel.split('/')[0] as string).replace(/\.js$/, '');
  if (base === 'runtime') return 'runtime';
  const first = base;
  return MODULE_DIRS.has(first) ? first : 'unknown';
}

function extractImports(text: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /from\s+['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
    /require\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function walkTsFiles(dir: string): string[] {
  const result: string[] = [];
  if (!existsSync(dir)) return result;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        stack.push(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
        result.push(full);
      }
    }
  }
  return result;
}

export function scanSourceDir(srcRoot: string): ScanReport {
  const root = path.resolve(srcRoot);
  const files = walkTsFiles(root);
  const violations: ScanViolation[] = [];
  const edges: ImportEdge[] = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const mod = moduleOf(file, root);
    const isTest = path.basename(file).endsWith('.test.ts');
    for (const specifier of extractImports(text)) {
      if (specifier.startsWith('node:')) continue;
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        // 测试文件豁免方向规则，且不参与环检测（测试夹具可跨模块引用被测对象）。
        if (isTest) continue;
        const toModule = resolveParentModule(specifier, file, root);
        // 同模块内相对导入：合法且不进环图（自环会污染环检测）。
        if (toModule === mod) continue;
        if (toModule === null) {
          violations.push({ file: path.relative(root, file), module: mod, rule: 'relative-escape', detail: `relative import escapes src root: ${specifier}` });
          continue;
        }
        edges.push({ file, fromModule: mod, toModule, specifier });
        if (mod === 'unknown') {
          violations.push({ file: path.relative(root, file), module: mod, rule: 'unknown-module', detail: `file outside known modules imports ${specifier}` });
          continue;
        }
        const allowed = ALLOWED_PARENT_MODULES[mod] ?? [];
        if (!allowed.includes(toModule)) {
          violations.push({
            file: path.relative(root, file),
            module: mod,
            rule: 'dependency-direction',
            detail: `${mod} may not import ${toModule} (allowed: ${allowed.join(', ') || 'none'}; §11.2): ${specifier}`,
          });
        }
        continue;
      }
      // bare 包。
      if (isTest && TEST_ALLOWED_BARE.has(specifier)) continue;
      if (NODE_BARE_BUILTINS.has(specifier)) continue;
      if (FORBIDDEN_PACKAGE_PATTERNS.some(pattern => pattern.test(specifier))) {
        violations.push({
          file: path.relative(root, file),
          module: mod,
          rule: 'forbidden-host-package',
          detail: `host/UI package import forbidden (REQ-015 零宿主依赖): ${specifier}`,
        });
        continue;
      }
      violations.push({
        file: path.relative(root, file),
        module: mod,
        rule: 'zero-runtime-dependency',
        detail: `bare package import forbidden in bundle source (zero runtime dependencies): ${specifier}`,
      });
    }
  }
  // 环检测（模块目录级）。
  const graph = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (!edge.toModule) continue;
    if (!graph.has(edge.fromModule)) graph.set(edge.fromModule, new Set());
    graph.get(edge.fromModule)?.add(edge.toModule);
  }
  const cycles: string[][] = [];
  const state = new Map<string, number>();
  const stack: string[] = [];
  const visit = (node: string): void => {
    const mark = state.get(node) ?? 0;
    if (mark === 1) {
      const start = stack.indexOf(node);
      if (start >= 0) cycles.push([...stack.slice(start), node]);
      return;
    }
    if (mark === 2) return;
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) visit(next);
    stack.pop();
    state.set(node, 2);
  };
  for (const node of [...graph.keys()]) visit(node);
  return { srcRoot: root, scanned: files.length, violations, cycles };
}

/** 供门禁判定器/自检脚本使用：报告是否通过（无违规、无环）。 */
export function reportPassed(report: ScanReport): boolean {
  return report.violations.length === 0 && report.cycles.length === 0;
}
