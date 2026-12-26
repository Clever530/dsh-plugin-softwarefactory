/**
 * 执行器契约测试（§5.4；S01~S05 后处理硬校验；REQ-011/012/013/017/018/020 约束落地）。
 * 使用真实 waterfall-5 模型 + 临时存储 + 真实 services（ArtifactService/模板渲染/五态端口）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { ArtifactService } from '../domain/artifact-service.js';
import { computeScenarioVerdict } from '../domain/five-state.js';
import { loadProcessModel } from '../templates/index.js';
import { renderTemplate } from '../templates/index.js';
import type { StageServices, SfStageContext } from '../core/stage-executor.js';
import type { WorkItem } from '../core/types.js';
import { DialogueKit } from './dialogue-kit.js';
import { createWaterfall5Executors, S01RequirementsExecutor, S02DesignExecutor, S03BuildExecutor, S04TestExecutor, S05AcceptanceExecutor } from './index.js';
import { extractReqIds } from './s02-design.js';

const NOW = '2026-12-26T01:00:00.000Z';
const model = loadProcessModel();
const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-exec-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function makeWorkItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    workItemId: 'WI-001', title: '测试工作项', goal: 'g', scope: [], invariants: [], startVersion: null,
    scenarioIds: ['SC-001', 'SC-002'], riskLevel: 'L2', budget: { rounds: 8 },
    budgetUsed: { rounds: 0, minutes: 0, tokens: null },
    state: 'confirming', stageStates: {}, stageRefs: {}, createdAt: NOW, updatedAt: NOW, ...overrides,
  };
}

function makeCtx(root: string, stageId: string, overrides: {
  workItem?: Partial<WorkItem>;
  redlinePaused?: boolean;
  budgetExceeded?: boolean;
} = {}): SfStageContext {
  const storage = new FileStorageAdapter(root);
  const bus = new EventBus();
  const artifacts = new ArtifactService(storage, bus, { now: () => NOW });
  const stage = model.stages.find(candidate => candidate.stageId === stageId);
  if (!stage) throw new Error(`stage missing: ${stageId}`);
  const services: StageServices = {
    renderTemplate: (templateId, values) => renderTemplate(templateId, values),
    saveArtifact: (input) => artifacts.createVersion(input),
    addTraceLink: async () => undefined,
    readArtifact: async (artifactId, version) => {
      if (version === 'latest') {
        const latest = await artifacts.latestVersion(artifactId);
        return latest === null ? null : artifacts.readVersion(artifactId, latest);
      }
      return artifacts.readVersion(artifactId, version);
    },
    stageDataDir: (workItemId, sid) => `process/stages/${workItemId}-${sid}`,
    computeVerdict: (input) => computeScenarioVerdict(input.scenario, input.runs, input.evidence, {
      buildVersion: input.buildVersion, environment: input.environment, now: input.now,
      expectationMatch: input.expectationMatch, staticCheckOnly: input.staticCheckOnly, waiver: input.waiver,
    }),
  };
  return {
    workItemId: 'WI-001',
    stageId,
    model,
    stage,
    mode: 'standard',
    workItem: makeWorkItem(overrides.workItem),
    now: () => NOW,
    storage,
    eventBus: bus,
    services,
    redline: { isPaused: overrides.redlinePaused ?? false, report: () => undefined },
    budget: {
      status: () => overrides.budgetExceeded
        ? { within: false, exceededBy: ['rounds 9/8'], options: ['continue-with-more-budget', 'reduce-scope', 'human-takeover', 'abandon'] }
        : { within: true, exceededBy: [], options: [] },
      remaining: () => ({ rounds: 8 }),
    },
  };
}

describe('注册表（§11.3）', () => {
  it('五执行器齐备：stageId S01~S05、registryId w5-s01~w5-s05', () => {
    const executors = createWaterfall5Executors();
    expect(executors.map(executor => executor.stageId)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05']);
    expect(executors.map(executor => executor.registryId)).toEqual(['w5-s01', 'w5-s02', 'w5-s03', 'w5-s04', 'w5-s05']);
  });
});

describe('S01 需求执行器', () => {
  it('onDraft：场景字段不齐 → 拒绝并列出缺口', async () => {
    const executor = new S01RequirementsExecutor();
    const ctx = makeCtx(makeRoot(), 'S01');
    const result = await executor.onDraft(ctx, {
      requirementCard: {
        title: 't', goals: 'g', boundaries: 'b', invariants: 'i', decisions: [], defaults: 'd',
        scenarios: [{ scenarioId: 'SC-001', precondition: 'p' }],
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('action');
    expect(result.issues.join(';')).toContain('SC-001');
  });

  it('onDraft：未决「需要决定」项阻塞（§4.3-S01 清零或显式挂起）', async () => {
    const executor = new S01RequirementsExecutor();
    const ctx = makeCtx(makeRoot(), 'S01');
    const result = await executor.onDraft(ctx, {
      requirementCard: {
        title: 't', goals: 'g', boundaries: 'b', invariants: 'i',
        decisions: [{ item: 'd1', status: 'open' }], defaults: 'd',
        scenarios: [{ scenarioId: 'SC-001', precondition: 'p', action: 'a', expected: 'e', verifyMethod: 'v' }],
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('需要决定');
  });

  it('onDraft：齐备 → 落盘 v0.1 + 追溯登记（requirement-to-scenario）', async () => {
    const root = makeRoot();
    const executor = new S01RequirementsExecutor();
    const ctx = makeCtx(root, 'S01');
    const links: Array<{ from: string; to: string; kind: string }> = [];
    ctx.services.addTraceLink = async (link) => { links.push(link as never); };
    const result = await executor.onDraft(ctx, {
      requirementCard: {
        title: 't', goals: 'g', boundaries: 'b', invariants: 'i',
        decisions: [{ item: 'd1', status: 'decided' }], defaults: 'd',
        scenarios: [
          { scenarioId: 'SC-001', precondition: 'p', action: 'a', expected: 'e', verifyMethod: 'v' },
          { scenarioId: 'SC-002', precondition: 'p', action: 'a', expected: 'e', verifyMethod: 'v' },
        ],
      },
    } as never);
    expect(result.accepted).toBe(true);
    expect(result.artifactRefs[0]).toContain('requirement-card-WI-001@v0.1');
    expect(links).toHaveLength(2);
    expect(links.every(link => link.kind === 'requirement-to-scenario')).toBe(true);
    const content = await ctx.services.readArtifact('requirement-card-WI-001', 'v0.1');
    expect(content).toContain('v0.1');
  });

  it('checkExit：要素不齐套 → machinePassed=false + 缺口；要素齐备但无人工决定 → humanPending', async () => {
    const root = makeRoot();
    const executor = new S01RequirementsExecutor();
    const ctx = makeCtx(root, 'S01');
    const empty = await executor.checkExit(ctx);
    expect(empty.machinePassed).toBe(false);
    expect(empty.humanPending).toEqual(['confirm-requirements']);

    const kit = new DialogueKit(ctx.storage);
    await kit.addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-2', kind: 'constraint', text: '约束', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-3', kind: 'decision', text: '决定', source: { dialogRef: 'conv:1' }, status: 'decided' },
    ]);
    const complete = await executor.checkExit(ctx);
    expect(complete.machinePassed).toBe(true);
    expect(complete.humanPending).toEqual(['confirm-requirements']);

    const decided = makeCtx(root, 'S01', { workItem: { stageRefs: { S01: { decisions: [{ decision: 'confirm', decisionId: 'DE-1', decider: 'user', node: 'confirm-requirements' }] } } } });
    const afterDecision = await executor.checkExit(decided);
    expect(afterDecision.humanPending).toEqual([]);
  });
});

describe('S02 设计执行器', () => {
  it('onDraft：检查单未覆盖全部场景 → 拒绝（G1，期望集派生自 workitem.scenarioIds）', async () => {
    const executor = new S02DesignExecutor();
    const ctx = makeCtx(makeRoot(), 'S02');
    const result = await executor.onDraft(ctx, {
      design: {
        content: '# 设计\n覆盖 REQ-001',
        checklist: [{ rcId: 'RC-001', corresponds: ['SC-001'], item: 'i', verify: 'v' }],
        exclusions: '范围外：x',
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('SC-002');
    expect(result.issues.join(';')).toContain('G1');
  });

  it('onDraft：覆盖齐备+排除清单 → 落盘并登记追溯', async () => {
    const root = makeRoot();
    const executor = new S02DesignExecutor();
    const ctx = makeCtx(root, 'S02');
    const result = await executor.onDraft(ctx, {
      design: {
        content: '# 设计\nREQ-001 落点',
        checklist: [
          { rcId: 'RC-001', corresponds: ['SC-001', 'REQ-001'], item: 'i1', verify: 'v1' },
          { rcId: 'RC-002', corresponds: ['SC-002', 'REQ-001'], item: 'i2', verify: 'v2' },
        ],
        exclusions: '范围外：不做移动端',
      },
    } as never);
    expect(result.accepted).toBe(true);
    expect(result.artifactRefs[0]).toContain('design-spec-WI-001@v0.1');
  });

  it('onDraft：缺排除清单 → 拒绝（REQ-010 范围受控）', async () => {
    const executor = new S02DesignExecutor();
    const ctx = makeCtx(makeRoot(), 'S02');
    const result = await executor.onDraft(ctx, {
      design: {
        content: '# 设计',
        checklist: [
          { rcId: 'RC-001', corresponds: ['SC-001'], item: 'i1', verify: 'v1' },
          { rcId: 'RC-002', corresponds: ['SC-002'], item: 'i2', verify: 'v2' },
        ],
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('排除清单');
  });

  it('extractReqIds 从内容派生 REQ 期望集', () => {
    expect(extractReqIds('覆盖 REQ-001 与 REQ-012，另见 req-003（小写不算）')).toEqual(['REQ-001', 'REQ-012']);
  });
});

describe('S03 代码执行器（REQ-011/REQ-017）', () => {
  it('buildTask：硬约束含隔离工作区/红线即停/禁止假证据；交接包含预算剩余', () => {
    const executor = new S03BuildExecutor();
    const ctx = makeCtx(makeRoot(), 'S03');
    const task = executor.buildTask(ctx, { complete: true, gaps: [], data: {} });
    const constraints = task.constraints.join('\n');
    expect(constraints).toContain('REQ-011');
    expect(constraints).toContain('REQ-017');
    expect(constraints).toContain('REQ-013');
    expect(task.handover?.budgetRemaining.rounds).toBe(8);
    expect(task.instruction).toContain('worktree');
  });

  it('checkExit：红线暂停 → machinePassed=false（准出冻结，REQ-017）', async () => {
    const executor = new S03BuildExecutor();
    const ctx = makeCtx(makeRoot(), 'S03', { redlinePaused: true });
    const result = await executor.checkExit(ctx);
    expect(result.machinePassed).toBe(false);
    expect(result.issues.join(';')).toContain('红线');
  });

  it('checkExit：超预算 → 列出人工接管选项（§5.5）', async () => {
    const executor = new S03BuildExecutor();
    const ctx = makeCtx(makeRoot(), 'S03', { budgetExceeded: true });
    const result = await executor.checkExit(ctx);
    expect(result.issues.join(';')).toContain('human-takeover');
  });

  it('onDraft：候选版本+工作区登记 → 追溯 design-to-code', async () => {
    const root = makeRoot();
    const executor = new S03BuildExecutor();
    const ctx = makeCtx(root, 'S03');
    const result = await executor.onDraft(ctx, {
      build: { candidateVersion: 'v0.1', worktree: { branch: 'wi-001-s03', path: '/tmp/wt' } },
    } as never);
    expect(result.accepted).toBe(true);
    expect(ctx.workItem.stageRefs.S03?.candidateVersion).toBe('v0.1');
    expect(ctx.workItem.stageRefs.S03?.worktreeBranch).toBe('wi-001-s03');
  });

  it('collectInputs：S02 未确认 → 缺口如实列明', async () => {
    const executor = new S03BuildExecutor();
    const ctx = makeCtx(makeRoot(), 'S03');
    const inputs = await executor.collectInputs(ctx);
    expect(inputs.complete).toBe(false);
    expect(inputs.gaps.join(';')).toContain('S02');
  });
});

describe('S04 测试执行器（REQ-003/013/018）', () => {
  it('onDraft：passed 无 Run 绑定 → 拒绝（禁止假证据）', async () => {
    const executor = new S04TestExecutor();
    const ctx = makeCtx(makeRoot(), 'S04');
    const result = await executor.onDraft(ctx, {
      test: {
        report: {
          buildVersion: 'v0.1',
          verdicts: [
            { scenarioId: 'SC-001', verdict: 'passed' },
            { scenarioId: 'SC-002', verdict: 'unverified', gap: '缺移动端环境' },
          ],
        },
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('REQ-013');
  });

  it('onDraft：unverified 无缺口 → 拒绝（REQ-018 如实标记）', async () => {
    const executor = new S04TestExecutor();
    const ctx = makeCtx(makeRoot(), 'S04');
    const result = await executor.onDraft(ctx, {
      test: {
        report: {
          buildVersion: 'v0.1',
          verdicts: [
            { scenarioId: 'SC-001', verdict: 'passed', runRefs: ['RUN-1'] },
            { scenarioId: 'SC-002', verdict: 'unverified' },
          ],
        },
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('REQ-018');
  });

  it('onDraft：场景缺判定 → 拒绝', async () => {
    const executor = new S04TestExecutor();
    const ctx = makeCtx(makeRoot(), 'S04');
    const result = await executor.onDraft(ctx, {
      test: {
        report: {
          buildVersion: 'v0.1',
          verdicts: [{ scenarioId: 'SC-001', verdict: 'passed', runRefs: ['RUN-1'] }],
        },
      },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('SC-002');
  });

  it('onDraft：诚实报告（passed 绑 Run + unverified 带缺口）→ 落盘五态报告', async () => {
    const root = makeRoot();
    const executor = new S04TestExecutor();
    const ctx = makeCtx(root, 'S04', { workItem: { stageRefs: { S03: { candidateVersion: 'v0.1' } } } });
    const result = await executor.onDraft(ctx, {
      test: {
        report: {
          buildVersion: 'v0.1',
          environment: 'node-22',
          verdicts: [
            { scenarioId: 'SC-001', verdict: 'passed', runRefs: ['RUN-1'], evidenceRefs: ['EV-1'] },
            { scenarioId: 'SC-002', verdict: 'unverified', gap: '缺移动端环境' },
          ],
          runs: [{ runId: 'RUN-1', kind: 'test', result: 'passed', startedAt: NOW }],
          evidence: [{ evidenceId: 'EV-1', scenarioId: 'SC-001', buildVersion: 'v0.1', actualResult: 'ok' }],
        },
      },
    } as never);
    expect(result.accepted).toBe(true);
    const content = await ctx.services.readArtifact('test-report-WI-001', 'v0.1');
    expect(content).toContain('SC-001');
    expect(content).toContain('缺移动端环境');
  });
});

describe('S05 验收执行器（REQ-014/016）', () => {
  it('onDraft：accept 缺集成回归 Run → 拒绝（REQ-016）', async () => {
    const executor = new S05AcceptanceExecutor();
    const ctx = makeCtx(makeRoot(), 'S05');
    const result = await executor.onDraft(ctx, {
      acceptance: { decision: 'accept', previewId: 'PV-001' },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('REQ-016');
  });

  it('onDraft：continue/abandon 缺原因 → 拒绝（审计与追溯）', async () => {
    const executor = new S05AcceptanceExecutor();
    const ctx = makeCtx(makeRoot(), 'S05');
    const result = await executor.onDraft(ctx, {
      acceptance: { decision: 'continue', previewId: 'PV-001' },
    } as never);
    expect(result.accepted).toBe(false);
    expect(result.issues.join(';')).toContain('原因');
  });

  it('onDraft：accept 齐备 → 落盘验收记录', async () => {
    const root = makeRoot();
    const executor = new S05AcceptanceExecutor();
    const ctx = makeCtx(root, 'S05');
    const result = await executor.onDraft(ctx, {
      acceptance: { decision: 'accept', previewId: 'PV-001', integrationRegressionRunId: 'RUN-REG', reason: '试用满意' },
    } as never);
    expect(result.accepted).toBe(true);
    expect(result.artifactRefs[0]).toContain('acceptance-record-WI-001@v0.1');
  });

  it('checkExit：无人工验收决定 → humanPending（关键节点）', async () => {
    const executor = new S05AcceptanceExecutor();
    const ctx = makeCtx(makeRoot(), 'S05');
    const result = await executor.checkExit(ctx);
    expect(result.humanPending).toEqual(['acceptance-decision']);
  });
});

describe('CR-004 资料白名单注入（REQ-036/设计 §3.7：buildTask 按步骤注入白名单构造 AgentTask）', () => {
  const cases = [
    { stage: 'S01', executor: new S01RequirementsExecutor(), step: 'requirement-gen', whitelist: ['initial-chat'] },
    { stage: 'S02', executor: new S02DesignExecutor(), step: 'design-gen', whitelist: ['initial-chat', 'requirement'] },
    { stage: 'S03', executor: new S03BuildExecutor(), step: 'code-gen', whitelist: ['initial-chat', 'design'] },
    { stage: 'S04', executor: new S04TestExecutor(), step: 'test-gen', whitelist: ['initial-chat', 'requirement', 'design'] },
    { stage: 'S05', executor: new S05AcceptanceExecutor(), step: 'acceptance', whitelist: ['initial-chat', 'preview', 'feedback'] },
  ];
  it.each(cases)('$stage buildTask 注入 materials 白名单（$step）', ({ stage, executor, step, whitelist }) => {
    const ctx = makeCtx(makeRoot(), stage);
    const task = executor.buildTask(ctx, { complete: true, gaps: [], data: {} });
    const materials = task.inputs.materials as { step?: string; stage?: string; whitelist?: string[] } | null;
    expect(materials?.step).toBe(step);
    expect(materials?.stage).toBe(stage);
    expect(materials?.whitelist).toEqual(whitelist);
  });
});