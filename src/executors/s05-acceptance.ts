/**
 * sf-executors-w5 · S05 验收执行器（大纲 §4.3-S05/§5.4）。
 * PreviewRuntime 体验版本→试用反馈一键回流→接受（冲突检查+集成回归+合并）/放弃（清理）/发布（单独授权）。
 * 试用/认可/合并/发布四个独立动作（REQ-014）；体验版变更走 PreviewChange 流程（REQ-020）。
 */
import type { AgentTask, JsonValue, Run } from '../core/types.js';
import { materialTaskInputs } from '../core/material-matrix.js';
import type { ExitCheckResult, InputPackage, PostProcessResult, SfStageContext, StageExecutor } from '../core/stage-executor.js';
import type { HandoverPackage } from '../core/types.js';

type AcceptanceDecisionKind = 'accept' | 'continue' | 'abandon';

interface AcceptanceDraft {
  decision?: AcceptanceDecisionKind;
  previewId?: string;
  integrationRegressionRunId?: string;
  reason?: string;
  author?: string;
  dialogRef?: string;
}

export class S05AcceptanceExecutor implements StageExecutor {
  readonly stageId = 'S05';
  readonly registryId = 'w5-s05';

  async collectInputs(ctx: SfStageContext): Promise<InputPackage> {
    const gaps: string[] = [];
    const s04State = ctx.workItem.stageStates.S04;
    if (s04State !== 'confirmed' && s04State !== 'baselined' && s04State !== 'merged') {
      gaps.push(`S04 未准出（实际 ${s04State ?? 'not-started'}；准出条件：S04 准出）`);
    }
    const previewId = ctx.workItem.stageRefs.__preview?.previewId;
    if (!previewId) gaps.push('体验版本未创建（PreviewRuntime：入口/有效期/已知限制/新旧对比）');
    return {
      complete: gaps.length === 0,
      gaps,
      data: { previewId: (previewId ?? null) as JsonValue },
    };
  }

  buildTask(ctx: SfStageContext, inputs: InputPackage): AgentTask {
    const handover: HandoverPackage = {
      goal: ctx.workItem.goal,
      authorization: '体验即评审（REQ-004）；试用/认可/合并/发布四动作独立（REQ-014）',
      completed: Object.entries(ctx.workItem.stageStates)
        .filter(([, state]) => state === 'confirmed' || state === 'baselined' || state === 'merged')
        .map(([stageId]) => `${stageId} 已确认/准出`),
      failedAttempts: [],
      gaps: inputs.gaps,
      nextSteps: [
        '生成体验版本（入口=DSH 面板，Q5；构建标识/有效期/已知限制/新旧对比）',
        '用户试用；反馈一键回流关联工作项与场景',
        '接受：冲突检查+集成回归+合并（不自动触发正式发布）',
        '继续修改：反馈回流 S03；放弃：清理且原版本不受影响',
      ],
      budgetRemaining: ctx.budget.remaining(),
    };
    return {
      taskId: `task-${ctx.workItemId}-S05`,
      stageId: 'S05',
      workItemId: ctx.workItemId,
      instruction: [
        '产出体验版本并引导用户试用：入口/有效期/已知限制/新旧对比（PreviewRuntime）。',
        '试用反馈一键回流（关联工作项与验收场景，保留上一版供比较）。',
        '用户决定：接受（合并前集成回归，REQ-016）/继续修改（回流 S03）/放弃（清理，原版本不受影响）。',
        '正式发布须单独授权（REQ-014）；体验版变更走 PreviewChange 流程（REQ-020）。',
      ].join('\n'),
      constraints: [
        'REQ-014：试用/认可/合并/发布是四个独立动作；合并不自动触发正式发布',
        'REQ-016：合并前重查主分支变化并执行集成回归',
        'REQ-020：体验版变更生成 PreviewChange；触及验收场景/边界升级 CR；替换试用中版本须用户知悉',
        '放弃不影响原版本；关键人工节点默认禁止跳过（§4.4）',
      ],
      // CR-004/REQ-036：按步骤注入资料白名单（设计 §3.7；适配层据此过滤会话上下文与产物引用）。
      inputs: { ...inputs.data, materials: materialTaskInputs(ctx.stageId) ?? null },
      handover,
      budgetRemaining: ctx.budget.remaining(),
    };
  }

  async onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> {
    const acceptance = draft.acceptance as AcceptanceDraft | undefined;
    const issues: string[] = [];
    if (!acceptance?.decision) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['draft.acceptance.decision 缺失（accept/continue/abandon）'] };
    }
    if (!['accept', 'continue', 'abandon'].includes(acceptance.decision)) {
      issues.push(`decision 非法：${acceptance.decision}`);
    }
    if (acceptance.decision === 'accept' && !acceptance.integrationRegressionRunId) {
      issues.push('接受合并必须携带集成回归 Run 标识（REQ-016）');
    }
    if (acceptance.decision !== 'accept' && !acceptance.reason) {
      issues.push('continue/abandon 必须记录原因（审计与追溯）');
    }
    if (issues.length > 0) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues };
    }
    const content = ctx.services.renderTemplate('acceptance-record', {
      workItemId: ctx.workItemId,
      version: 'current',
      title: `验收记录 ${ctx.workItemId}`,
      processModel: ctx.model.modelId,
      previewId: acceptance.previewId ?? '-',
      buildId: String(ctx.workItem.stageRefs.__preview?.buildId ?? '-'),
      versionStatus: acceptance.decision === 'accept' ? '接受（合并入主分支；正式发布另行授权）' : acceptance.decision === 'continue' ? '继续修改（回流 S03）' : '放弃（清理；原版本不受影响）',
      previewInfo: `入口=DSH 面板（Q5）；有效期与已知限制见 Preview 记录 ${acceptance.previewId ?? '-'}`,
      scenarioRuns: `场景：${ctx.workItem.scenarioIds.join(', ') || '-'}`,
      feedback: '见 Preview.feedbackIds 与评审队列（preview-feedback 类型）',
      previewChanges: '见 Preview.changes（PreviewChange：旧→新构建/触发源/差异/操作者/知悉，REQ-020）',
      decision: `${acceptance.decision}${acceptance.reason ? `：${acceptance.reason}` : ''}${acceptance.integrationRegressionRunId ? `；集成回归=${acceptance.integrationRegressionRunId}` : ''}`,
      releaseAuthorization: acceptance.decision === 'accept' ? '合并不自动触发正式发布；正式发布须单独授权记录（REQ-014）' : '（未触发发布）',
    });
    const artifact = await ctx.services.saveArtifact({
      artifactId: `acceptance-record-${ctx.workItemId}`,
      stageId: 'S05',
      workItemId: ctx.workItemId,
      content,
      kind: 'draft',
      author: acceptance.author ?? 'agent(s05-stage-executor)',
      dialogRef: acceptance.dialogRef,
    });
    const traceLinks = acceptance.previewId
      ? [{ from: `${artifact.artifactId}@${artifact.version}`, to: acceptance.previewId, kind: 'preview-to-feedback' as const, dialogRef: acceptance.dialogRef }]
      : [];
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
    // 接受路径：集成回归 Run 必须存在且 passed（REQ-016）。
    const decisions = (ctx.workItem.stageRefs.S05?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const accepted = decisions.some(decision => decision.decision === 'confirm' && decision.node === 'acceptance-decision');
    if (accepted) {
      const regressionId = ctx.workItem.stageRefs.S05?.integrationRegressionRunId;
      if (!regressionId) {
        issues.push('接受合并缺少集成回归 Run 标识（REQ-016）');
      } else {
        const base = `process/stages/${ctx.workItemId}-S05/runs`;
        const loaded = await ctx.storage.readJson<Run>(`${base}/${String(regressionId)}.json`);
        if (!loaded || loaded.data.result !== 'passed') {
          issues.push(`集成回归 Run 未通过或不存在：${String(regressionId)}`);
        }
      }
    }
    // 关键人工节点（critical）：acceptance-decision 未决 → 挂起。
    const humanPending = accepted || decisions.length > 0 ? [] : ['acceptance-decision'];
    return { machinePassed: issues.length === 0, humanPending, issues };
  }
}
