/**
 * sf-executors-w5 · S02 设计执行器（大纲 §4.3-S02/§5.4）。
 * 设计草案生成→机器自检（覆盖/依赖/范围，检查单须覆盖全部验收场景）→人工确认（模式相关）。
 */
import type { AgentTask, JsonValue } from '../core/types.js';
import { materialTaskInputs } from '../core/material-matrix.js';
import type { ExitCheckResult, InputPackage, PostProcessResult, SfStageContext, StageExecutor } from '../core/stage-executor.js';
import { validateChecklistCoverage, validateRequirementCoverage, type RegressionItem } from '../templates/index.js';

interface DesignDraft {
  content?: string;
  checklist?: RegressionItem[];
  reqIds?: string[];
  exclusions?: string;
  author?: string;
  dialogRef?: string;
  kind?: 'draft' | 'confirm';
}

export class S02DesignExecutor implements StageExecutor {
  readonly stageId = 'S02';
  readonly registryId = 'w5-s02';

  async collectInputs(ctx: SfStageContext): Promise<InputPackage> {
    const gaps: string[] = [];
    const s01Decisions = (ctx.workItem.stageRefs.S01?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const confirmed = s01Decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
    if (!confirmed) gaps.push('S01 需求卡未经用户确认（准出条件：需求卡已确认）');
    const card = await ctx.services.readArtifact(`requirement-card-${ctx.workItemId}`, 'latest');
    if (card === null) gaps.push(`需求卡产物缺失：requirement-card-${ctx.workItemId}`);
    const reqIds = extractReqIds(card ?? '');
    if (reqIds.length === 0) gaps.push('需求卡未解析出 REQ 编号（覆盖检查期望集无法派生）');
    return {
      complete: gaps.length === 0,
      gaps,
      data: {
        requirementCard: (card ?? '') as JsonValue,
        reqIds: reqIds as unknown as JsonValue,
        scenarioIds: ctx.workItem.scenarioIds as unknown as JsonValue,
      },
    };
  }

  buildTask(ctx: SfStageContext, inputs: InputPackage): AgentTask {
    return {
      taskId: `task-${ctx.workItemId}-S02`,
      stageId: 'S02',
      workItemId: ctx.workItemId,
      instruction: [
        '生成轻量设计说明：受影响模块分析（greenfield 亦须列模块划分与依赖方向）、实现方案、接口与数据影响、回归检查单。',
        '回归检查单须覆盖工作项全部验收场景（scenarioIds），每条含 编号/对应/回归项/验证方法。',
        '范围受控：范围外内容只进排除清单（REQ-010）。',
      ].join('\n'),
      constraints: [
        '检查单覆盖全部验收场景（G1 期望集=workitem.scenarioIds，不硬编码）',
        '需求卡全部 REQ 编号有设计落点（G2）',
        '模块依赖方向合规：适配层→领域层→内核；执行器→内核契约与模板；内核零宿主依赖（§11.2/REQ-015）',
        '不越界改动（REQ-010 范围外清单）',
      ],
      // CR-004/REQ-036：按步骤注入资料白名单（设计 §3.7；适配层据此过滤会话上下文与产物引用）。
      inputs: { ...inputs.data, materials: materialTaskInputs(ctx.stageId) ?? null },
      budgetRemaining: ctx.budget.remaining(),
    };
  }

  async onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> {
    const design = draft.design as DesignDraft | undefined;
    const issues: string[] = [];
    if (!design || !design.content) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['draft.design.content 缺失'] };
    }
    const checklist = design.checklist ?? [];
    if (checklist.length === 0) issues.push('回归检查单为空（须覆盖全部验收场景）');
    // G1：场景覆盖（期望集派生自 workitem.scenarioIds）。
    const scenarioCoverage = validateChecklistCoverage(
      { checklistId: 'draft', source: 's02-draft', items: checklist },
      ctx.workItem.scenarioIds,
    );
    if (scenarioCoverage.missing.length > 0) {
      issues.push(`回归检查单未覆盖场景：${scenarioCoverage.missing.join(', ')}（G1）`);
    }
    // G2：需求覆盖（期望集派生自需求卡 REQ 编号）。
    const reqIds = design.reqIds ?? extractReqIds(design.content);
    const reqCoverage = validateRequirementCoverage(
      { checklistId: 'draft', source: 's02-draft', items: checklist },
      reqIds,
    );
    if (reqCoverage.missing.length > 0) {
      issues.push(`设计未落点需求：${reqCoverage.missing.join(', ')}（G2）`);
    }
    if (!design.exclusions || design.exclusions.trim().length === 0) {
      issues.push('缺少范围外排除清单节（REQ-010 范围受控）');
    }
    if (issues.length > 0) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues };
    }
    const content = `${design.content}\n\n## 回归检查单\n\n| 编号 | 对应 | 回归项 | 验证方法 |\n| --- | --- | --- | --- |\n${checklist.map(item => `| ${item.rcId} | ${item.corresponds.join('、')} | ${item.item} | ${item.verify} |`).join('\n')}\n`;
    const artifact = await ctx.services.saveArtifact({
      artifactId: `design-spec-${ctx.workItemId}`,
      stageId: 'S02',
      workItemId: ctx.workItemId,
      content,
      kind: design.kind === 'confirm' ? 'confirm' : 'draft',
      author: design.author ?? 'agent(s02-stage-executor)',
      dialogRef: design.dialogRef,
    });
    const traceLinks = [
      {
        from: `requirement-card-${ctx.workItemId}`,
        to: `${artifact.artifactId}@${artifact.version}`,
        kind: 'scenario-to-design' as const,
        dialogRef: design.dialogRef,
      },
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
    const card = await ctx.services.readArtifact(`requirement-card-${ctx.workItemId}`, 'latest');
    const design = await ctx.services.readArtifact(`design-spec-${ctx.workItemId}`, 'latest');
    if (design === null) issues.push(`设计说明缺失：design-spec-${ctx.workItemId}`);
    if (card === null) issues.push(`需求卡缺失：requirement-card-${ctx.workItemId}`);
    const machinePassed = issues.length === 0;
    const decisions = (ctx.workItem.stageRefs.S02?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const humanNodeRequired = ctx.stage.humanNodes.some(node => !node.modes || node.modes.includes(ctx.mode));
    const confirmed = decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
    const humanPending = humanNodeRequired && !confirmed ? ['design-confirm'] : [];
    return { machinePassed, humanPending, issues };
  }
}

export function extractReqIds(content: string): string[] {
  const found = new Set<string>();
  const pattern = /REQ-\d{3}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    if (match[0]) found.add(match[0]);
  }
  return [...found].sort();
}