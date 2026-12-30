/**
 * 过程总览只读聚合测试（CR-003/REQ-021~025；WP3「数据投影一致性、只读路由」）。
 * 夹具驱动：小型确定性工程目录（3 REQ/2 SC/3 设计节/2 RC/2 基线/1 CR/1 待复查 run），
 * 期望集由夹具内容派生，不硬编码真实工程数量（设计 §8 期望集派生原则）。
 * 只读验证：buildOverview 前后夹具目录文件清单与内容哈希不变（零落盘副作用，REQ-016 写路径不变）。
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStorageAdapter } from '../../storage/file-storage.js';
import { loadProcessModel } from '../../templates/index.js';
import type { TraceLink, WorkItem } from '../../core/types.js';
import {
  buildOverview, deriveBaselineModule, deriveGraphData, deriveStageArtifacts, deriveTodos,
  extractTokens, parseDesignSpec, parseRequirementEntries, parseScenarioEntries, sectionReqTokens,
} from './overview.js';
import { handleOverviewRoute } from './routes.js';
import type { DshWebResponse } from './context.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const fixtureRoot = path.join(repoRoot, '.tmp', `overview-test-${process.pid}`);

// ================= 夹具文档（与真实产物同构：表格列数/节编号/编号写法一致） =================

const REQUIREMENT_MD = [
  '# 需求卡 WI-T v1.0（测试夹具）',
  '',
  '## 1 目标（REQ-001 ～ REQ-003）与变更增补',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-001 | 五阶段默认产线：需求→设计→代码→测试→验收 | §2.2-1、§4.2 |',
  '| REQ-002 | **JSON→MD 导出选项（CR-001）**：按需导出留审计 | conv:x；CR-001 |',
  '',
  '## 2 边界（REQ-003 ～ REQ-004）',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-003 | 范围内（做）：七项 | §2.3 |',
  '| REQ-004 | 范围外（不做） | §2.3 |',
  '',
  '## 3 不变项（REQ-005）',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-005 | 治理轻量化保留 | §6–§8 |',
  '',
].join('\n');

const SCENARIO_MD = [
  '# 验收场景表 WI-T v1.0（测试夹具）',
  '',
  '场景 2/2 全部 frozen=true（夹具）。',
  '',
  '## 场景表',
  '',
  '| 编号 | 场景 | 前置条件 | 操作 | 可观察的预期结果 | 验证方法 | 对应 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| SC-001 | 一句话提需求 | 前置1 | 操作1 | 预期1 | 验证1 | §15.3-1、REQ-001 |',
  '| SC-002 | 导出选项 | 前置2 | 操作2 | 预期2 | 验证2 | REQ-002/REQ-005 |',
  '',
].join('\n');

const DESIGN_MD = [
  '# 设计说明 WI-T v1.0（测试夹具）',
  '',
  '## 1 设计概要（已确认约束速览）',
  '',
  '- 范围（REQ-003，§2.3）：七项；',
  '- 排除（REQ-004）：见排除清单；',
  '- 约束速览：REQ-001 五阶段 · REQ-002 导出；',
  '',
  '## 2 受影响模块分析（greenfield）',
  '',
  '| 模块 | 职责 | 依赖 |',
  '| --- | --- | --- |',
  '| sf-core | 过程元模型、引擎 | 无 |',
  '| sf-adapters-dsh | Host+Client 适配 | sf-core、sf-domain |',
  '',
  '## 3 实现方案',
  '',
  '### 3.1 数据层（sf-storage）',
  '',
  '- 原子写与索引重建（REQ-005 落点）。',
  '',
  '### 3.5 DSH 适配（sf-adapters-dsh）',
  '',
  '- Client 视图：',
  '  - ① 阶段产物（REQ-001）：五卡全量；',
  '  - ② 追溯图（REQ-002）：手写 SVG。',
  '',
  '## 5 回归检查单（覆盖全部验收场景）',
  '',
  '| 编号 | 对应 | 回归项 | 验证方法 |',
  '| --- | --- | --- | --- |',
  '| RC-001 | SC-001、REQ-001 | 一句话需求链 | 调用+面板+审计 |',
  '| RC-002 | REQ-002 | 导出选项 | 断言测试 |',
  '',
].join('\n');

const WORKITEM: Record<string, unknown> = {
  workItemId: 'WI-T',
  title: '测试工作项：夹具工程',
  goal: '夹具',
  scope: ['过程编排'],
  invariants: [],
  startVersion: null,
  scenarioIds: ['SC-001', 'SC-002'],
  riskLevel: 'L2',
  budget: { rounds: 8, minutes: 60, tokens: 200000 },
  budgetUsed: { rounds: 9, minutes: 10, tokens: null },
  state: 'building',
  stateNote: '夹具状态：S03 返工进行中',
  stageStates: { S01: 'confirmed', S02: 'confirmed', S03: 'running', S04: 'not-started', S05: 'not-started' },
  stageRefs: {
    S01: {
      requirementCard: 'artifacts/S01/需求卡-WI-T-v1.0.md',
      acceptanceScenarios: 'artifacts/S01/验收场景-WI-T-v1.0.md',
      version: 'v1.0（冻结——测试）',
      baselineRef: 'B2（引用 v1.0，测试）',
      status: '人工确认通过（conv:fixture）',
    },
    S02: {
      designSpec: 'artifacts/S02/设计说明-WI-T-v1.0.md',
      version: 'v1.0（冻结——测试）',
      selfCheckResult: 'passed（4/4）',
      confirmedDialogRef: 'conv:fixture',
    },
  },
  stageEntry: {
    S03: {
      gate: '编码门禁已放行（conv:fixture）',
      dialogRef: 'conv:fixture',
      isolation: { branch: 'wi-t-s03', worktree: '.worktrees/wi-t-s03' },
      uploadTarget: { s03Push: '已完成：wi-t-s03 推送 origin（夹具）' },
      exit: { buildResult: 'tsc 0 错误', selftestResult: 'vitest 全绿', exitCheckResult: 'PASS', commit: 'fixture0000000000000000000000000000000000' },
      reworkPending: {
        startedAt: '2026-12-26T12:44:00+08:00',
        evidenceStatus: '旧准出证据 2 件绑定旧需求 → 待复查（REQ-013/§8.7）',
        scope: 'UI 五模块实现 + 单元测试 + 证据重跑',
      },
    },
  },
  environment: {
    probedAt: '2026-12-26T00:30:00+08:00',
    E1_git: { status: 'resolved', detail: 'git 可用' },
    E2_pnpm: { status: 'open（回退已裁决）', detail: 'pnpm 未检出，回退 npm' },
  },
  openDecisions: [],
  pendingUserConfirmations: [],
  createdAt: '2026-12-26T00:00:00+08:00',
  updatedAt: '2026-12-26T12:44:00+08:00',
};

const CR_FILE: Record<string, unknown> = {
  crId: 'CR-001',
  title: '测试变更：增补导出选项',
  description: '夹具 CR 描述',
  state: 'closed',
  reason: 'conv:fixture',
  execution: {
    plan: ['需求卡升版（REQ-002，草案）', '设计说明升版（夹具）'],
    downstreamPendingRecheck: ['S04 测试覆盖——S04 阶段执行时落实'],
  },
};

const BASELINE_B1: Record<string, unknown> = {
  baselineId: 'B1',
  type: '需求卡基线',
  workItemId: 'WI-T',
  createdAt: '2026-12-26T00:00:00+08:00',
  creator: 'lead（夹具）',
  basis: '用户确认（conv:fixture-1）',
  includedVersions: [
    { artifactId: '需求卡-WI-T', version: 'v1.0', path: 'artifacts/S01/需求卡-WI-T-v1.0.md', sha256: 'aaaa1111' },
  ],
  gitTagAnchor: { status: 'pending', reason: '待补记（夹具）' },
};

const BASELINE_B2: Record<string, unknown> = {
  baselineId: 'B2',
  type: '需求卡基线',
  workItemId: 'WI-T',
  createdAt: '2026-12-26T00:30:00+08:00',
  creator: 'lead（夹具）',
  basis: '用户确认（conv:fixture-2）',
  includedVersions: [
    { artifactId: '需求卡-WI-T', version: 'v1.0', path: 'artifacts/S01/需求卡-WI-T-v1.0.md', sha256: 'aaaa1111' },
    { artifactId: '验收场景-WI-T', version: 'v1.0', path: 'artifacts/S01/验收场景-WI-T-v1.0.md', sha256: 'bbbb2222' },
  ],
  relatedFrozenArtifacts: [
    { artifactId: '设计说明-WI-T', version: 'v1.0', path: 'artifacts/S02/设计说明-WI-T-v1.0.md', sha256: 'cccc3333' },
  ],
  supersededBaseline: '无（当前）',
  gitTagAnchor: { status: 'pending', reason: '待补记（夹具）' },
};

const RUN_STALE: Record<string, unknown> = {
  runId: 'run-fixture-001',
  kind: 'build',
  workItemId: 'WI-T',
  stageId: 'S03',
  startedAt: '2026-12-26T02:00:00+08:00',
  result: 'passed',
  pendingReview: true,
  detail: '夹具旧构建（绑定旧需求范围）',
};

function writeFile(rel: string, content: string): void {
  const full = path.join(fixtureRoot, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function snapshotTree(): Record<string, string> {
  // 快照夹具已知文件内容（哈希对比足够验证只读：调用前后内容不变）。
  const result: Record<string, string> = {};
  for (const rel of [
    'sf.json', 'process/workitems/WI-T.json', 'process/changes/CR-001.json',
    'process/baselines/B1.json', 'process/baselines/B2.json',
    'process/stages/WI-T-S03/runs/run-fixture-001.json',
    'artifacts/S01/需求卡-WI-T-v1.0.md', 'artifacts/S01/验收场景-WI-T-v1.0.md', 'artifacts/S02/设计说明-WI-T-v1.0.md',
  ]) {
    const full = path.join(fixtureRoot, rel);
    if (existsSync(full)) result[rel] = readFileSync(full, 'utf8');
  }
  return result;
}

const TRACE_LINK: TraceLink = {
  from: 'req001', to: 'sc002', kind: 'requirement-to-scenario', createdAt: '2026-12-26T00:00:00+08:00',
};

beforeAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
  writeFile('sf.json', JSON.stringify({ schemaVersion: 1, projectId: 'sf-t', name: '夹具工程', processModel: 'waterfall-5', mode: 'standard', gatePolicy: 'machine-first', projectRoot: fixtureRoot, locale: 'zh', budgetDefaults: { rounds: 8 }, riskDefaults: 'L2', workItems: ['WI-T'], createdAt: '2026-12-26T00:00:00+08:00', updatedAt: '2026-12-26T00:00:00+08:00' }));
  writeFile('process/workitems/WI-T.json', JSON.stringify(WORKITEM));
  writeFile('process/changes/CR-001.json', JSON.stringify(CR_FILE));
  writeFile('process/baselines/B1.json', JSON.stringify(BASELINE_B1));
  writeFile('process/baselines/B2.json', JSON.stringify(BASELINE_B2));
  writeFile('process/stages/WI-T-S03/runs/run-fixture-001.json', JSON.stringify(RUN_STALE));
  writeFile('artifacts/S01/需求卡-WI-T-v1.0.md', REQUIREMENT_MD);
  writeFile('artifacts/S01/验收场景-WI-T-v1.0.md', SCENARIO_MD);
  writeFile('artifacts/S02/设计说明-WI-T-v1.0.md', DESIGN_MD);
});

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

// ================= 解析函数（夹具期望集派生） =================

describe('parseRequirementEntries', () => {
  const entries = parseRequirementEntries(REQUIREMENT_MD);
  it('编号/名称/分组/正文齐备（5 条夹具 REQ）', () => {
    expect(entries).toHaveLength(5);
    expect(entries.map(entry => entry.code)).toEqual(['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004', 'REQ-005']);
  });
  it('分组派生：§1 目标/增补（CR 来源）、§2 边界、§3 不变项', () => {
    expect(entries[0]?.group).toBe('目标');
    expect(entries[1]?.group).toBe('增补 · CR-001');
    expect(entries[2]?.group).toBe('边界');
    expect(entries[3]?.group).toBe('边界');
    expect(entries[4]?.group).toBe('不变项');
  });
  it('名称取粗体短名并去 CR 尾注；正文去 Markdown 标记', () => {
    expect(entries[0]?.name).toBe('五阶段默认产线');
    expect(entries[1]?.name).toBe('JSON→MD 导出选项');
    expect(entries[1]?.text).toContain('按需导出留审计');
    expect(entries[1]?.text).not.toContain('**');
  });
  it('来源标注可溯源（节号+来源列）', () => {
    expect(entries[0]?.src).toContain('需求卡 §1');
    expect(entries[0]?.src).toContain('§2.2-1');
  });
});

describe('parseScenarioEntries', () => {
  const entries = parseScenarioEntries(SCENARIO_MD);
  it('场景表全文扫描（节无编号也能命中）', () => {
    expect(entries).toHaveLength(2);
    expect(entries[0]?.code).toBe('SC-001');
    expect(entries[1]?.code).toBe('SC-002');
  });
  it('对应列编号提取：REQ-002/REQ-005 列表写法逐条收录', () => {
    expect(entries[0]?.corresponds).toEqual(['REQ-001']);
    expect(entries[1]?.corresponds).toEqual(['REQ-002', 'REQ-005']);
  });
  it('frozen 检测与正文拼装', () => {
    expect(entries[0]?.frozen).toBe(true);
    expect(entries[0]?.text).toContain('前置：前置1');
  });
});

describe('parseDesignSpec', () => {
  const parsed = parseDesignSpec(DESIGN_MD);
  it('设计节=§1+§3.x 子节（splitSubsections 展开）', () => {
    expect(parsed.designSections.map(section => section.id)).toEqual(['des1', 'des2', 'des3']);
    expect(parsed.designSections[1]?.label).toBe('§3.1 数据层');
    expect(parsed.designSections[2]?.label).toBe('§3.5 DSH 适配');
  });
  it('模块表（§2）解析', () => {
    expect(parsed.modules).toHaveLength(2);
    expect(parsed.modules[0]?.code).toBe('sf-core');
    expect(parsed.modules[0]?.name).toBe('内核');
    expect(parsed.modules[1]?.text).toContain('sf-core、sf-domain');
  });
  it('RC 表（§5）解析与对应编号', () => {
    expect(parsed.rcItems).toHaveLength(2);
    expect(parsed.rcItems[0]?.corresponds).toEqual(['REQ-001', 'SC-001']);
    expect(parsed.rcItems[1]?.corresponds).toEqual(['REQ-002']);
  });
  it('代码模块（§3.5 ①~⑤ 圆圈编号）解析', () => {
    expect(parsed.codeModules).toEqual([
      { name: '阶段产物', req: 'REQ-001' },
      { name: '追溯图', req: 'REQ-002' },
    ]);
  });
});

describe('extractTokens / sectionReqTokens', () => {
  it('范围展开（~）与列表续写（/）区分', () => {
    expect(extractTokens('REQ-021~025')).toEqual(['REQ-021', 'REQ-022', 'REQ-023', 'REQ-024', 'REQ-025']);
    expect(extractTokens('SC-012~SC-016')).toEqual(['SC-012', 'SC-013', 'SC-014', 'SC-015', 'SC-016']);
    expect(extractTokens('REQ-012/013')).toEqual(['REQ-012', 'REQ-013']);
    expect(extractTokens('REQ-013/REQ-018')).toEqual(['REQ-013', 'REQ-018']);
    expect(extractTokens('RC-019~022')).toEqual(['RC-019', 'RC-020', 'RC-021', 'RC-022']);
  });
  it('约束速览汇总行不计入设计落点', () => {
    const tokens = sectionReqTokens('- 范围（REQ-003）：七项；\n- 约束速览：REQ-001 五阶段 · REQ-002 导出；\n');
    expect(tokens).toEqual(['REQ-003']);
  });
});

// ================= 图派生 =================

describe('deriveGraphData（夹具图）', () => {
  const designParsed = parseDesignSpec(DESIGN_MD);
  const graph = deriveGraphData({
    workItems: [WORKITEM as unknown as WorkItem],
    requirementEntries: parseRequirementEntries(REQUIREMENT_MD),
    scenarioEntries: parseScenarioEntries(SCENARIO_MD),
    designSections: designParsed.designSections,
    rcItems: designParsed.rcItems,
    codeModules: designParsed.codeModules,
    crFiles: [CR_FILE],
    baselineFiles: [BASELINE_B1, BASELINE_B2],
    runsByStage: [{ stageId: 'S03', runs: [RUN_STALE] }],
    traceLinks: [TRACE_LINK],
    artifactFileReaders: new Map([
      ['artifacts/S01/需求卡-WI-T-v1.0.md', REQUIREMENT_MD],
      ['artifacts/S01/验收场景-WI-T-v1.0.md', SCENARIO_MD],
      ['artifacts/S02/设计说明-WI-T-v1.0.md', DESIGN_MD],
    ]),
    designSectionFile: 'artifacts/S02/设计说明-WI-T-v1.0.md',
  });
  const nodeIds = new Set(graph.nodes.map(node => node.id));
  const edgeKey = (edge: { from: string; to: string; rel: string }): string => `${edge.from}->${edge.to}:${edge.rel}`;
  const edgeKeys = new Set(graph.edges.map(edgeKey));

  it('节点集：治理层（wi/b1/b2/cr001）+ 需求 5 + 场景 2 + 设计 3 + 代码 2 + 回归 2 + 证据（待复查聚合）', () => {
    for (const id of ['wit', 'b1', 'b2', 'cr001', 'req001', 'req005', 'sc001', 'sc002', 'des1', 'des3', 'code01', 'code02', 'rc001', 'rc002', 'ev-s03-stale']) {
      expect(nodeIds.has(id), `missing node ${id}`).toBe(true);
    }
    // 工作项节点 id 规则：WI-T → wit（前缀+编号小写）
    expect(nodeIds.has('wit')).toBe(true);
  });

  it('结构派生边：验收/回归/设计落点/实现（planned）', () => {
    expect(edgeKeys.has('req001->sc001:验收')).toBe(true);
    expect(edgeKeys.has('req002->sc002:验收')).toBe(true);
    expect(edgeKeys.has('sc001->rc001:回归')).toBe(true);
    expect(edgeKeys.has('req002->rc002:回归')).toBe(true);
    expect(edgeKeys.has('req003->des1:设计落点')).toBe(true);
    expect(edgeKeys.has('req004->des1:设计落点')).toBe(true);
    expect(edgeKeys.has('req005->des2:设计落点')).toBe(true);
    expect(edgeKeys.has('req001->des3:设计落点')).toBe(true);
    expect(edgeKeys.has('req002->des3:设计落点')).toBe(true);
    expect(edgeKeys.has('des3->code01:实现')).toBe(true);
    expect(graph.edges.find(edge => edge.from === 'des3' && edge.to === 'code01')?.planned).toBe(true);
  });

  it('治理层边：workitem→CR 变更对象；CR→REQ 增补（execution.plan 编号）', () => {
    expect(edgeKeys.has('wit->cr001:变更对象')).toBe(true);
    expect(edgeKeys.has('cr001->req002:增补')).toBe(true);
    expect(edgeKeys.has('b1->wit:基线对象')).toBe(true);
    expect(edgeKeys.has('b2->wit:基线对象')).toBe(true);
  });

  it('基线纳入边（ink 淡线）：按纳入版本文件实际编号范围；关联冻结→设计节', () => {
    expect(edgeKeys.has('b1->req001:纳入')).toBe(true);
    expect(edgeKeys.has('b1->req005:纳入')).toBe(true);
    expect(edgeKeys.has('b2->sc001:纳入')).toBe(true);
    expect(edgeKeys.has('b2->sc002:纳入')).toBe(true);
    expect(edgeKeys.has('b2->des1:关联冻结')).toBe(true);
    expect(edgeKeys.has('b2->des3:关联冻结')).toBe(true);
    const inkEdge = graph.edges.find(edge => edge.from === 'b2' && edge.to === 'req001');
    expect(inkEdge?.ink).toBe(true);
  });

  it('TraceService 链接并集合并（links.jsonl 机制接通）', () => {
    expect(edgeKeys.has('req001->sc002:requirement-to-scenario')).toBe(true);
  });

  it('证据节点：全部 pendingReview 的 run 聚合为待复查节点', () => {
    expect(nodeIds.has('ev-s03-stale')).toBe(true);
    expect(edgeKeys.has('ev-s03-stale->wit:待复查')).toBe(true);
    const evidenceNode = graph.nodes.find(node => node.id === 'ev-s03-stale');
    expect(evidenceNode?.status).toContain('待复查');
  });

  it('语义节点齐备（坐标由 buildOverview 布局步骤附加，本层只产语义数据）', () => {
    for (const node of graph.nodes) {
      expect(node.id.length).toBeGreaterThan(0);
      expect(node.label.length).toBeGreaterThan(0);
      expect(Number.isFinite(node.r)).toBe(true);
      expect(node.src.length).toBeGreaterThan(0);
    }
  });
});

// ================= 待办 / 基线 / 阶段产物 =================

describe('deriveTodos（夹具聚合）', () => {
  const groups = deriveTodos({
    workItem: WORKITEM as unknown as WorkItem,
    pendingHumanNodes: [],
    crFiles: [CR_FILE],
    baselineFiles: [BASELINE_B1, BASELINE_B2],
    openOpinions: [],
    evidenceStaleByStage: [{ stageId: 'S03', count: 1, files: ['run-fixture-001'] }],
  });
  const byGroup = new Map(groups.map(group => [group.group, group.items]));

  it('分组齐备（REQ-025 顺序 + 补充组）', () => {
    expect(byGroup.has('待决定')).toBe(true);
    expect(byGroup.has('待审批或待执行 CR')).toBe(true);
    expect(byGroup.has('待复查')).toBe(true);
    expect(byGroup.has('环境缺口')).toBe(true);
    expect(byGroup.has('未处理反馈')).toBe(true);
    expect(byGroup.has('待补记')).toBe(true);
  });

  it('待复查：stageEntry.reworkPending + pendingReview 证据文件 + CR downstreamPendingRecheck', () => {
    const items = byGroup.get('待复查') ?? [];
    expect(items.some(item => item.id === 'recheck-S03')).toBe(true);
    expect(items.some(item => item.id === 'recheck-evidence-S03')).toBe(true);
    expect(items.some(item => item.id === 'recheck-CR-001-0')).toBe(true);
  });

  it('环境缺口：status open 的 E2 收录、resolved 的 E1 不收录', () => {
    const items = byGroup.get('环境缺口') ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]?.id).toBe('gap-E2_pnpm');
  });

  it('待补记：gitTagAnchor pending 的基线聚合', () => {
    const items = byGroup.get('待补记') ?? [];
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toContain('B1 / B2');
  });

  it('每项带来源可定位（source 为文件路径或字段引用）', () => {
    for (const group of groups) {
      for (const item of group.items) {
        expect(item.source.length).toBeGreaterThan(0);
        expect(item.note.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('deriveBaselineModule', () => {
  const module = deriveBaselineModule([BASELINE_B1, BASELINE_B2]);
  it('当前基线=最大编号；被取代基线状态与保留说明', () => {
    expect(module.current).toBe('B2');
    expect(module.records[0]?.state).toContain('已被 B2 取代');
    expect(module.records[1]?.stateKind).toBe('current');
  });
  it('纳入版本（includedVersions 对象形状）与 tag 锚定状态', () => {
    expect(module.records[1]?.included).toHaveLength(2);
    expect(module.records[1]?.included[0]?.artifactId).toBe('需求卡-WI-T');
    expect(module.records[0]?.tag).toContain('待补');
  });
  it('相邻基线差异：B1→B2 新增验收场景', () => {
    expect(module.diffs[0]?.tag).toBe('B1 → B2');
    expect(module.diffs[0]?.text).toContain('+验收场景-WI-T@v1.0');
    expect(module.diffs[1]?.tag).toBe('当前 vs B2');
  });
});

describe('deriveStageArtifacts（五卡）', () => {
  const cards = deriveStageArtifacts({
    workItem: WORKITEM as unknown as WorkItem,
    model: loadProcessModel(),
    requirementMd: REQUIREMENT_MD,
    scenarioMd: SCENARIO_MD,
    designMd: DESIGN_MD,
    designFileLabel: 'artifacts/S02/设计说明-WI-T-v1.0.md',
    requirementFileLabel: 'artifacts/S01/需求卡-WI-T-v1.0.md',
    scenarioFileLabel: 'artifacts/S01/验收场景-WI-T-v1.0.md',
  });

  it('五阶段卡片齐备（S01~S05）', () => {
    expect(cards.map(card => card.stageId)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05']);
  });

  it('S01：需求条目全量 + 场景计数注记 + 来源文件', () => {
    const s01 = cards[0];
    expect(s01?.items).toHaveLength(5);
    expect(s01?.itemsLabel).toContain('5 条');
    expect(s01?.note).toContain('验收场景 2 条');
    expect(s01?.src).toContain('需求卡-WI-T-v1.0.md');
    expect(s01?.statusKind).toBe('frozen');
  });

  it('S02：模块条目（§2 表）+ 回归项注记', () => {
    const s02 = cards[1];
    expect(s02?.items).toHaveLength(2);
    expect(s02?.itemsLabel).toContain('2 模块');
    expect(s02?.statusKind).toBe('frozen');
  });

  it('S03：stageEntry 摘要条目（门禁/准出/代码/返工/证据）', () => {
    const s03 = cards[2];
    expect(s03?.items.length).toBeGreaterThanOrEqual(4);
    expect(s03?.items.some(item => item.name === '返工范围')).toBe(true);
    expect(s03?.status).toContain('返工启动');
    expect(s03?.statusKind).toBe('warn');
  });

  it('S03：reworkPending2 优先（两轮并存取第二轮——CR-005 轮次）', () => {
    const base = WORKITEM as unknown as Record<string, unknown>;
    const stageEntry = base.stageEntry as Record<string, unknown>;
    const s03Entry = {
      ...(stageEntry.S03 as Record<string, unknown>),
      reworkPending2: { startedAt: '2026-12-26T16:15:00+08:00', scope: '第二轮：CR-004 UI + CR-005 JSON 真源' },
    };
    const cards2 = deriveStageArtifacts({
      workItem: { ...base, stageEntry: { ...stageEntry, S03: s03Entry } } as unknown as WorkItem,
      model: loadProcessModel(),
      requirementMd: REQUIREMENT_MD, scenarioMd: SCENARIO_MD, designMd: DESIGN_MD,
      designFileLabel: 'd', requirementFileLabel: 'r', scenarioFileLabel: 's',
    });
    const s03 = cards2[2];
    expect(s03?.items.some(item => item.name === '返工范围' && String(item.text).includes('第二轮'))).toBe(true);
  });

  it('S04/S05：未生成占位（不空白不报错；不注入固定描述，内容随生成填充）', () => {
    for (const index of [3, 4]) {
      const card = cards[index];
      expect(card?.status).toContain('未生成');
      expect(card?.statusKind).toBe('none');
      expect(card?.items).toHaveLength(0);
      expect(card?.brief).toHaveLength(0);
      expect(card?.itemsLabel).toBe('');
    }
  });

  it('S04/S05 识别（2026-12-30 用户指令）：test-report-*/acceptance-record-* 命中即出真实卡', () => {
    const base = WORKITEM as unknown as Record<string, unknown>;
    const notStarted = {
      ...base,
      stageStates: { ...(base.stageStates as object), S04: 'not-started', S05: 'not-started' },
    } as unknown as WorkItem;
    const cardsTest = deriveStageArtifacts({
      workItem: notStarted,
      model: loadProcessModel(),
      requirementMd: REQUIREMENT_MD, scenarioMd: SCENARIO_MD, designMd: DESIGN_MD,
      designFileLabel: 'd', requirementFileLabel: 'r', scenarioFileLabel: 's',
      testArtifact: { path: 'artifacts/S04/test-report-WI-T-v0.1.json', version: 'v0.1' },
      acceptanceArtifact: { path: 'artifacts/S05/acceptance-record-WI-T-v0.1.json', version: 'v0.1' },
    });
    expect(cardsTest[3]?.status).toContain('草案 · v0.1');
    expect(cardsTest[3]?.src).toContain('test-report-WI-T-v0.1.json');
    expect(cardsTest[4]?.status).toContain('草案 · v0.1');
    expect(cardsTest[4]?.statusKind).toBe('warn');
  });

  it('S03 识别（无 stageEntry 但阶段已开始）：按阶段状态如实展示，不再误报未生成', () => {
    const base = WORKITEM as unknown as Record<string, unknown>;
    const { stageEntry: _omit, ...rest } = base;
    const noEntry = {
      ...rest,
      stageStates: { ...(rest.stageStates as object), S03: 'running' },
    } as unknown as WorkItem;
    const cards3 = deriveStageArtifacts({
      workItem: noEntry,
      model: loadProcessModel(),
      requirementMd: REQUIREMENT_MD, scenarioMd: SCENARIO_MD, designMd: DESIGN_MD,
      designFileLabel: 'd', requirementFileLabel: 'r', scenarioFileLabel: 's',
    });
    expect(cards3[2]?.status).toContain('进行中');
    expect(cards3[2]?.statusKind).toBe('warn');
    expect(cards3[2]?.brief.some(line => line.includes('隔离 worktree'))).toBe(true);
  });
});

// ================= buildOverview 全链路 + 路由 =================

describe('buildOverview（端到端，只读验证）', () => {
  it('五模块数据齐备且与夹具一致；调用前后夹具文件不变（零落盘副作用）', async () => {
    const before = snapshotTree();
    const storage = new FileStorageAdapter(fixtureRoot);
    const overview = await buildOverview({
      storage,
      workItems: [WORKITEM as unknown as WorkItem],
      model: loadProcessModel(),
      pendingHumanNodes: [],
      traceLinks: [TRACE_LINK],
      openOpinions: [],
      stateVersion: 7,
    });
    const after = snapshotTree();
    expect(after).toEqual(before);

    expect(overview.initialized).toBe(true);
    expect(overview.stateVersion).toBe(7);
    expect(overview.topbar.title).toBe('过程总览 · WI-T');
    expect(overview.topbar.chips.some(chip => chip.text === 'state: building')).toBe(true);
    expect(overview.topbar.chips.some(chip => chip.kind === 'warn' && chip.text.includes('S03 返工进行中'))).toBe(true);
    expect(overview.topbar.chips.some(chip => chip.text.includes('需求卡 v1.0'))).toBe(true);
    expect(overview.topbar.chips.some(chip => chip.text.includes('基线 B2'))).toBe(true);
    expect(overview.topbar.chips.some(chip => chip.text.includes('round 9 / 8') && chip.text.includes('override'))).toBe(true);

    expect(overview.stageStrip.current).toBe('building');
    expect(overview.stageStrip.nodes.find(node => node.status === 'current')?.state).toBe('building');
    expect(overview.stageStrip.nodes.find(node => node.state === 'confirming')?.status).toBe('done');

    expect(overview.artifacts).toHaveLength(5);
    expect(overview.baselines.current).toBe('B2');
    expect(overview.todos.groups.length).toBeGreaterThanOrEqual(5);
    expect(overview.trace.counts.nodes).toBeGreaterThan(10);
    expect(overview.trace.counts.edges).toBeGreaterThan(15);
    expect(overview.trace.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true);
    expect(overview.stageDetail.entries.some(entry => entry.label === '当前阶段')).toBe(true);
    expect(overview.stageDetail.entries.some(entry => entry.label === '预算' && entry.value.includes('override'))).toBe(true);
  });

  it('返工完成分支：chip 不再显示「返工进行中」；S03 卡切完成态；准出证据词条切 ok；rework 待复查路径停止触发', async () => {
    const fixtureStageEntry = ((WORKITEM as unknown as Record<string, unknown>).stageEntry as Record<string, unknown>).S03 as Record<string, unknown>;
    const doneWorkItem = {
      ...(WORKITEM as unknown as Record<string, unknown>),
      stageEntry: {
        S03: {
          ...fixtureStageEntry,
          exit: { buildResult: 'tsc 0 错误', selftestResult: 'vitest 17 文件 219 用例全绿', exitCheckResult: 'S03-EXIT-CHECK: PASS (5/5)', commit: 'e2eee8300000000000000000000000000000000' },
          reworkPending: {
            ...(fixtureStageEntry.reworkPending as Record<string, unknown>),
            completedAt: '2026-12-26T13:09:00+08:00',
            evidenceStatus: '旧证据 4 件保留 pendingReview 标记；返工已在 e2eee83 上重跑（REQ-013 满足）',
          },
        },
      },
    };
    const storage = new FileStorageAdapter(fixtureRoot);
    const overview = await buildOverview({
      storage,
      workItems: [doneWorkItem as unknown as WorkItem],
      model: loadProcessModel(),
      pendingHumanNodes: [],
      traceLinks: [TRACE_LINK],
      openOpinions: [],
      stateVersion: 8,
    });
    expect(overview.topbar.chips.some(chip => chip.text.includes('S03 返工进行中'))).toBe(false);
    const s03Card = overview.artifacts.find(card => card.stageId === 'S03');
    expect(s03Card?.statusKind).toBe('current');
    expect(s03Card?.status).toContain('返工完成');
    expect(s03Card?.items.some(item => item.code === '准出' && item.name.includes('返工后重跑'))).toBe(true);
    expect(overview.stageDetail.entries.some(entry => entry.label === '准出证据' && entry.kind === 'ok')).toBe(true);
    // 待复查组：evidenceStatus 不含「待复查」→ rework 路径不再触发；磁盘 pendingReview 文件路径仍如实收录。
    const recheck = overview.todos.groups.find(group => group.group === '待复查');
    expect(recheck?.items.some(item => item.id === 'recheck-S03')).toBe(false);
    expect(recheck?.items.some(item => item.id === 'recheck-evidence-S03')).toBe(true);
  });

  it('CR-005 JSON 真源：stageRefs 指向 .json → 读层 blocks 渲染 MD 后解析（与 MD 路径等价）', async () => {
    const { documentFromMarkdown } = await import('../../domain/artifact-document.js');
    const jsonRel = 'artifacts/S01/需求卡-WI-T-v2.0.json';
    const jsonAbs = path.join(fixtureRoot, jsonRel.replace(/\//g, path.sep));
    mkdirSync(path.dirname(jsonAbs), { recursive: true });
    writeFileSync(jsonAbs, JSON.stringify(documentFromMarkdown(REQUIREMENT_MD, {
      artifactId: '需求卡-WI-T', version: 'v2.0', kind: 'minor-revision', stageId: 'S01', workItemId: 'WI-T', frozen: false,
      createdAt: '2026-12-26T16:00:00+08:00', createdBy: 'test-fixture',
    })), 'utf8');
    try {
      const baseWorkItem = WORKITEM as unknown as Record<string, unknown>;
      const jsonWorkItem = {
        ...baseWorkItem,
        stageRefs: {
          ...(baseWorkItem.stageRefs as Record<string, unknown>),
          S01: { ...(baseWorkItem.stageRefs as Record<string, Record<string, unknown>>).S01, requirementCard: jsonRel },
        },
      };
      const storage = new FileStorageAdapter(fixtureRoot);
      const overview = await buildOverview({
        storage, workItems: [jsonWorkItem as unknown as WorkItem], model: loadProcessModel(),
        pendingHumanNodes: [], traceLinks: [TRACE_LINK], openOpinions: [], stateVersion: 9,
      });
      // 解析结果与 MD 路径等价：5 条 REQ 条目；来源标签指向 .json（如实溯源）。
      const s01 = overview.artifacts.find(card => card.stageId === 'S01');
      expect(s01?.items).toHaveLength(5);
      expect(s01?.src).toContain('需求卡-WI-T-v2.0.json');
      expect(s01?.items.some(item => item.code === 'REQ-005')).toBe(true);
    } finally {
      rmSync(jsonAbs, { force: true });
      rmSync(`${jsonAbs}.rev`, { force: true });
    }
  });

  it('空工程（无产物/无基线）不报错：占位如实（REQ-021 未生成/无待办不空白）', async () => {
    const emptyRoot = path.join(repoRoot, '.tmp', `overview-empty-${process.pid}`);
    try {
      mkdirSync(emptyRoot, { recursive: true });
      writeFileSync(path.join(emptyRoot, 'sf.json'), JSON.stringify({ schemaVersion: 1, projectId: 'sf-e', name: '空工程', processModel: 'waterfall-5', mode: 'standard', gatePolicy: 'machine-first', projectRoot: emptyRoot, locale: 'zh', budgetDefaults: {}, riskDefaults: 'L2', workItems: [], createdAt: '2026-12-26T00:00:00+08:00', updatedAt: '2026-12-26T00:00:00+08:00' }), 'utf8');
      const storage = new FileStorageAdapter(emptyRoot);
      const overview = await buildOverview({
        storage, workItems: [], model: loadProcessModel(), pendingHumanNodes: [], traceLinks: [], openOpinions: [], stateVersion: 1,
      });
      expect(overview.initialized).toBe(true);
      expect(overview.artifacts).toHaveLength(5);
      expect(overview.artifacts.every(card => card.statusKind === 'none')).toBe(true);
      expect(overview.baselines.current).toBe('—');
      // 空工程：分组骨架保留（客户端显示「无」占位——SC-016 无待办不空白），条目全空。
      expect(overview.todos.groups.length).toBeGreaterThan(0);
      expect(overview.todos.groups.every(group => group.items.length === 0)).toBe(true);
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  });
});

describe('GET /sf/overview 路由（只读聚合接线）', () => {
  it('返回 200 + 五模块结构；非 owner peer 拒绝在 handleRequest 层（本路由经 buildOverview）', async () => {
    const storage = new FileStorageAdapter(fixtureRoot);
    const fakeRuntime = {
      storage,
      engine: { listWorkItems: () => [WORKITEM as unknown as WorkItem] },
      model: loadProcessModel(),
      traces: { query: async () => [TRACE_LINK] },
      reviews: { listOpinions: async () => [] },
    };
    let captured: { status: number; body: string } | null = null;
    const res: DshWebResponse = {
      statusCode: 200,
      setHeader: () => undefined,
      end: (body?: string) => { captured = { status: res.statusCode, body: body ?? '' }; },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await handleOverviewRoute(fakeRuntime as any, res);
    expect(captured?.status).toBe(200);
    const payload = JSON.parse(captured?.body ?? '{}') as { initialized: boolean; artifacts: unknown[]; trace: { counts: { nodes: number } } };
    expect(payload.initialized).toBe(true);
    expect(payload.artifacts).toHaveLength(5);
    expect(payload.trace.counts.nodes).toBeGreaterThan(10);
  });
});
