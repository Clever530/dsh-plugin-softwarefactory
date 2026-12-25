/**
 * 门禁评估测试（§6.1；REQ-002/003/013/018；§8.7 豁免）。
 * 核心规则：没有真实 Run 证据的机器项一律 unverified+缺口，绝不默认 passed。
 */
import { describe, expect, it } from 'vitest';
import { evaluateGate, type GateContext } from './gate.js';
import type { Evidence, Run } from './types.js';

function makeRun(overrides: Partial<Run> & { runId: string }): Run {
  return {
    kind: 'test', workItemId: 'WI-001', stageId: 'S04', executor: 'fake',
    inputVersion: 'v0.1', environment: 'node-22', startedAt: '2026-12-26T00:00:00.000Z',
    cost: {}, result: 'passed', reportRef: 'report.md', ...overrides,
  };
}

function makeEvidence(overrides: Partial<Evidence> & { evidenceId: string; runId: string }): Evidence {
  return {
    buildVersion: 'v0.1', environment: 'node-22', actualResult: 'ok',
    createdAt: '2026-12-26T00:00:00.000Z', ...overrides,
  };
}

function makeCtx(overrides: Partial<GateContext> = {}): GateContext {
  return {
    stageId: 'S04',
    workItemId: 'WI-001',
    mode: 'standard',
    now: '2026-12-26T01:00:00.000Z',
    items: [{ id: 's04-unit', kind: 'test', description: '单元' }],
    humanNodes: [],
    runs: [],
    buildVersion: 'v0.1',
    evidenceByRun: new Map(),
    scenarioIds: ['SC-001'],
    humanDecisions: [],
    ...overrides,
  };
}

describe('机器门禁默认判定（REQ-003/013/018）', () => {
  it('无真实 Run → unverified + 缺口（绝不默认 passed）', async () => {
    const evaluation = await evaluateGate(makeCtx());
    expect(evaluation.items[0]?.status).toBe('unverified');
    expect(evaluation.items[0]?.gap).toContain('REQ-003');
    expect(evaluation.passed).toBe(false);
  });

  it('有绑定当前构建版本的 passed Run → passed', async () => {
    const evaluation = await evaluateGate(makeCtx({
      runs: [makeRun({ runId: 'RUN-1' })],
      evidenceByRun: new Map([['RUN-1', []]]),
    }));
    expect(evaluation.items[0]?.status).toBe('passed');
    expect(evaluation.passed).toBe(true);
  });

  it('Run 绑定旧构建版本 → unverified（证据须绑定构建版本）', async () => {
    const evaluation = await evaluateGate(makeCtx({
      runs: [makeRun({ runId: 'RUN-1', inputVersion: 'v0.0' })],
    }));
    expect(evaluation.items[0]?.status).toBe('unverified');
  });

  it('Run passed 但证据待复查 → unverified（不得沿用旧通过标记，REQ-013）', async () => {
    const evaluation = await evaluateGate(makeCtx({
      runs: [makeRun({ runId: 'RUN-1' })],
      evidenceByRun: new Map([['RUN-1', [{ evidenceId: 'EV-1', pendingReview: true }]]]),
    }));
    expect(evaluation.items[0]?.status).toBe('unverified');
    expect(evaluation.items[0]?.gap).toContain('REQ-013');
  });

  it('failed Run 不算通过证据', async () => {
    const evaluation = await evaluateGate(makeCtx({
      runs: [makeRun({ runId: 'RUN-1', result: 'failed' })],
    }));
    expect(evaluation.items[0]?.status).toBe('unverified');
  });

  it('build 类门禁只认 build Run（kind 不匹配即缺口）', async () => {
    const evaluation = await evaluateGate(makeCtx({
      items: [{ id: 's03-build', kind: 'build', description: '构建' }],
      runs: [makeRun({ runId: 'RUN-1', kind: 'test' })],
    }));
    expect(evaluation.items[0]?.status).toBe('unverified');
  });
});

describe('注入判定器（真实检查接线）', () => {
  it('按 gate id 注入的判定器优先于默认判定', async () => {
    const evaluation = await evaluateGate(makeCtx({
      itemEvaluators: new Map([['s04-unit', () => ({ status: 'passed', evidenceRefs: ['check.log'] })]]),
    }));
    expect(evaluation.items[0]?.status).toBe('passed');
    expect(evaluation.items[0]?.evidenceRefs).toEqual(['check.log']);
  });

  it('注入判定器返回 failed → 门禁不通过', async () => {
    const evaluation = await evaluateGate(makeCtx({
      itemEvaluators: new Map([['s04-unit', () => ({ status: 'failed', gap: '要素不齐' })]]),
    }));
    expect(evaluation.items[0]?.status).toBe('failed');
    expect(evaluation.passed).toBe(false);
  });
});

describe('人工豁免（§8.7）', () => {
  it('豁免有效期内 → waived；记录接受人/原因/期限', async () => {
    const evaluation = await evaluateGate(makeCtx({
      waivers: new Map([['s04-unit', { acceptedBy: 'user', reason: '环境缺失，接受风险', validUntil: '2027-01-01T00:00:00.000Z' }]]),
    }));
    expect(evaluation.items[0]?.status).toBe('waived');
    expect(evaluation.items[0]?.waiver?.acceptedBy).toBe('user');
    expect(evaluation.passed).toBe(true);
  });

  it('豁免过期 → 恢复原测试状态（unverified）+ 过期说明', async () => {
    const evaluation = await evaluateGate(makeCtx({
      now: '2026-12-26T01:00:00.000Z',
      waivers: new Map([['s04-unit', { acceptedBy: 'user', reason: 'x', validUntil: '2026-01-01T00:00:00.000Z' }]]),
    }));
    expect(evaluation.items[0]?.status).toBe('unverified');
    expect(evaluation.items[0]?.waiverExpired).toBe(true);
    expect(evaluation.items[0]?.gap).toContain('waiver expired');
    expect(evaluation.passed).toBe(false);
  });
});

describe('人工节点（§4.4/§6.1）', () => {
  it('无决定 → pending；门禁不通过', async () => {
    const evaluation = await evaluateGate(makeCtx({
      stageId: 'S01',
      humanNodes: [{ node: 'confirm-requirements', description: '需求确认', critical: true }],
    }));
    expect(evaluation.humanNodes[0]?.status).toBe('pending');
    expect(evaluation.passed).toBe(false);
  });

  it('有决定 → satisfied', async () => {
    const evaluation = await evaluateGate(makeCtx({
      stageId: 'S01',
      humanNodes: [{ node: 'confirm-requirements', description: '需求确认', critical: true }],
      humanDecisions: [{ node: 'confirm-requirements', decisionId: 'DE-1' }],
      // 机器项以注入判定器置为 passed（隔离人工节点语义）。
      itemEvaluators: new Map([['s04-unit', () => ({ status: 'passed' })]]),
    }));
    expect(evaluation.humanNodes[0]?.status).toBe('satisfied');
    expect(evaluation.humanNodes[0]?.satisfiedBy).toBe('DE-1');
    expect(evaluation.passed).toBe(true);
  });

  it('模式未启用的节点不阻塞（exploration 下 rigorous 专属节点缺席）', async () => {
    const evaluation = await evaluateGate(makeCtx({
      mode: 'exploration',
      humanNodes: [{ node: 'rigorous-review', description: '严谨模式评审', modes: ['rigorous'] }],
      itemEvaluators: new Map([['s04-unit', () => ({ status: 'passed' })]]),
    }));
    expect(evaluation.humanNodes[0]?.enabled).toBe(false);
    expect(evaluation.humanNodes[0]?.status).toBe('satisfied');
    expect(evaluation.passed).toBe(true);
  });

  it('关键人工节点阶段尝试跳过 → skipped-forbidden（§4.4）', async () => {
    const evaluation = await evaluateGate(makeCtx({
      stageId: 'S05',
      criticalStages: ['S05'],
      skipAttempted: true,
      humanNodes: [{ node: 'acceptance-decision', description: '验收决定', critical: true }],
    }));
    expect(evaluation.humanNodes[0]?.status).toBe('skipped-forbidden');
    expect(evaluation.passed).toBe(false);
  });
});
