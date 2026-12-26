/**
 * sf-executors-w5 · S04 测试执行器（大纲 §4.3-S04/§5.4）。
 * BuildRunner 分层管线（静态/lint→单元→集成→验收场景冒烟）→Run/Evidence 落盘→五态判定（REQ-003/013）。
 * 缺环境如实「未验证」+缺口；冻结场景不得擅改（REQ-012）；旧证据待复查不得沿用。
 */
import type { AgentTask, Evidence, FiveStateVerdict, JsonValue, Run } from '../core/types.js';
import { materialTaskInputs } from '../core/material-matrix.js';
import type { ExitCheckResult, InputPackage, PostProcessResult, SfStageContext, StageExecutor } from '../core/stage-executor.js';

interface VerdictDraft {
  scenarioId?: string;
  verdict?: FiveStateVerdict;
  gap?: string;
  runRefs?: string[];
  evidenceRefs?: string[];
}

interface TestDraft {
  report?: {
    buildVersion?: string;
    environment?: string;
    verdicts?: VerdictDraft[];
    runs?: Array<Record<string, JsonValue>>;
    evidence?: Array<Record<string, JsonValue>>;
    waivers?: Array<Record<string, JsonValue>>;
  };
  author?: string;
  dialogRef?: string;
  kind?: 'draft' | 'confirm';
}

export class S04TestExecutor implements StageExecutor {
  readonly stageId = 'S04';
  readonly registryId = 'w5-s04';

  async collectInputs(ctx: SfStageContext): Promise<InputPackage> {
    const gaps: string[] = [];
    const s03State = ctx.workItem.stageStates.S03;
    if (s03State !== 'confirmed' && s03State !== 'baselined' && s03State !== 'merged') {
      gaps.push(`S03 未机器准出（实际 ${s03State ?? 'not-started'}；准出条件：S03 机器准出）`);
    }
    if (ctx.workItem.scenarioIds.length === 0) gaps.push('验收场景编号为空（无法派生验证期望集）');
    const candidate = ctx.workItem.stageRefs.S03?.candidateVersion;
    if (!candidate) gaps.push('候选版本未登记（S03 onDraft 未完成）');
    return {
      complete: gaps.length === 0,
      gaps,
      data: {
        scenarioIds: ctx.workItem.scenarioIds as unknown as JsonValue,
        candidateVersion: (candidate ?? null) as JsonValue,
      },
    };
  }

  buildTask(ctx: SfStageContext, inputs: InputPackage): AgentTask {
    return {
      taskId: `task-${ctx.workItemId}-S04`,
      stageId: 'S04',
      workItemId: ctx.workItemId,
      instruction: [
        '执行分层验证管线（BuildRunner 真实执行）：静态/lint → 单元 → 集成/接口 → 验收场景冒烟。',
        '每个场景产出 Run 与 Evidence（独立对象，绑定场景编号/构建版本/环境，§9.1/§9.3）。',
        '五态诚实标记：已通过/失败/未验证/静态分析通过/人工豁免（§8.7）；缺环境如实标记未验证并列明缺口。',
        '失败→证据保留→预算内修复→复测（SC-004）；冻结场景版本 diff 必须为空（REQ-012）。',
      ].join('\n'),
      constraints: [
        'REQ-003：构建、测试必须真实运行；禁止以静态推演伪造证据',
        'REQ-013：测试状态依据实际运行记录计算；代码或环境变化后旧证据标记待复查，不得沿用旧通过标记',
        'REQ-012：不得自行放宽验收条件；场景冻结版本不可改',
        'REQ-018：缺环境如实标记未验证+缺口清单，不静默跳过',
      ],
      // CR-004/REQ-036：按步骤注入资料白名单（设计 §3.7；适配层据此过滤会话上下文与产物引用）。
      inputs: { ...inputs.data, materials: materialTaskInputs(ctx.stageId) ?? null },
      budgetRemaining: ctx.budget.remaining(),
    };
  }

  async onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> {
    const test = draft.test as TestDraft | undefined;
    const issues: string[] = [];
    if (!test?.report) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['draft.test.report 缺失'] };
    }
    const report = test.report;
    const verdicts = report.verdicts ?? [];
    // 每个场景必须有判定；passed 必须绑定真实 Run（禁止假证据，RC-012）。
    const seen = new Set<string>();
    for (const verdict of verdicts) {
      if (!verdict.scenarioId) {
        issues.push('存在无 scenarioId 的判定');
        continue;
      }
      seen.add(verdict.scenarioId);
      if (verdict.verdict === 'passed' && (verdict.runRefs?.length ?? 0) === 0) {
        issues.push(`场景 ${verdict.scenarioId} 标记 passed 但无 Run 绑定（REQ-013 禁止假证据）`);
      }
      if (verdict.verdict === 'unverified' && !verdict.gap) {
        issues.push(`场景 ${verdict.scenarioId} 标记 unverified 但缺口清单为空（REQ-018）`);
      }
    }
    for (const scenarioId of ctx.workItem.scenarioIds) {
      if (!seen.has(scenarioId)) issues.push(`场景 ${scenarioId} 缺少判定`);
    }
    if (!report.buildVersion) issues.push('报告缺少 buildVersion（证据须绑定构建版本）');
    if (issues.length > 0) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues };
    }
    const content = ctx.services.renderTemplate('test-report', {
      workItemId: ctx.workItemId,
      version: 'current',
      title: `测试记录 ${ctx.workItemId}`,
      processModel: ctx.model.modelId,
      buildVersion: report.buildVersion as string,
      environment: report.environment ?? 'unknown',
      pipeline: '静态/lint → 单元 → 集成/接口 → 验收场景冒烟（BuildRunner 真实执行）',
      verdicts: verdicts.map(verdict =>
        `| ${verdict.scenarioId} | ${verdict.verdict} | ${verdict.gap ?? '-'} | ${(verdict.runRefs ?? []).join(', ') || '-'} | ${(verdict.evidenceRefs ?? []).join(', ') || '-'} |`).join('\n'),
      runs: (report.runs ?? []).map(run => `| ${String(run.runId ?? '')} | ${String(run.kind ?? '')} | ${String(run.result ?? '')} | ${String(run.startedAt ?? '')} |`).join('\n') || '| - | - | - | - |',
      evidence: (report.evidence ?? []).map(item => `| ${String(item.evidenceId ?? '')} | ${String(item.scenarioId ?? '-')} | ${String(item.buildVersion ?? '')} | ${String(item.actualResult ?? '').slice(0, 60)} | ${item.pendingReview ? '是' : '否'} |`).join('\n') || '| - | - | - | - | - |',
      gaps: verdicts.filter(verdict => verdict.gap).map(verdict => `- ${verdict.scenarioId}: ${verdict.gap}`).join('\n') || '（无）',
      waivers: (report.waivers ?? []).map(waiver => `- ${JSON.stringify(waiver)}`).join('\n') || '（无）',
      staleEvidence: (report.evidence ?? []).filter(item => item.pendingReview).map(item => `- ${String(item.evidenceId ?? '')}`).join('\n') || '（无）',
      reviewSummary: '待人工复核（摘要+差异，§4.2）',
    });
    const artifact = await ctx.services.saveArtifact({
      artifactId: `test-report-${ctx.workItemId}`,
      stageId: 'S04',
      workItemId: ctx.workItemId,
      content,
      kind: test.kind === 'confirm' ? 'confirm' : 'draft',
      author: test.author ?? 'agent(s04-stage-executor)',
      dialogRef: test.dialogRef,
    });
    // 追溯登记：代码→测试、测试→证据。
    const candidateRef = `candidate-code@${String(ctx.workItem.stageRefs.S03?.candidateVersion ?? 'unknown')}`;
    const traceLinks = [
      { from: candidateRef, to: `${artifact.artifactId}@${artifact.version}`, kind: 'code-to-test' as const, dialogRef: test.dialogRef },
      ...(report.evidence ?? []).map(item => ({
        from: `${artifact.artifactId}@${artifact.version}`,
        to: String(item.evidenceId ?? ''),
        kind: 'test-to-evidence' as const,
        dialogRef: test.dialogRef,
      })),
    ];
    for (const link of traceLinks) await ctx.services.addTraceLink(link);
    return {
      accepted: true,
      artifactRefs: [`${artifact.artifactId}@${artifact.version}`],
      traceLinks,
      issues: [],
    };
  }

  async checkExit(ctx: SfStageContext): Promise<ExitCheckResult> {
    const issues: string[] = [];
    // 从阶段数据归集 Run/Evidence，按五态复算（不信任草稿自报）。
    const base = `process/stages/${ctx.workItemId}-S04`;
    const runs: Run[] = [];
    const evidence: Evidence[] = [];
    for (const name of await ctx.storage.listDir(`${base}/runs`)) {
      const loaded = await ctx.storage.readJson<Run>(`${base}/runs/${name}`);
      if (loaded) runs.push(loaded.data);
    }
    for (const name of await ctx.storage.listDir(`${base}/evidence`)) {
      const loaded = await ctx.storage.readJson<Evidence>(`${base}/evidence/${name}`);
      if (loaded) evidence.push(loaded.data);
    }
    const buildVersion = String(ctx.workItem.stageRefs.S03?.candidateVersion ?? 'unbound');
    let failedCount = 0;
    let unverifiedWithoutGap = 0;
    for (const scenarioId of ctx.workItem.scenarioIds) {
      const scenario = {
        scenarioId,
        workItemId: ctx.workItemId,
        precondition: '', action: '', expected: '', verifyMethod: '',
        confirmedVersion: 'frozen', frozen: true,
      };
      const verdict = ctx.services.computeVerdict({
        scenario,
        runs,
        evidence,
        buildVersion,
        environment: 's04-checkexit',
        now: ctx.now(),
      });
      if (verdict.verdict === 'failed') failedCount += 1;
      if (verdict.verdict === 'unverified' && !verdict.gap) unverifiedWithoutGap += 1;
      if (verdict.verdict === 'failed') issues.push(`场景 ${scenarioId} 失败（证据保留，预算内修复后复测）`);
    }
    const stale = evidence.filter(item => item.pendingReview);
    if (stale.length > 0) {
      issues.push(`待复查证据未清零（REQ-013，不得沿用旧通过标记）：${stale.map(item => item.evidenceId).join(', ')}`);
    }
    if (unverifiedWithoutGap > 0) issues.push(`${unverifiedWithoutGap} 条 unverified 判定缺缺口清单（REQ-018）`);
    // 机器准出：无失败；unverified 须显式标记+缺口（人工复核摘要，SC-005）。
    const machinePassed = failedCount === 0 && unverifiedWithoutGap === 0 && issues.every(issue => issue.startsWith('待复查') === false);
    const decisions = (ctx.workItem.stageRefs.S04?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const humanNodeRequired = ctx.stage.humanNodes.some(node => !node.modes || node.modes.includes(ctx.mode));
    const confirmed = decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
    const humanPending = humanNodeRequired && !confirmed ? ['test-review'] : [];
    return { machinePassed, humanPending, issues };
  }
}
