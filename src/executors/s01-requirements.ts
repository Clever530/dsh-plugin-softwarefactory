/**
 * sf-executors-w5 · S01 需求执行器（大纲 §4.3-S01/§5.4 契约）。
 * DialogueKit 要素抽取→澄清清单→需求卡与验收场景生成→确认门禁；
 * AI 不得自行放宽验收条件（REQ-012，写入任务硬约束）。
 */
import type { AgentTask, JsonValue } from '../core/types.js';
import { materialTaskInputs } from '../core/material-matrix.js';
import type { ExitCheckResult, InputPackage, PostProcessResult, SfStageContext, StageExecutor } from '../core/stage-executor.js';
import { DialogueKit } from './dialogue-kit.js';

interface ScenarioDraft {
  scenarioId?: string;
  precondition?: string;
  action?: string;
  expected?: string;
  verifyMethod?: string;
  corresponds?: string[];
}

interface RequirementCardDraft {
  title?: string;
  goals?: string;
  boundaries?: string;
  invariants?: string;
  decisions?: Array<Record<string, JsonValue> & { status?: string }>;
  defaults?: string;
  reviewPoints?: string;
  revisionHistory?: string;
  scenarios?: ScenarioDraft[];
  author?: string;
  dialogRef?: string;
  kind?: 'draft' | 'confirm';
}

export class S01RequirementsExecutor implements StageExecutor {
  readonly stageId = 'S01';
  readonly registryId = 'w5-s01';

  async collectInputs(ctx: SfStageContext): Promise<InputPackage> {
    const kit = new DialogueKit(ctx.storage);
    const elements = await kit.listElements(ctx.workItemId);
    const clarifications = await kit.listClarifications(ctx.workItemId);
    const gaps: string[] = [];
    if (elements.length === 0) {
      gaps.push('要素池为空：需先经 DialogueKit 从对话抽取要素（§5.3）');
    }
    const openQuestions = clarifications.filter(item => item.status === 'open');
    if (openQuestions.length > 0) {
      gaps.push(`存在未决澄清 ${openQuestions.length} 条：${openQuestions.map(item => item.questionId).join(', ')}`);
    }
    return {
      complete: gaps.length === 0,
      gaps,
      data: {
        elements: elements as unknown as JsonValue,
        clarifications: clarifications as unknown as JsonValue,
      },
    };
  }

  buildTask(ctx: SfStageContext, inputs: InputPackage): AgentTask {
    return {
      taskId: `task-${ctx.workItemId}-S01`,
      stageId: 'S01',
      workItemId: ctx.workItemId,
      instruction: [
        '基于要素池与澄清清单，生成需求卡与验收场景表：',
        '需求卡章节=目标/边界（做与不做）/保持不变/需要决定/建议默认值/评审要点/修订记录；',
        '验收场景表=每条场景含 前置条件/操作/可观察预期结果/验证方法，编号 SC-<n>；',
        '需求条目编号 REQ-<n>；每条标注对话来源引用（追溯最上游）。',
      ].join('\n'),
      constraints: [
        'REQ-012：AI 若认为某验收条件有误，只能提出修改理由，不得自行放宽条件让测试通过',
        '验收场景必须可观察（前置/操作/预期/验证方法齐备）',
        '用户确认后冻结为 v1.0（§8.3 评审确认固化；版本号只增不改）',
        '范围受控：范围外内容只进排除清单（REQ-010）',
      ],
      // CR-004/REQ-036：按步骤注入资料白名单（设计 §3.7；适配层据此过滤会话上下文与产物引用）。
      inputs: { ...inputs.data, materials: materialTaskInputs(ctx.stageId) ?? null },
      budgetRemaining: ctx.budget.remaining(),
    };
  }

  async onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> {
    const card = draft.requirementCard as RequirementCardDraft | undefined;
    const issues: string[] = [];
    if (!card) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues: ['draft.requirementCard 缺失'] };
    }
    // 章节齐套（要素齐套校验的产物侧）。
    for (const section of ['goals', 'boundaries', 'invariants', 'decisions', 'defaults'] as const) {
      const value = card[section];
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
        issues.push(`需求卡缺少章节：${section}`);
      }
    }
    const scenarios = card.scenarios ?? [];
    if (scenarios.length === 0) issues.push('验收场景表为空');
    for (const scenario of scenarios) {
      for (const field of ['scenarioId', 'precondition', 'action', 'expected', 'verifyMethod'] as const) {
        if (!scenario[field]) issues.push(`场景 ${scenario.scenarioId ?? '?'} 缺少 ${field}`);
      }
    }
    // 「需要决定」清零或显式挂起（§4.3-S01 准出）。
    const openDecisions = (card.decisions ?? []).filter(decision => decision.status === 'open' || decision.status === undefined);
    if (openDecisions.length > 0) {
      issues.push(`未决「需要决定」项 ${openDecisions.length} 条：清零或显式挂起（§4.3-S01）`);
    }
    if (issues.length > 0) {
      return { accepted: false, artifactRefs: [], traceLinks: [], issues };
    }
    // 落盘（编号/格式/追溯登记经 services；模板渲染在版本号确定后进行）。
    const artifact = await ctx.services.saveArtifact({
      artifactId: `requirement-card-${ctx.workItemId}`,
      stageId: 'S01',
      workItemId: ctx.workItemId,
      contentBuilder: (version: string) => ctx.services.renderTemplate('requirement-card', {
        workItemId: ctx.workItemId,
        version,
        title: card.title ?? ctx.workItem.title,
        processModel: ctx.model.modelId,
        mode: ctx.mode,
        riskLevel: ctx.workItem.riskLevel,
        versionStatus: card.kind === 'confirm' ? '已确认冻结' : '草案（待用户确认冻结）',
        author: card.author ?? 'agent(s01-stage-executor)',
        dialogRef: card.dialogRef ?? '',
        goals: card.goals as string,
        boundaries: card.boundaries as string,
        invariants: card.invariants as string,
        decisions: (card.decisions ?? []).map(decision => `- ${JSON.stringify(decision)}`).join('\n') || '（无）',
        defaults: card.defaults as string,
        scenarios: scenarios.map(scenario =>
          `| ${scenario.scenarioId} | ${scenario.precondition} | ${scenario.action} | ${scenario.expected} | ${scenario.verifyMethod} |`).join('\n'),
        reviewPoints: card.reviewPoints ?? '- [ ] 边界清晰\n- [ ] 验收可观察\n- [ ] 兼容约束明确',
        revisionHistory: card.revisionHistory ?? '| 版本变化 | 路径 | 依据 | 差异摘要 |\n| --- | --- | --- | --- |\n| v0.1 | 初始 | 要素抽取 | 首版草案 |',
      }),
      kind: card.kind === 'confirm' ? 'confirm' : 'draft',
      author: card.author ?? 'agent(s01-stage-executor)',
      dialogRef: card.dialogRef,
    });
    // 追溯登记：需求卡版本→场景（requirement-to-scenario）。
    const traceLinks = scenarios.map(scenario => ({
      from: `${artifact.artifactId}@${artifact.version}`,
      to: scenario.scenarioId as string,
      kind: 'requirement-to-scenario' as const,
      dialogRef: card.dialogRef,
    }));
    for (const link of traceLinks) await ctx.services.addTraceLink(link);
    return {
      accepted: true,
      artifactRefs: [`${artifact.artifactId}@${artifact.version}`],
      traceLinks,
      issues: [],
    };
  }

  async checkExit(ctx: SfStageContext): Promise<ExitCheckResult> {
    const kit = new DialogueKit(ctx.storage);
    const completeness = await kit.elementCompletenessCheck(ctx.workItemId);
    const issues = [...completeness.gaps];
    const decisions = (ctx.workItem.stageRefs.S01?.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
    const confirmed = decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
    const humanPending = confirmed ? [] : ['confirm-requirements'];
    return {
      machinePassed: completeness.complete,
      humanPending,
      issues,
    };
  }
}
