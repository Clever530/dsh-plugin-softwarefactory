/**
 * sf-executors-w5 · S03 代码生成/实现执行器（大纲 §4.3-S03/§5.4）。
 * GitService 建 worktree（REQ-011）→编码→BuildRunner 构建/自测→失败喂回修复（预算内）→红线即停升级。
 * 开发环内为候选版本，不冻结基线（基线在工作项验收合并后冻结，§8.4）。
 */
import type { AgentTask, JsonValue } from '../core/types.js';
import { materialTaskInputs } from '../core/material-matrix.js';
import type { ExitCheckResult, InputPackage, PostProcessResult, SfStageContext, StageExecutor } from '../core/stage-executor.js';
import type { HandoverPackage } from '../core/types.js';

interface BuildDraft {
  candidateVersion?: string;
  worktree?: { branch?: string; path?: string };
  runRefs?: string[];
  fixRounds?: number;
  author?: string;
  dialogRef?: string;
}

export class S03BuildExecutor implements StageExecutor {
  readonly stageId = 'S03';
  readonly registryId = 'w5-s03';

  async collectInputs(ctx: SfStageContext): Promise<InputPackage> {
    const gaps: string[] = [];
    const s02Decisions = (ctx.workItem.stageRefs.S02?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const confirmed = s02Decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
    if (!confirmed) gaps.push('S02 设计未经确认（准出条件：设计已确认）');
    const design = await ctx.services.readArtifact(`design-spec-${ctx.workItemId}`, 'latest');
    if (design === null) gaps.push(`设计说明缺失：design-spec-${ctx.workItemId}`);
    if (ctx.redline.isPaused) gaps.push('红线暂停中：须先人工处置（REQ-017）');
    const budget = ctx.budget.status();
    if (!budget.within) gaps.push(`预算超限：${budget.exceededBy.join('; ')}（选项：${budget.options.join(' / ')}）`);
    return {
      complete: gaps.length === 0,
      gaps,
      data: { designSpec: (design ?? '') as JsonValue },
    };
  }

  buildTask(ctx: SfStageContext, inputs: InputPackage): AgentTask {
    const handover: HandoverPackage = {
      goal: ctx.workItem.goal,
      authorization: `${ctx.workItem.riskLevel}（确认目标与验收条件后自动开发测试，§2.4）`,
      completed: Object.entries(ctx.workItem.stageStates)
        .filter(([, state]) => state === 'confirmed' || state === 'baselined' || state === 'merged')
        .map(([stageId]) => `${stageId} 已确认`),
      failedAttempts: [],
      gaps: inputs.gaps,
      nextSteps: [
        '在隔离工作区实现设计（git worktree/分支，不污染主分支与用户未提交内容，REQ-011）',
        '构建与自测（BuildRunner 真实执行）',
        '失败将报错喂回修复（预算内，§5.5）',
      ],
      budgetRemaining: ctx.budget.remaining(),
    };
    return {
      taskId: `task-${ctx.workItemId}-S03`,
      stageId: 'S03',
      workItemId: ctx.workItemId,
      instruction: [
        '按设计说明在隔离工作区实现代码：',
        `1) 创建隔离工作区（GitService：worktree add <branch>，REQ-011——不污染主分支与用户未提交内容）；`,
        '2) 按设计实现（模块依赖方向合规，§11.2）；',
        '3) 构建与自测（BuildRunner 真实执行，Run/Evidence 落盘）；',
        '4) 失败→报错喂回修复（预算内）；红线（越权/删真实数据/扩大权限/目标冲突/持续失败）→立即暂停升级人工（REQ-017）。',
      ].join('\n'),
      constraints: [
        'REQ-011：隔离工作区不污染主分支与用户未提交内容',
        '候选版本不冻结基线（§8.4 基线冻结点后移至验收合并）',
        'REQ-012：不得为通过测试而放宽验收条件',
        'REQ-013：禁止假证据；构建/自测结论须绑定真实 Run',
        '红线即停升级（REQ-017）；超预算暂停并给出选项（§5.5）',
      ],
      // CR-004/REQ-036：按步骤注入资料白名单（设计 §3.7；适配层据此过滤会话上下文与产物引用）。
      inputs: { ...inputs.data, materials: materialTaskInputs(ctx.stageId) ?? null },
      handover,
      budgetRemaining: ctx.budget.remaining(),
    };
  }

  async onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> {
    const build = draft.build as BuildDraft | undefined;
    if (!build) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['draft.build 缺失'] };
    }
    const issues: string[] = [];
    if (!build.candidateVersion) issues.push('draft.build.candidateVersion 缺失（候选版本标识）');
    if (!build.worktree?.branch || !build.worktree?.path) issues.push('draft.build.worktree 缺失（隔离工作区分支/路径，REQ-011）');
    if (ctx.redline.isPaused) issues.push('红线暂停中，草稿不接受（REQ-017）');
    if (issues.length > 0) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues };
    }
    // 经上方硬校验后 worktree 必存在（分支/路径齐备，REQ-011）。
    const worktree = build.worktree;
    if (!worktree?.branch || !worktree.path) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['worktree 校验失败（不可达）'] };
    }
    // 追溯登记：设计→候选代码（design-to-code）。
    const candidateRef = `candidate-code@${build.candidateVersion}`;
    await ctx.services.addTraceLink({
      from: `design-spec-${ctx.workItemId}`,
      to: candidateRef,
      kind: 'design-to-code',
      dialogRef: build.dialogRef,
    });
    const refs = (ctx.workItem.stageRefs.S03 ??= {});
    refs.candidateVersion = build.candidateVersion as JsonValue;
    refs.worktreeBranch = worktree.branch as JsonValue;
    refs.worktreePath = worktree.path as JsonValue;
    refs.buildVersion = build.candidateVersion as JsonValue;
    return {
      accepted: true,
      artifactRefs: [candidateRef],
      traceLinks: [{ from: `design-spec-${ctx.workItemId}`, to: candidateRef, kind: 'design-to-code', dialogRef: build.dialogRef }],
      issues: [],
    };
  }

  async checkExit(ctx: SfStageContext): Promise<ExitCheckResult> {
    const issues: string[] = [];
    if (ctx.redline.isPaused) {
      issues.push('红线暂停中：准出冻结，升级人工（REQ-017）');
    }
    // 构建/自测门禁由引擎按 Run 证据评估（s03-build/s03-selftest 默认判定器）；
    // s03-no-redline 自定义判定器由运行时注入（红线记录检查）。
    const budget = ctx.budget.status();
    if (!budget.within) {
      issues.push(`预算超限：${budget.exceededBy.join('; ')}——人工接管选项：${budget.options.join(' / ')}`);
    }
    const refs = ctx.workItem.stageRefs.S03 ?? {};
    if (!refs.candidateVersion) issues.push('候选版本未登记（onDraft 未完成）');
    return {
      machinePassed: issues.length === 0 && !ctx.redline.isPaused,
      humanPending: [],
      issues,
    };
  }
}