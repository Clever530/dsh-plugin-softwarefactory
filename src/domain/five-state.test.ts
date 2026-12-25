/**
 * 五态诚实标记测试（§8.7；SC-005/RC-012/REQ-003/013/018）。
 * 核心：测试状态依据实际运行记录计算；静态推演只能给 static-pass；旧证据待复查不得沿用；豁免保留原状态。
 */
import { describe, expect, it } from 'vitest';
import { buildTestReport, computeScenarioVerdict } from './five-state.js';
import type { AcceptanceScenario, Evidence, Run } from '../core/types.js';

function scenario(overrides: Partial<AcceptanceScenario> = {}): AcceptanceScenario {
  return {
    scenarioId: 'SC-001', workItemId: 'WI-001', precondition: 'p', action: 'a',
    expected: 'e', verifyMethod: 'v', confirmedVersion: 'v1.0', frozen: true, ...overrides,
  };
}

function run(overrides: Partial<Run> & { runId: string }): Run {
  return {
    kind: 'test', workItemId: 'WI-001', stageId: 'S04', executor: 'fake',
    inputVersion: 'v0.1', environment: 'node', startedAt: '2026-12-26T00:00:00.000Z',
    cost: {}, result: 'passed', reportRef: 'r', ...overrides,
  };
}

function evidence(overrides: Partial<Evidence> & { evidenceId: string; runId: string }): Evidence {
  return {
    buildVersion: 'v0.1', environment: 'node', actualResult: 'ok',
    createdAt: '2026-12-26T00:00:00.000Z', ...overrides,
  };
}

const baseCtx = { buildVersion: 'v0.1', environment: 'node', now: '2026-12-26T01:00:00.000Z' };

describe('computeScenarioVerdict（SC-005）', () => {
  it('无 Run 绑定 → unverified + 缺口清单（不显示为 passed，REQ-003/018）', () => {
    const verdict = computeScenarioVerdict(scenario(), [], [], baseCtx);
    expect(verdict.verdict).toBe('unverified');
    expect(verdict.gap).toContain('REQ-003');
  });

  it('Run 绑定场景+构建版本且 passed → passed', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001' })],
      baseCtx,
    );
    expect(verdict.verdict).toBe('passed');
    expect(verdict.runRefs).toEqual(['RUN-1']);
    expect(verdict.evidenceRefs).toEqual(['EV-1']);
  });

  it('failed Run → failed（保留复现信息）', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1', result: 'failed' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001' })],
      baseCtx,
    );
    expect(verdict.verdict).toBe('failed');
    expect(verdict.gap).toContain('RUN-1');
  });

  it('静态检查只能给 static-pass，不得给 passed（RC-012）', () => {
    const verdict = computeScenarioVerdict(scenario(), [], [], { ...baseCtx, staticCheckOnly: true });
    expect(verdict.verdict).toBe('static-pass');
    expect(verdict.gap).toContain('static');
  });

  it('旧证据待复查 → unverified，不得沿用旧通过标记（REQ-013）', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001', pendingReview: true })],
      baseCtx,
    );
    expect(verdict.verdict).toBe('unverified');
    expect(verdict.gap).toContain('REQ-013');
  });

  it('证据绑定旧构建版本 → 不参与判定（构建版本绑定）', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001', buildVersion: 'v0.0' })],
      baseCtx,
    );
    expect(verdict.verdict).toBe('unverified');
  });

  it('配置了预期比对器且断言不满足 → unverified（不冒充 passed）', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001' })],
      { ...baseCtx, expectationMatch: () => false },
    );
    expect(verdict.verdict).toBe('unverified');
    expect(verdict.gap).toContain('expectation');
  });
});

describe('人工豁免（§8.7：保留原测试状态）', () => {
  it('豁免有效 → waived 且 originalVerdict 保留原状态', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [run({ runId: 'RUN-1', result: 'failed' })],
      [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001' })],
      { ...baseCtx, waiver: { acceptedBy: 'user', reason: '接受风险', validUntil: '2027-01-01T00:00:00.000Z' } },
    );
    expect(verdict.verdict).toBe('waived');
    expect(verdict.originalVerdict).toBe('failed');
    expect(verdict.waiver?.acceptedBy).toBe('user');
  });

  it('豁免过期 → 恢复原测试状态', () => {
    const verdict = computeScenarioVerdict(
      scenario(),
      [],
      [],
      { ...baseCtx, waiver: { acceptedBy: 'user', reason: 'x', validUntil: '2026-01-01T00:00:00.000Z' } },
    );
    expect(verdict.verdict).toBe('unverified');
    expect(verdict.gap).toContain('waiver expired');
  });
});

describe('buildTestReport（诚实汇总）', () => {
  it('五态计数与缺口/待复查清单', () => {
    const scenarios = [scenario(), scenario({ scenarioId: 'SC-002' })];
    const verdicts = [
      computeScenarioVerdict(scenarios[0] as AcceptanceScenario, [run({ runId: 'RUN-1' })], [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001' })], baseCtx),
      computeScenarioVerdict(scenarios[1] as AcceptanceScenario, [], [], baseCtx),
    ];
    const report = buildTestReport({
      workItemId: 'WI-001', buildVersion: 'v0.1', environment: 'node', now: baseCtx.now,
      scenarios, runs: [run({ runId: 'RUN-1' })], evidence: [evidence({ evidenceId: 'EV-1', runId: 'RUN-1', scenarioId: 'SC-001', pendingReview: false })],
      verdicts,
    });
    expect(report.counts.passed).toBe(1);
    expect(report.counts.unverified).toBe(1);
    // passed（未配置比对器）与 unverified 均带说明性 gap → 2 条。
    expect(report.gaps.length).toBe(2);
    expect(report.verdicts).toHaveLength(2);
  });
});
