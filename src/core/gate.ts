/**
 * sf-core · 机器门禁与人工节点评估（§6.1 分层；REQ-002 机器门禁为主；REQ-003/013 真实执行）。
 * 规则：没有真实 Run 证据的机器项一律 unverified+缺口，绝不默认 passed（禁止假证据）。
 * 人工豁免须记录接受人/原因/期限，过期恢复原测试状态（§8.7）。
 */
import type {
  FiveStateVerdict, GateItemDef, HumanNodeDef, ProductionMode, Run, RunKind, Waiver,
} from './types.js';

export interface GateItemResult {
  id: string;
  kind: GateItemDef['kind'];
  status: FiveStateVerdict;
  evidenceRefs: string[];
  /** unverified 时的缺口清单（REQ-018）。 */
  gap?: string;
  waiver?: Waiver;
  /** 豁免过期恢复原状态时的说明。 */
  waiverExpired?: boolean;
}

export interface HumanNodeResult {
  node: string;
  description: string;
  enabled: boolean;
  status: 'pending' | 'satisfied' | 'skipped-forbidden';
  satisfiedBy?: string;
}

export interface GateEvaluation {
  stageId: string;
  passed: boolean;
  items: GateItemResult[];
  humanNodes: HumanNodeResult[];
  evaluatedAt: string;
}

/** 单项判定器：由执行环境注入（BuildRunner/检查脚本真实执行结果；ctx 提供 workItemId/场景等上下文）。可异步。 */
export type GateItemEvaluator = (item: GateItemDef, ctx: GateContext) => {
  status: FiveStateVerdict;
  evidenceRefs?: string[];
  gap?: string;
} | Promise<{
  status: FiveStateVerdict;
  evidenceRefs?: string[];
  gap?: string;
}>;

export interface GateContext {
  stageId: string;
  workItemId: string;
  mode: ProductionMode;
  now: string;
  items: GateItemDef[];
  humanNodes: HumanNodeDef[];
  runs: Run[];
  /** 当前构建版本（证据绑定，§9.3）。 */
  buildVersion: string;
  evidenceByRun: Map<string, Array<{ evidenceId: string; pendingReview?: boolean }>>;
  scenarioIds: string[];
  humanDecisions: Array<{ node: string; decisionId: string }>;
  /** 尝试跳过关键人工节点阶段时置位（§4.4）。 */
  skipAttempted?: boolean;
  /** 关键人工节点阶段（S01/S05）。 */
  criticalStages?: string[];
  itemEvaluators?: Map<string, GateItemEvaluator>;
  waivers?: Map<string, Waiver>;
}

/** 门禁项 kind → Run kind 映射（lint 单列；custom 无默认 Run 语义，须注入判定器）。 */
function runKindFor(item: GateItemDef): RunKind | null {
  switch (item.kind) {
    case 'build': return 'build';
    case 'lint': return 'lint';
    case 'test':
    case 'scenario':
    case 'coverage':
    case 'scope': return 'test';
    default: return null;
  }
}

function supportingRuns(ctx: GateContext, item: GateItemDef): Run[] {
  const kind = runKindFor(item);
  if (!kind) return [];
  return ctx.runs.filter(run => run.kind === kind && run.inputVersion === ctx.buildVersion && run.result === 'passed');
}

async function evaluateItem(ctx: GateContext, item: GateItemDef): Promise<GateItemResult> {
  const injected = ctx.itemEvaluators?.get(item.kind) ?? ctx.itemEvaluators?.get(item.id);
  let base: { status: FiveStateVerdict; evidenceRefs?: string[]; gap?: string };
  if (injected) {
    base = await injected(item, ctx);
  } else {
    // 默认判定：仅认对应 kind 且绑定当前构建版本的 passed Run；否则未验证+缺口（REQ-003/013/018）。
    const supporting = supportingRuns(ctx, item);
    if (supporting.length > 0) {
      const runIds = supporting.map(run => run.runId);
      const staleRefs: string[] = [];
      let fresh = false;
      for (const runId of runIds) {
        const evidence = ctx.evidenceByRun.get(runId) ?? [];
        if (evidence.length === 0) {
          fresh = true;
          continue;
        }
        for (const item2 of evidence) {
          if (item2.pendingReview) staleRefs.push(item2.evidenceId);
          else fresh = true;
        }
      }
      base = fresh
        ? { status: 'passed', evidenceRefs: runIds }
        : {
          status: 'unverified',
          evidenceRefs: runIds,
          gap: `evidence pending re-review, must not reuse old pass marks (REQ-013): ${staleRefs.join(', ')}`,
        };
    } else {
      base = { status: 'unverified', gap: `no real ${item.kind} run bound to build ${ctx.buildVersion} (REQ-003/REQ-018)` };
    }
  }
  const result: GateItemResult = {
    id: item.id,
    kind: item.kind,
    status: base.status,
    evidenceRefs: base.evidenceRefs ?? [],
    gap: base.gap,
  };
  // 人工豁免（§8.7）：接受风险的人/原因/期限；过期恢复原测试状态。
  const waiver = ctx.waivers?.get(item.id);
  if (waiver && base.status !== 'passed') {
    if (waiver.validUntil > ctx.now) {
      result.status = 'waived';
      result.waiver = waiver;
    } else {
      result.waiverExpired = true;
      result.gap = `${result.gap ?? ''} | waiver expired at ${waiver.validUntil}`.trim();
    }
  }
  return result;
}

function humanNodeEnabled(node: HumanNodeDef, mode: ProductionMode): boolean {
  return !node.modes || node.modes.includes(mode);
}

export async function evaluateGate(ctx: GateContext): Promise<GateEvaluation> {
  const items = await Promise.all(ctx.items.map(item => evaluateItem(ctx, item)));
  const criticalStages = ctx.criticalStages ?? [];
  const humanNodes: HumanNodeResult[] = ctx.humanNodes.map(node => {
    const enabled = humanNodeEnabled(node, ctx.mode);
    const satisfied = ctx.humanDecisions.find(entry => entry.node === node.node);
    let status: HumanNodeResult['status'] = 'pending';
    if (!enabled || satisfied) status = 'satisfied';
    else if (ctx.skipAttempted && criticalStages.includes(ctx.stageId)) status = 'skipped-forbidden';
    return {
      node: node.node,
      description: node.description,
      enabled,
      status,
      satisfiedBy: satisfied?.decisionId,
    };
  });
  const machinePassed = items.every(item => item.status === 'passed' || item.status === 'waived');
  const humansPassed = humanNodes.filter(node => node.enabled).every(node => node.status === 'satisfied');
  return {
    stageId: ctx.stageId,
    passed: machinePassed && humansPassed,
    items,
    humanNodes,
    evaluatedAt: ctx.now,
  };
}
