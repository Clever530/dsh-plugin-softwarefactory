/**
 * sf-domain · 五态诚实标记与测试报告（§8.7；REQ-003/012/013；RC-005/RC-012）。
 * 规则：测试状态依据实际运行记录计算；AI 可总结结果，不得以静态推演冒充执行；
 * 代码或环境变化后旧证据待复查，不得沿用旧通过标记；人工豁免保留原测试状态。
 */
import type {
  AcceptanceScenario, Evidence, FiveStateVerdict, Run, Waiver,
} from '../core/types.js';

export interface ScenarioVerdict {
  scenarioId: string;
  verdict: FiveStateVerdict;
  /** unverified/failed 时的缺口或失败说明。 */
  gap?: string;
  evidenceRefs: string[];
  runRefs: string[];
  /** 人工豁免时保留的原测试状态（§8.7）。 */
  originalVerdict?: FiveStateVerdict;
  waiver?: Waiver;
}

export interface VerdictContext {
  buildVersion: string;
  environment: string;
  now: string;
  /** 预期结果比对器（verifyMethod 落地）；缺省时以「Run 通过+证据在案」为准并标注。 */
  expectationMatch?: (evidence: Evidence, scenario: AcceptanceScenario) => boolean;
  /** 仅静态分析（lint/类型）——只能给 static-pass，不得给 passed（RC-012）。 */
  staticCheckOnly?: boolean;
  waiver?: Waiver;
}

function boundEvidence(scenario: AcceptanceScenario, runs: Run[], evidence: Evidence[], ctx: VerdictContext): {
  runs: Run[]; evidence: Evidence[]; stale: Evidence[];
} {
  const runById = new Map(runs.map(run => [run.runId, run]));
  const matched = evidence.filter(item => item.scenarioId === scenario.scenarioId && item.buildVersion === ctx.buildVersion);
  const boundRuns: Run[] = [];
  const stale: Evidence[] = [];
  for (const item of matched) {
    const run = runById.get(item.runId);
    if (run) boundRuns.push(run);
    if (item.pendingReview) stale.push(item);
  }
  return { runs: boundRuns, evidence: matched, stale };
}

export function computeScenarioVerdict(
  scenario: AcceptanceScenario,
  runs: Run[],
  evidence: Evidence[],
  ctx: VerdictContext,
): ScenarioVerdict {
  const bound = boundEvidence(scenario, runs, evidence, ctx);
  const runRefs = bound.runs.map(run => run.runId);
  const evidenceRefs = bound.evidence.map(item => item.evidenceId);
  const base: ScenarioVerdict = {
    scenarioId: scenario.scenarioId,
    verdict: 'unverified',
    evidenceRefs,
    runRefs,
  };
  // 豁免（§8.7）：记录接受风险的人/原因/期限，保留原测试状态。
  const waiver = ctx.waiver;
  const waiverValid = waiver !== undefined && waiver.validUntil > ctx.now;
  if (waiver !== undefined && !waiverValid) {
    base.gap = `waiver expired at ${waiver.validUntil}`;
  }
  if (ctx.staticCheckOnly) {
    base.verdict = 'static-pass';
    base.gap = base.gap ?? 'static analysis only; runtime behavior still unverified (§8.7)';
    if (waiverValid && waiver) {
      base.originalVerdict = base.verdict;
      base.verdict = 'waived';
      base.waiver = waiver;
    }
    return base;
  }
  if (bound.stale.length > 0) {
    base.verdict = 'unverified';
    base.gap = `evidence pending re-review, old pass marks must not be reused (REQ-013): ${bound.stale.map(item => item.evidenceId).join(', ')}`;
    if (waiverValid && waiver) {
      base.originalVerdict = base.verdict;
      base.verdict = 'waived';
      base.waiver = waiver;
    }
    return base;
  }
  const passedRuns = bound.runs.filter(run => run.result === 'passed');
  const failedRuns = bound.runs.filter(run => run.result === 'failed');
  if (failedRuns.length > 0 && passedRuns.length === 0) {
    base.verdict = 'failed';
    base.gap = `run(s) failed, logs preserved: ${failedRuns.map(run => run.runId).join(', ')}`;
    if (waiverValid && waiver) {
      base.originalVerdict = base.verdict;
      base.verdict = 'waived';
      base.waiver = waiver;
    }
    return base;
  }
  if (passedRuns.length === 0) {
    base.verdict = 'unverified';
    base.gap = base.gap ?? `no real run bound to scenario ${scenario.scenarioId} on build ${ctx.buildVersion} (REQ-003/018)`;
    if (waiverValid && waiver) {
      base.originalVerdict = base.verdict;
      base.verdict = 'waived';
      base.waiver = waiver;
    }
    return base;
  }
  // Run 通过：有比对器则须断言满足；缺省比对器下如实标注「未配置预期比对」。
  if (ctx.expectationMatch) {
    const matched = bound.evidence.some(item => ctx.expectationMatch?.(item, scenario));
    base.verdict = matched ? 'passed' : 'unverified';
    if (!matched) base.gap = 'run passed but expectation match not satisfied (assertions not observable)';
  } else {
    base.verdict = 'passed';
    base.gap = 'passed via run record; expectation matcher not configured (note for review)';
  }
  if (waiverValid && waiver && base.verdict !== 'passed') {
    base.originalVerdict = base.verdict;
    base.verdict = 'waived';
    base.waiver = waiver;
  }
  return base;
}

export interface TestReport {
  workItemId: string;
  buildVersion: string;
  environment: string;
  generatedAt: string;
  verdicts: ScenarioVerdict[];
  /** 五态计数（诚实汇总）。 */
  counts: Record<FiveStateVerdict, number>;
  gaps: string[];
  staleEvidenceIds: string[];
}

export function buildTestReport(input: {
  workItemId: string;
  buildVersion: string;
  environment: string;
  now: string;
  scenarios: AcceptanceScenario[];
  runs: Run[];
  evidence: Evidence[];
  verdicts: ScenarioVerdict[];
}): TestReport {
  const counts: Record<FiveStateVerdict, number> = { passed: 0, failed: 0, unverified: 0, 'static-pass': 0, waived: 0 };
  for (const verdict of input.verdicts) counts[verdict.verdict] += 1;
  return {
    workItemId: input.workItemId,
    buildVersion: input.buildVersion,
    environment: input.environment,
    generatedAt: input.now,
    verdicts: input.verdicts,
    counts,
    gaps: input.verdicts.map(verdict => verdict.gap).filter((gap): gap is string => Boolean(gap)),
    staleEvidenceIds: input.evidence.filter(item => item.pendingReview).map(item => item.evidenceId),
  };
}