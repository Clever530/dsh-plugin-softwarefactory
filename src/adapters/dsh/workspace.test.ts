/**
 * CR-004 工作区派生测试（设计 §3.7；REQ-026/034/035/036；预览 v0.2）。
 * buildWorkspaceData 生命周期派生 + computeDisplayOrder 显示顺序 + computeActiveDomains 变更域。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorageAdapter } from '../../storage/file-storage.js';
import type { WorkItem } from '../../core/types.js';
import { buildWorkspaceData, computeActiveDomains, computeDisplayOrder, deriveDomainsFromTargets, type WorkspaceModule } from './workspace.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-workspace-derive-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

/** 最小工作项夹具（stageStates/stageRefs 按需覆盖）。 */
function workItem(overrides: Partial<{ stageStates: WorkItem['stageStates']; current: string | null }> = {}): WorkItem {
  return {
    workItemId: 'WI-T',
    title: '夹具',
    state: 'in-progress',
    stageStates: { S01: 'not-started', S02: 'not-started', S03: 'not-started', S04: 'not-started', S05: 'not-started' },
    stageRefs: { __current: overrides.current ?? 'S01' },
    ...overrides,
  } as unknown as WorkItem;
}

/** 产物文件（artifacts/<stage>/<keyword>-x.json 即视为已生成）。 */
function putArtifact(root: string, stage: string, name: string): void {
  const dir = path.join(root, 'artifacts', stage);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), JSON.stringify({ schemaVersion: 1 }));
}

async function build(root: string, overrides: Parameters<typeof workItem>[0] = {}, changes: Array<{ crId: string; title: string; status: string; riskLevel: string; domains?: string[] }> = []) {
  const storage = new FileStorageAdapter(root);
  return buildWorkspaceData({ storage, workItems: [workItem(overrides)], projects: [], changes, stateVersion: 1 });
}

describe('buildWorkspaceData 生命周期派生（设计 §3.7）', () => {
  it('初始态（S01 当前、无产物）：需求可见、后续步骤隐藏、变更恒显；序=[requirement, change]', async () => {
    const root = makeRoot();
    const data = await build(root);
    const byId = Object.fromEntries(data.modules.map(m => [m.id, m]));
    expect(byId.requirement?.visible).toBe(true);
    expect(byId.design?.visible).toBe(false);
    expect(byId.code?.visible).toBe(false);
    expect(byId.test?.visible).toBe(false);
    expect(byId.acceptance?.visible).toBe(false);
    expect(byId.change?.visible).toBe(true);
    expect(data.order).toEqual(['requirement', 'change']);
  });

  it('WI-001 态（S01/S02 confirmed、S03 running、产物齐）：序=[code, requirement, design, change]（当前置顶+完成流程序+变更恒显）', async () => {
    const root = makeRoot();
    putArtifact(root, 'S01', '需求卡-WI-T-v1.0.json');
    putArtifact(root, 'S02', '设计说明-WI-T-v1.0.json');
    const data = await build(root, {
      stageStates: { S01: 'confirmed', S02: 'confirmed', S03: 'running', S04: 'not-started', S05: 'not-started' } as WorkItem['stageStates'],
      current: 'S03',
    });
    expect(data.order).toEqual(['code', 'requirement', 'design', 'change']);
    const byId = Object.fromEntries(data.modules.map(m => [m.id, m]));
    // 需求：产物已生成+设计已开始 → 生成入口消失（gone）。
    expect(byId.requirement?.state).toBe('gone');
    expect(byId.requirement?.actions.find(a => a.id === 'req-modify')?.enabled).toBe(false);
    // 代码：S03 running → pending；卡片可见（上一步设计已生成）。
    // 用户规则 2026-12-29：设计修改=设计已生成且代码未生成 → 出现（取代旧「代码已开始即消失」）。
    expect(byId.code?.state).toBe('pending');
    expect(byId.code?.visible).toBe(true);
    expect(byId.design?.actions.find(a => a.id === 'design-modify')?.enabled).toBe(true);
    // 测试/验收未进行 → 隐藏。
    expect(byId.test?.visible).toBe(false);
    expect(byId.acceptance?.visible).toBe(false);
  });

  it('代码生成后：code ok、test 窗口开放（代码生成后至验收前）、acceptance 可见（S04 当前）', async () => {
    const root = makeRoot();
    putArtifact(root, 'S01', '需求卡-WI-T-v1.0.json');
    putArtifact(root, 'S02', '设计说明-WI-T-v1.0.json');
    const data = await build(root, {
      stageStates: { S01: 'confirmed', S02: 'confirmed', S03: 'confirmed', S04: 'running', S05: 'not-started' } as WorkItem['stageStates'],
      current: 'S04',
    });
    const byId = Object.fromEntries(data.modules.map(m => [m.id, m]));
    expect(byId.code?.state).toBe('ok');
    expect(byId.code?.actions.find(a => a.id === 'code-modify')?.enabled).toBe(true);
    expect(byId.test?.visible).toBe(true);
    expect(byId.test?.actions.find(a => a.id === 'test-cases-generate')?.enabled).toBe(true);
    // 验收未进行（S05 未开始、当前 S04）→ 隐藏（REQ-034）。
    expect(byId.acceptance?.visible).toBe(false);
    // 当前 S04 置顶，完成 1-3 按流程序，变更最后。
    expect(data.order).toEqual(['test', 'requirement', 'design', 'code', 'change']);
  });

  it('约定兼容（2026-12-30 用户 bug 报告：依然不一致）：S02 英文执行器 id（design-spec-*）同样视为已生成', async () => {
    const root = makeRoot();
    putArtifact(root, 'S01', '需求卡-WI-T-v1.0.json');
    putArtifact(root, 'S02', 'design-spec-WI-T-v0.1.json');
    const data = await build(root, { current: 'S02' });
    const byId = Object.fromEntries(data.modules.map(m => [m.id, m]));
    // 设计视为已生成：生成设计消失、查看/修改出现；需求修改消失（下一步已生成）。
    expect(byId.design?.actions.find(a => a.id === 'design-generate')?.enabled).toBe(false);
    expect(byId.design?.actions.find(a => a.id === 'design-view')?.enabled).toBe(true);
    expect(byId.design?.actions.find(a => a.id === 'design-modify')?.enabled).toBe(true);
    expect(byId.requirement?.actions.find(a => a.id === 'req-modify')?.enabled).toBe(false);
  });

  it('资料权限矩阵：六步骤+初始聊天总则（REQ-036/Q9）', async () => {
    const root = makeRoot();
    const data = await build(root);
    expect(data.materialMatrix).toHaveLength(6);
    const testGen = data.materialMatrix.find(m => m.step === 'test-gen');
    expect(testGen?.whitelist).toEqual(['initial-chat', 'requirement', 'design']);
    const change = data.materialMatrix.find(m => m.step === 'change');
    expect(change?.whitelist).toEqual(['initial-chat', 'cr', 'baseline', 'history']);
    for (const entry of data.materialMatrix) expect(entry.whitelist[0]).toBe('initial-chat');
  });
});

describe('computeActiveDomains / computeDisplayOrder（REQ-035 变更域排序）', () => {
  it('computeActiveDomains：active CR 并集；closed/rejected/cancelled 不参与', () => {
    expect(computeActiveDomains([
      { crId: 'CR-1', status: 'executing', domains: ['requirement', 'design'] },
      { crId: 'CR-2', status: 'analyzing', domains: ['code'] },
      { crId: 'CR-3', status: 'closed', domains: ['test'] },
      { crId: 'CR-4', status: 'rejected', domains: ['acceptance'] },
      { crId: 'CR-5', status: 'cancelled' },
    ])).toEqual(['requirement', 'design', 'code']);
  });

  it('变更态排序：需求+设计变更 → 1)-2)-3)；代码变更 → 3)-1)-2)（其余原序、变更恒最后）', () => {
    const modules: WorkspaceModule[] = (['requirement', 'design', 'code', 'test', 'acceptance'] as const).map(id => ({
      id, label: id, visible: true, state: 'ok', actions: [],
    })).concat([{ id: 'change', label: 'change', visible: true, state: 'ok', actions: [] }]);
    // 无变更域：当前 code 置顶 + 完成流程序 + 变更最后。
    expect(computeDisplayOrder(modules as WorkspaceModule[], 'code', [])).toEqual(['code', 'requirement', 'design', 'test', 'acceptance', 'change']);
    // 需求+设计变更：涉及域置顶（域间流程序），其余原序。
    expect(computeDisplayOrder(modules as WorkspaceModule[], 'code', ['requirement', 'design'])).toEqual(['requirement', 'design', 'code', 'test', 'acceptance', 'change']);
    // 代码变更：3)-1)-2)...
    expect(computeDisplayOrder(modules as WorkspaceModule[], 'code', ['code'])).toEqual(['code', 'requirement', 'design', 'test', 'acceptance', 'change']);
  });

  it('隐藏模块不入显示序（未进行步骤隐藏——REQ-034）', () => {
    const modules: WorkspaceModule[] = [
      { id: 'requirement', label: 'r', visible: true, state: 'ok', actions: [] },
      { id: 'design', label: 'd', visible: false, state: 'none', actions: [] },
      { id: 'code', label: 'c', visible: true, state: 'pending', actions: [] },
      { id: 'change', label: 'ch', visible: true, state: 'ok', actions: [] },
    ];
    expect(computeDisplayOrder(modules, 'code', [])).toEqual(['code', 'requirement', 'change']);
  });
});

describe('deriveDomainsFromTargets（变更域自动识别——用户指令 2026-12-26：读取变更单自动识别，无需人工勾选）', () => {
  it('CR-005 富记录 targets（产物+代码）→ requirement/design/code 并集按流程序', () => {
    expect(deriveDomainsFromTargets([
      { type: 'artifact', id: '需求卡-WI-001', version: 'v1.4' },
      { type: 'artifact', id: '验收场景-WI-001', version: 'v1.4' },
      { type: 'artifact', id: '设计说明-WI-001', version: 'v1.2' },
      { type: 'code', id: 'sf-domain/ArtifactService + sf-adapters-dsh 读层 + 迁移脚本' },
    ])).toEqual(['requirement', 'design', 'code']);
  });
  it('字符串目标（产物名前缀）与阶段目标映射', () => {
    expect(deriveDomainsFromTargets(['需求卡-WI-001', '测试记录-WI-001'])).toEqual(['requirement', 'test']);
    expect(deriveDomainsFromTargets([{ type: 'stage', id: 'S04' }])).toEqual(['test']);
    expect(deriveDomainsFromTargets(['验收记录-WI-001'])).toEqual(['acceptance']);
    expect(deriveDomainsFromTargets(['src/core/engine.ts'])).toEqual(['code']);
  });
  it('无目标/未知目标 → 空（显式 domains 优先由读取层保证）', () => {
    expect(deriveDomainsFromTargets(undefined)).toEqual([]);
    expect(deriveDomainsFromTargets(['unknown-target'])).toEqual([]);
    expect(deriveDomainsFromTargets([])).toEqual([]);
  });
});
