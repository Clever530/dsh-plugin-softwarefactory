/**
 * sf-core · StageExecutor 契约（大纲 §5.4）与阶段上下文。
 * 五方法：collectInputs / buildTask / onDraft / checkExit；注册时校验齐备（§11.3 快速失败）。
 * StageServices 为领域服务在 core 侧的端口接口（实现注入，依赖方向合规：执行器→core 契约与模板）。
 */
import type {
  AcceptanceScenario, AgentTask, ArtifactVersion, Evidence, JsonValue, ProcessModel, ProductionMode,
  Run, ScenarioVerdictResult, StageDef, TraceLink, Waiver, WorkItem,
} from './types.js';
import type { EventBus } from './events.js';
import type { StorageAdapter } from './storage-interface.js';
import type { GateEvaluation } from './gate.js';

/** 执行器收集输入的结果：缺口清单如实列明（REQ-018）。 */
export interface InputPackage {
  complete: boolean;
  /** 缺口清单（缺什么、为什么、如何补）。 */
  gaps: string[];
  data: Record<string, JsonValue>;
}

/** 草稿后处理结果：编号、格式、追溯登记、落盘（§5.4）。 */
export interface PostProcessResult {
  accepted: boolean;
  artifactRefs: string[];
  traceLinks: Array<Omit<TraceLink, 'createdAt'>>;
  issues: string[];
}

/** 准出检查结果：机器门禁项+人工节点清单结果（§5.4）。 */
export interface ExitCheckResult {
  machinePassed: boolean;
  gate?: GateEvaluation;
  /** 未决人工节点。 */
  humanPending: string[];
  issues: string[];
}

/** 领域服务端口（core 侧接口；sf-domain 实现注入）。 */
export interface StageServices {
  /** 模板渲染（共享模板基础设施，§5.4）。 */
  renderTemplate(templateId: string, values: Record<string, string>): string;
  /** 产物版本登记（编号/版本规则 §8.3 由实现执行）。 */
  saveArtifact(input: {
    artifactId: string;
    stageId: string;
    workItemId: string;
    /** 内容直接给出，或经 contentBuilder 在版本号确定后渲染（模板头含版本号时用后者）。 */
    content?: string;
    contentBuilder?: (version: string) => string;
    kind: 'draft' | 'confirm' | 'minor' | 'major';
    author: string;
    dialogRef?: string;
    frozen?: boolean;
  }): Promise<ArtifactVersion>;
  addTraceLink(link: Omit<TraceLink, 'createdAt'>): Promise<void>;
  /** 读产物内容（按 artifactId@version）。 */
  readArtifact(artifactId: string, version: string): Promise<string | null>;
  /** 阶段数据目录（执行器自有数据落盘用）。 */
  stageDataDir(workItemId: string, stageId: string): string;
  /**
   * 五态判定（§8.7；计算逻辑在 domain 实现注入——执行器只经端口消费，依赖方向合规 §11.2）。
   */
  computeVerdict(input: {
    scenario: AcceptanceScenario;
    runs: Run[];
    evidence: Evidence[];
    buildVersion: string;
    environment: string;
    now: string;
    expectationMatch?: (evidence: Evidence, scenario: AcceptanceScenario) => boolean;
    staticCheckOnly?: boolean;
    waiver?: Waiver;
  }): ScenarioVerdictResult;
}

/** 红线/预算视图（引擎注入；执行器 checkExit/buildTask 消费，§5.5/REQ-017）。 */
export interface StageRedlineView {
  readonly isPaused: boolean;
  report(kind: import('./types.js').RedlineKind, evidence: string[]): void;
}

export interface StageBudgetView {
  status(): { within: boolean; exceededBy: string[]; options: string[] };
  remaining(): { rounds?: number; minutes?: number; tokens?: number | null };
}

/** 阶段执行上下文（引擎构造；执行器只经此访问工程数据）。 */
export interface SfStageContext {
  workItemId: string;
  stageId: string;
  model: ProcessModel;
  stage: StageDef;
  mode: ProductionMode;
  workItem: WorkItem;
  now(): string;
  storage: StorageAdapter;
  eventBus: EventBus;
  services: StageServices;
  redline: StageRedlineView;
  budget: StageBudgetView;
}

/** §5.4 契约。 */
export interface StageExecutor {
  /** 绑定阶段。 */
  stageId: string;
  /** 执行器注册 id（过程模型数据绑定用，§4.6；缺省=stageId）。 */
  readonly registryId?: string;
  /** 收集并校验输入（缺口清单）。 */
  collectInputs(ctx: SfStageContext): Promise<InputPackage> | InputPackage;
  /** 组装 Agent 任务/自动环指令（数据对象）。 */
  buildTask(ctx: SfStageContext, inputs: InputPackage): Promise<AgentTask> | AgentTask;
  /** 草稿后处理：编号、格式、追溯登记、落盘。 */
  onDraft(ctx: SfStageContext, draft: Record<string, JsonValue>): Promise<PostProcessResult> | PostProcessResult;
  /** 机器门禁项+人工节点清单结果。 */
  checkExit(ctx: SfStageContext): Promise<ExitCheckResult> | ExitCheckResult;
}

/** §11.3：注册时校验五方法齐备。 */
export function validateExecutor(executor: StageExecutor, executorId: string): string[] {
  const problems: string[] = [];
  if (!executor.stageId) problems.push(`${executorId}: missing stageId`);
  for (const method of ['collectInputs', 'buildTask', 'onDraft', 'checkExit'] as const) {
    if (typeof executor[method] !== 'function') problems.push(`${executorId}: missing method ${method}`);
  }
  return problems;
}
