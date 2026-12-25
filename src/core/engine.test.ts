/**
 * ProcessEngine 测试（§5 引擎；REQ-016 单写者；SC-008 断点恢复；§5.5 预算/红线；REQ-016 合并硬校验）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProcessEngine } from './engine.js';
import { EventBus } from './events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import type { ProcessModel, StageDef } from './types.js';
import type { StageExecutor } from './stage-executor.js';
import {
  BudgetExceededError, GateFailureError, RedlineError, SfError, SkipForbiddenError, ValidationError,
} from './errors.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-engine-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function miniStage(stageId: string, critical: boolean): StageDef {
  return {
    stageId,
    name: stageId,
    purpose: `${stageId} purpose`,
    inputs: [],
    outputs: [],
    entryCriteria: [],
    exitCriteria: [],
    machineGates: [],
    humanNodes: critical ? [{ node: `${stageId}-confirm`, description: '用户确认', critical: true }] : [],
    executorId: `w5-${stageId.toLowerCase()}`,
    reviewPolicy: { standardSpotCheck: true, rigorousMustReview: true },
  };
}

function miniModel(): ProcessModel {
  return { modelId: 'mini', name: 'mini-model', stages: [miniStage('S01', true), miniStage('S02', false)] };
}

function fakeExecutor(stageId: string, overrides: Partial<{
  inputsComplete: boolean; draftAccepted: boolean; machinePassed: boolean; humanPending: string[];
}> = {}): StageExecutor {
  return {
    stageId,
    collectInputs: () => ({
      complete: overrides.inputsComplete ?? true,
      gaps: overrides.inputsComplete === false ? ['缺少输入'] : [],
      data: {},
    }),
    buildTask: () => ({
      taskId: `task-${stageId}`, stageId, workItemId: 'WI-001',
      instruction: 'do work', constraints: ['REQ-012'], inputs: {},
    }),
    onDraft: () => ({
      accepted: overrides.draftAccepted ?? true,
      artifactRefs: [], traceLinks: [],
      issues: overrides.draftAccepted === false ? ['草稿不合格'] : [],
    }),
    checkExit: () => ({
      machinePassed: overrides.machinePassed ?? true,
      humanPending: overrides.humanPending ?? [],
      issues: overrides.machinePassed === false ? ['机器检查未过'] : [],
    }),
  };
}

async function makeEngine(root: string, options: { executorOverrides?: Parameters<typeof fakeExecutor>[1]; mainBranchCheck?: () => Promise<{ ok: boolean; detail: string }> } = {}): Promise<ProcessEngine> {
  const storage = new FileStorageAdapter(root);
  const engine = new ProcessEngine({
    storage,
    eventBus: new EventBus(),
    mainBranchCheck: options.mainBranchCheck,
    now: () => '2026-12-26T01:00:00.000Z',
  });
  engine.registerModel(miniModel());
  engine.registerExecutor(fakeExecutor('S01', options.executorOverrides));
  engine.registerExecutor(fakeExecutor('S02', options.executorOverrides));
  return engine;
}

describe('工作项与断点恢复（SC-008）', () => {
  it('创建工作项并持久化；新引擎实例从文件恢复状态', async () => {
    const root = makeRoot();
    const engine = await makeEngine(root);
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: ['SC-001'] });
    expect(engine.getWorkItem('WI-001')?.state).toBe('confirming');

    const storage = new FileStorageAdapter(root);
    const engine2 = new ProcessEngine({ storage, now: () => '2026-12-26T01:00:00.000Z' });
    engine2.registerModel(miniModel());
    const count = await engine2.resume();
    expect(count).toBe(1);
    expect(engine2.getWorkItem('WI-001')?.title).toBe('t');
    expect(engine2.getWorkItem('WI-001')?.stageStates.S01).toBe('not-started');
  });

  it('单写者：并发创建串行执行，编号确定不冲突（REQ-016）', async () => {
    const engine = await makeEngine(makeRoot());
    const [a, b] = await Promise.all([
      engine.createWorkItem({ title: 'a', goal: 'g', scope: [], scenarioIds: [] }),
      engine.createWorkItem({ title: 'b', goal: 'g', scope: [], scenarioIds: [] }),
    ]);
    expect([a.workItemId, b.workItemId]).toEqual(['WI-001', 'WI-002']);
  });

  it('模型注册快速失败：重复阶段 id 拒绝（§11.3）', async () => {
    const engine = await makeEngine(makeRoot());
    const duplicate: ProcessModel = { modelId: 'dup', name: 'dup', stages: [miniStage('S01', false), miniStage('S01', false)] };
    expect(() => engine.registerModel(duplicate)).toThrow(ValidationError);
  });

  it('执行器注册快速失败：缺方法拒绝（§5.4 契约）', async () => {
    const engine = await makeEngine(makeRoot());
    const broken = { stageId: 'S03' } as unknown as StageExecutor;
    expect(() => engine.registerExecutor(broken)).toThrow(ValidationError);
  });
});

describe('阶段流转与门禁', () => {
  it('准入：前序未确认不得启动后序阶段', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await expect(engine.startStage('WI-001', 'S02')).rejects.toThrow(SfError);
  });

  it('start→draft→人工决定→exit：人工决定不直接置 confirmed（防门禁绕过），exit 合并判定后 confirmed 并推进工作项', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: ['SC-001'] });
    const started = await engine.startStage('WI-001', 'S01');
    expect(started.task?.stageId).toBe('S01');
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('running');
    expect(engine.getWorkItem('WI-001')?.budgetUsed.rounds).toBe(1);

    await engine.submitDraft('WI-001', 'S01', { requirementCard: { goals: 'g' } });
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('review');

    await engine.recordHumanDecision('WI-001', 'S01', {
      decision: 'confirm', decisionId: 'DE-1', decider: 'user', node: 'S01-confirm', dialogRef: 'conv:1',
    });
    // 关键：人工决定只记录裁决，状态仍为 review——confirmed 必须由 exitStage 门禁判定。
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('review');

    const { gate } = await engine.exitStage('WI-001', 'S01');
    expect(gate.passed).toBe(true);
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('confirmed');
    expect(engine.getWorkItem('WI-001')?.state).toBe('designing');
  });

  it('人工节点未决时 exitStage 拒绝（GateFailureError，列出 pending 节点）', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await engine.startStage('WI-001', 'S01');
    await engine.submitDraft('WI-001', 'S01', {});
    await expect(engine.exitStage('WI-001', 'S01')).rejects.toThrow(GateFailureError);
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('review');
  });

  it('执行器机器检查未过 → exitStage 拒绝', async () => {
    const engine = await makeEngine(makeRoot(), { executorOverrides: { machinePassed: false } });
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await engine.startStage('WI-001', 'S01');
    await engine.submitDraft('WI-001', 'S01', {});
    await engine.recordHumanDecision('WI-001', 'S01', { decision: 'confirm', decisionId: 'DE-1', decider: 'u' });
    await expect(engine.exitStage('WI-001', 'S01')).rejects.toThrow(GateFailureError);
  });

  it('输入缺口如实列明（REQ-018）：collectInputs 不完整 → task=null + gaps', async () => {
    const engine = await makeEngine(makeRoot(), { executorOverrides: { inputsComplete: false } });
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const started = await engine.startStage('WI-001', 'S01');
    expect(started.task).toBeNull();
    expect(started.gaps).toContain('缺少输入');
    expect(engine.getWorkItem('WI-001')?.stageStates.S01).toBe('inputs-ready');
  });

  it('关键人工节点阶段禁止跳过（§4.4）；非关键阶段可跳过并留原因', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await expect(engine.skipStage('WI-001', 'S01', '想跳过')).rejects.toThrow(SkipForbiddenError);
    const skipped = await engine.skipStage('WI-001', 'S02', '本工作项不涉及');
    expect(skipped.stageStates.S02).toBe('skipped');
    expect(skipped.stageRefs.S02?.skipReason).toBe('本工作项不涉及');
  });

  it('未开始阶段的人工决定被拒绝（decision-not-allowed）', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await expect(engine.recordHumanDecision('WI-001', 'S02', { decision: 'confirm', decisionId: 'DE-1', decider: 'u' })).rejects.toThrow(SfError);
  });

  it('redo 回 not-started 并保留历史（§4.4 旧版保留）', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await engine.startStage('WI-001', 'S01');
    const redone = await engine.redoStage('WI-001', 'S01', '方向错误');
    expect(redone.stageStates.S01).toBe('not-started');
    expect(redone.stageRefs.S01?.redoHistory).toHaveLength(1);
  });
});

describe('预算与红线（§5.5/REQ-017）', () => {
  it('超预算：startStage 抛 BudgetExceededError 并审计预算超限', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [], budget: { rounds: 1 } });
    await engine.startStage('WI-001', 'S01');
    await engine.redoStage('WI-001', 'S01', '重做');
    await expect(engine.startStage('WI-001', 'S01')).rejects.toThrow(BudgetExceededError);
    const audit = await engine.storage.readAudit();
    expect(audit.some(event => event.action === 'budget.exceeded')).toBe(true);
  });

  it('红线：报告即暂停，暂停期间阶段操作被拒；人工恢复后继续', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await engine.reportRedline('WI-001', 'delete-real-data', ['process/x 被删']);
    expect(engine.isPausedByRedline).toBe(true);
    await expect(engine.startStage('WI-001', 'S01')).rejects.toThrow(RedlineError);
    await engine.resumeAfterRedline('user', '确认误报');
    expect(engine.isPausedByRedline).toBe(false);
    await engine.startStage('WI-001', 'S01');
  });
});

describe('Run/Evidence 与持续检查（REQ-013/§6.6/REQ-016）', () => {
  it('markEvidenceStale 标记待复查并返回清单；continuousChecks 报告 stale-evidence', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await engine.recordRun('WI-001', 'S01', {
      runId: 'RUN-1', kind: 'test', workItemId: 'WI-001', stageId: 'S01', executor: 'fake',
      inputVersion: 'v0.1', environment: 'node', startedAt: '2026-12-26T00:00:00.000Z', cost: {}, result: 'passed', reportRef: 'r',
    });
    await engine.recordEvidence('WI-001', 'S01', {
      evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001', buildVersion: 'v0.1',
      environment: 'node', actualResult: 'ok', createdAt: '2026-12-26T00:00:00.000Z',
    });
    const marked = await engine.markEvidenceStale('WI-001', 'S01', '代码变化');
    expect(marked).toEqual(['EV-1']);
    const issues = await engine.continuousChecks();
    expect(issues.some(issue => issue.kind === 'stale-evidence' && issue.object.includes('EV-1'))).toBe(true);
  });

  it('门禁绕过检测：confirmed 但无 gate 文件 → gate-bypass', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const workItem = engine.getWorkItem('WI-001');
    if (!workItem) throw new Error('missing workitem');
    workItem.stageStates.S01 = 'confirmed';
    const issues = await engine.continuousChecks();
    expect(issues.some(issue => issue.kind === 'gate-bypass' && issue.object === 'WI-001/S01')).toBe(true);
  });

  it('合并硬校验：无集成回归 Run 拒绝合并（REQ-016）；有 passed test Run 才允许', async () => {
    const engine = await makeEngine(makeRoot(), { mainBranchCheck: async () => ({ ok: true, detail: 'main sha abc123' }) });
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const workItem = engine.getWorkItem('WI-001');
    if (!workItem) throw new Error('missing workitem');
    workItem.state = 'previewing';
    await expect(engine.mergeWorkItem('WI-001', { integrationRegressionRunId: 'RUN-MISSING', operator: 'u' })).rejects.toThrow(ValidationError);
    await engine.recordRun('WI-001', 'S01', {
      runId: 'RUN-REG', kind: 'test', workItemId: 'WI-001', stageId: 'S01', executor: 'fake',
      inputVersion: 'v0.1', environment: 'node', startedAt: '2026-12-26T00:00:00.000Z', cost: {}, result: 'passed', reportRef: 'r',
    });
    const merged = await engine.mergeWorkItem('WI-001', { integrationRegressionRunId: 'RUN-REG', operator: 'u' });
    expect(merged.workItem.state).toBe('merged');
    expect(merged.mainCheck).toBe('main sha abc123');
    expect(merged.workItem.stageRefs.__merge?.integrationRegressionRunId).toBe('RUN-REG');
  });

  it('主分支重查失败 → 合并拒绝（REQ-016）', async () => {
    const engine = await makeEngine(makeRoot(), { mainBranchCheck: async () => ({ ok: false, detail: 'main moved' }) });
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const workItem = engine.getWorkItem('WI-001');
    if (!workItem) throw new Error('missing workitem');
    workItem.state = 'previewing';
    await engine.recordRun('WI-001', 'S01', {
      runId: 'RUN-REG', kind: 'test', workItemId: 'WI-001', stageId: 'S01', executor: 'fake',
      inputVersion: 'v0.1', environment: 'node', startedAt: '2026-12-26T00:00:00.000Z', cost: {}, result: 'passed', reportRef: 'r',
    });
    await expect(engine.mergeWorkItem('WI-001', { integrationRegressionRunId: 'RUN-REG', operator: 'u' })).rejects.toThrow(SfError);
  });

  it('继续修改回流 previewing→building（附录 A）', async () => {
    const engine = await makeEngine(makeRoot());
    await engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const workItem = engine.getWorkItem('WI-001');
    if (!workItem) throw new Error('missing workitem');
    workItem.state = 'previewing';
    const back = await engine.continueModify('WI-001', '用户反馈需修改');
    expect(back.state).toBe('building');
    expect(back.stateNote).toBe('用户反馈需修改');
  });
});