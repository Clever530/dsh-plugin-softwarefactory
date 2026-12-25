/**
 * sf-core · ProcessEngine（§5.1 引擎职责；REQ-016 单写者；§6.6 持续检查；§5.5 预算/红线）。
 * 引擎不做产物生成（执行器+Agent）、不做评审裁决（人+评审服务）；只编排、把关、留痕。
 * 所有共享项目状态写入统一经 WriteScheduler 队列（单写者，REQ-016）。
 */
import type {
  AgentTask, AuditEvent, Budget, BudgetUsed, ProductionMode, ProcessModel, RedlineKind,
  Run, Evidence, StageDef, WorkItem, WorkItemState, JsonValue,
} from './types.js';
import {
  BudgetExceededError, GateFailureError, NotFoundError, RedlineError, SkipForbiddenError,
  SfError, ValidationError,
} from './errors.js';
import { assertStageTransition, assertWorkItemTransition } from './state-machines.js';
import { EventBus, type SfEventListener } from './events.js';
import { evaluateGate, type GateContext, type GateEvaluation } from './gate.js';
import type { GateItemEvaluator } from './gate.js';
import { BudgetLedger, RedlineReporter, type BudgetStatus } from './budget.js';
import type { StorageAdapter } from './storage-interface.js';
import { AUDIT_ACTIONS } from './storage-interface.js';
import {
  validateExecutor, type ExitCheckResult, type InputPackage, type PostProcessResult,
  type SfStageContext, type StageExecutor, type StageServices,
} from './stage-executor.js';

/** 单写者调度器：共享项目状态写入排队串行（REQ-016）。 */
export class WriteScheduler {
  private queue: Promise<unknown> = Promise.resolve();
  private depth = 0;

  get pending(): number {
    return this.depth;
  }

  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    this.depth += 1;
    const result = this.queue.then(operation, operation);
    this.queue = result.catch(() => undefined);
    // 深度回收用双分支 then（不产生未处理的 finally 传播拒绝）。
    result.then(
      () => { this.depth -= 1; },
      () => { this.depth -= 1; },
    );
    return result;
  }
}

export interface ContinuousCheckIssue {
  kind:
    | 'review-stagnant' | 'baseline-missing-confirmation' | 'confirmed-with-open-opinions'
    | 'gate-bypass' | 'change-not-revalidated' | 'merge-without-integration-regression'
    | 'stale-evidence';
  object: string;
  detail: string;
  severity: 'info' | 'warn';
}

export interface EngineOptions {
  storage: StorageAdapter;
  eventBus?: EventBus;
  mode?: ProductionMode;
  now?: () => string;
  /** 评审滞留阈值（天，§6.6）。 */
  reviewStagnationDays?: number;
  /** 关键人工节点阶段（默认由模型 humanNodes.critical 派生）。 */
  services?: StageServices;
  /** 合并前主分支重查钩子（GitService 注入，REQ-016）。 */
  mainBranchCheck?: () => Promise<{ ok: boolean; detail: string }>;
  actor?: string;
  role?: string;
  /** 自定义门禁项判定器（按 gate id 或 kind 键控；运行时注入真实检查，如要素齐套/覆盖/无红线）。 */
  gateItemEvaluators?: Map<string, GateItemEvaluator>;
}

export interface StartStageResult {
  task: AgentTask | null;
  gaps: string[];
  budget: BudgetStatus;
  stageState: string;
}

export interface MergeResult {
  workItem: WorkItem;
  integrationRegressionRunId: string;
  mainCheck: string;
}

const DEFAULT_MODE: ProductionMode = 'standard';

export class ProcessEngine {
  readonly storage: StorageAdapter;
  readonly eventBus: EventBus;
  readonly scheduler = new WriteScheduler();
  readonly mode: ProductionMode;
  readonly reviewStagnationDays: number;

  private readonly models = new Map<string, ProcessModel>();
  private readonly executors = new Map<string, StageExecutor>();
  private readonly workItems = new Map<string, WorkItem>();
  private readonly ledgers = new Map<string, BudgetLedger>();
  private readonly redlines = new RedlineReporter();
  private readonly now: () => string;
  private readonly services: StageServices | undefined;
  private readonly mainBranchCheck: (() => Promise<{ ok: boolean; detail: string }>) | undefined;
  private readonly actor: string;
  private readonly role: string;
  private readonly gateItemEvaluators: Map<string, GateItemEvaluator>;
  private resumed = false;

  constructor(options: EngineOptions) {
    this.storage = options.storage;
    this.eventBus = options.eventBus ?? new EventBus();
    this.mode = options.mode ?? DEFAULT_MODE;
    this.reviewStagnationDays = options.reviewStagnationDays ?? 7;
    this.now = options.now ?? (() => new Date().toISOString());
    this.services = options.services;
    this.mainBranchCheck = options.mainBranchCheck;
    this.actor = options.actor ?? 'sf-engine';
    this.role = options.role ?? 'agent(process-engine)';
    this.gateItemEvaluators = options.gateItemEvaluators ?? new Map();
  }

  // ---------- 注册（§11.3 快速失败） ----------

  registerModel(model: ProcessModel): void {
    const seen = new Set<string>();
    for (const stage of model.stages) {
      if (seen.has(stage.stageId)) throw new ValidationError([`model ${model.modelId}: duplicate stage ${stage.stageId}`]);
      seen.add(stage.stageId);
      const gateIds = new Set<string>();
      for (const gate of stage.machineGates) {
        if (gateIds.has(gate.id)) throw new ValidationError([`model ${model.modelId}: duplicate gate ${gate.id} in ${stage.stageId}`]);
        gateIds.add(gate.id);
      }
      const nodeIds = new Set<string>();
      for (const node of stage.humanNodes) {
        if (nodeIds.has(node.node)) throw new ValidationError([`model ${model.modelId}: duplicate human node ${node.node} in ${stage.stageId}`]);
        nodeIds.add(node.node);
      }
    }
    if (model.stages.length === 0) throw new ValidationError([`model ${model.modelId}: no stages`]);
    this.models.set(model.modelId, model);
  }

  registerExecutor(executor: StageExecutor): void {
    const problems = validateExecutor(executor, executor.stageId || '(unknown)');
    if (problems.length > 0) throw new ValidationError(problems);
    this.executors.set(executor.stageId, executor);
  }

  getModel(modelId: string): ProcessModel | undefined {
    return this.models.get(modelId);
  }

  listModels(): ProcessModel[] {
    return [...this.models.values()];
  }

  // ---------- 断点恢复（SC-008：状态由工作区文件恢复） ----------

  async resume(): Promise<number> {
    return this.scheduler.enqueue(async () => {
      let count = 0;
      const names = await this.storage.listDir('process/workitems');
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const id = name.slice(0, -'.json'.length);
        const loaded = await this.storage.readJson<WorkItem>(`process/workitems/${name}`);
        if (!loaded) continue;
        this.workItems.set(id, loaded.data);
        this.ledgers.set(id, new BudgetLedger(loaded.data.budget, loaded.data.budgetUsed));
        count += 1;
      }
      this.resumed = true;
      return count;
    });
  }

  // ---------- 工作项 ----------

  async createWorkItem(spec: {
    workItemId?: string;
    title: string;
    goal: string;
    scope: string[];
    invariants?: string[];
    startVersion?: string | null;
    scenarioIds: string[];
    riskLevel?: WorkItem['riskLevel'];
    budget?: Budget;
    modelId?: string;
    dialogRef?: string;
  }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      const workItemId = spec.workItemId ?? `WI-${String(this.workItems.size + 1).padStart(3, '0')}`;
      if (this.workItems.has(workItemId)) throw new ValidationError([`workitem already exists: ${workItemId}`]);
      const modelId = spec.modelId ?? this.defaultModelId();
      const model = this.models.get(modelId);
      if (!model) throw new NotFoundError('process model', modelId);
      const at = this.now();
      const stageStates: Record<string, WorkItem['stageStates'][string]> = {};
      for (const stage of model.stages) stageStates[stage.stageId] = 'not-started';
      const workItem: WorkItem = {
        workItemId,
        title: spec.title,
        goal: spec.goal,
        scope: spec.scope,
        invariants: spec.invariants ?? [],
        startVersion: spec.startVersion ?? null,
        scenarioIds: spec.scenarioIds,
        riskLevel: spec.riskLevel ?? 'L2',
        budget: spec.budget ?? { rounds: 8, minutes: 60, tokens: 200000 },
        budgetUsed: { rounds: 0, minutes: 0, tokens: null },
        state: 'confirming',
        stageStates,
        stageRefs: {},
        createdAt: at,
        updatedAt: at,
      };
      this.workItems.set(workItemId, workItem);
      this.ledgers.set(workItemId, new BudgetLedger(workItem.budget, workItem.budgetUsed));
      await this.storage.writeJson(`process/workitems/${workItemId}.json`, workItem);
      await this.audit(AUDIT_ACTIONS.workitemTransition, workItemId, undefined, `state=confirming model=${modelId}`, '工作项创建（§5.2 步骤 1）', spec.dialogRef);
      this.eventBus.emit('workitem.transition', { workItemId, from: undefined, to: 'confirming' }, at);
      return workItem;
    });
  }

  getWorkItem(workItemId: string): WorkItem | undefined {
    return this.workItems.get(workItemId);
  }

  listWorkItems(): WorkItem[] {
    return [...this.workItems.values()];
  }

  private defaultModelId(): string {
    const first = [...this.models.keys()][0];
    if (!first) throw new ValidationError(['no process model registered']);
    return first;
  }

  private requireWorkItem(workItemId: string): WorkItem {
    const workItem = this.workItems.get(workItemId);
    if (!workItem) throw new NotFoundError('workitem', workItemId);
    return workItem;
  }

  private stageOf(workItemId: string, stageId: string): { model: ProcessModel; stage: StageDef; index: number } {
    const workItem = this.requireWorkItem(workItemId);
    const modelId = this.modelIdFor(workItem);
    const model = this.models.get(modelId);
    if (!model) throw new NotFoundError('process model', modelId);
    const index = model.stages.findIndex(stage => stage.stageId === stageId);
    if (index < 0) throw new NotFoundError('stage', `${workItemId}/${stageId}`);
    return { model, stage: model.stages[index] as StageDef, index };
  }

  private modelIdFor(workItem: WorkItem): string {
    const stored = workItem.stageRefs.__model;
    if (typeof stored === 'string') return stored;
    return this.defaultModelId();
  }

  // ---------- 阶段执行 ----------

  async startStage(workItemId: string, stageId: string, options?: { dialogRef?: string }): Promise<StartStageResult> {
    return this.scheduler.enqueue(async () => {
      this.assertNotPaused();
      const { model, stage, index } = this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      // 准入：前序阶段已确认/跳过（S01 无前序）。
      if (index > 0) {
        const previous = model.stages[index - 1] as StageDef;
        const previousState = workItem.stageStates[previous.stageId];
        if (previousState !== 'confirmed' && previousState !== 'skipped' && previousState !== 'baselined' && previousState !== 'merged') {
          throw new SfError('entry-not-met', `${workItemId}/${stageId}: previous stage ${previous.stageId} is ${previousState}, not confirmed/skipped`);
        }
      }
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      assertStageTransition(currentState, 'inputs-ready');
      const executor = this.executors.get(stageId);
      if (!executor) throw new NotFoundError('stage executor', stageId);
      // 预算：任务发出计一轮；超限暂停并给出选项（§5.5），阶段停在 inputs-ready。
      const ledger = this.ledgers.get(workItemId);
      if (!ledger) throw new NotFoundError('budget ledger', workItemId);
      ledger.consumeRound(`startStage ${stageId}`);
      const budget = ledger.status();
      workItem.budgetUsed = { ...ledger.used };
      workItem.stageStates[stageId] = 'inputs-ready';
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.stageTransition, `${workItemId}/${stageId}`, currentState, 'inputs-ready', `startStage（budget round ${ledger.used.rounds}）`, options?.dialogRef);
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: currentState, to: 'inputs-ready' }, this.now());
      if (!budget.within) {
        await this.audit(AUDIT_ACTIONS.budgetExceeded, workItemId, undefined, budget.exceededBy.join('; '), '预算超限：暂停并给出选项（§5.5）', options?.dialogRef);
        this.eventBus.emit('budget.event', { workItemId, status: budget }, this.now());
        throw new BudgetExceededError({ rounds: ledger.used.rounds, minutes: ledger.used.minutes, tokens: ledger.used.tokens ?? 0 }, ledger.limit);
      }
      const ctx = this.buildContext(workItemId, stageId, model, stage);
      const inputs = await executor.collectInputs(ctx);
      if (!inputs.complete) {
        // 缺口如实列明（REQ-018），不静默跳过。
        await this.writeStageData(workItemId, stageId, 'inputs', inputs as unknown as Record<string, JsonValue>);
        return { task: null, gaps: inputs.gaps, budget, stageState: 'inputs-ready' };
      }
      assertStageTransition('inputs-ready', 'running');
      workItem.stageStates[stageId] = 'running';
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      const task = await executor.buildTask(ctx, inputs);
      await this.writeStageData(workItemId, stageId, 'task', task as unknown as Record<string, JsonValue>);
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: 'inputs-ready', to: 'running' }, this.now());
      return { task, gaps: [], budget, stageState: 'running' };
    });
  }

  async submitDraft(workItemId: string, stageId: string, draft: Record<string, JsonValue>, options?: { dialogRef?: string }): Promise<PostProcessResult> {
    return this.scheduler.enqueue(async () => {
      this.assertNotPaused();
      const { model, stage } = this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      assertStageTransition(currentState, 'review');
      const executor = this.executors.get(stageId);
      if (!executor) throw new NotFoundError('stage executor', stageId);
      const ctx = this.buildContext(workItemId, stageId, model, stage);
      const result = await executor.onDraft(ctx, draft);
      const draftFile = await this.nextStageFile(workItemId, stageId, 'draft');
      await this.writeStageData(workItemId, stageId, draftFile, { draft, postProcess: result as unknown as Record<string, JsonValue> });
      workItem.stageStates[stageId] = 'review';
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.stageTransition, `${workItemId}/${stageId}`, currentState, 'review', `submitDraft accepted=${result.accepted}`, options?.dialogRef);
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: currentState, to: 'review' }, this.now());
      return result;
    });
  }

  async recordHumanDecision(
    workItemId: string,
    stageId: string,
    decision: { decision: 'confirm' | 'reject' | 'confirm-with-conditions'; decisionId: string; decider: string; node?: string; comment?: string; conditions?: string[]; dialogRef?: string },
  ): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      const { stage } = this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      // 仅记录用户裁决；状态推进（confirmed）统一走 exitStage 的机器门禁+人工节点合并判定
      // （§6.1 机器门禁为主——人工确认不得替代/绕过机器门禁；reject 回到 running 等待返工）。
      if (decision.decision === 'reject') {
        if (currentState !== 'running') assertStageTransition(currentState, 'running');
        workItem.stageStates[stageId] = 'running';
      } else if (currentState !== 'running' && currentState !== 'review') {
        throw new SfError('decision-not-allowed', `${workItemId}/${stageId}: decision on state ${currentState} (needs running/review)`);
      }
      const refs = (workItem.stageRefs[stageId] ??= {});
      const decisions = (refs.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
      decisions.push({ ...decision } as Record<string, JsonValue>);
      refs.decisions = decisions;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.reviewDecision, `${workItemId}/${stageId}`, currentState, workItem.stageStates[stageId] ?? currentState, `decision=${decision.decision} decider=${decision.decider}（人工节点，用户确认语义；confirmed 经 exitStage 门禁判定）`, decision.dialogRef);
      this.eventBus.emit('review.updated', { workItemId, stageId, decision: decision.decision }, this.now());
      void stage;
      return workItem;
    });
  }

  async exitStage(workItemId: string, stageId: string, options?: { dialogRef?: string; buildVersion?: string }): Promise<{ gate: GateEvaluation; workItem: WorkItem }> {
    return this.scheduler.enqueue(async () => {
      this.assertNotPaused();
      const { model, stage, index } = this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      if (currentState !== 'running' && currentState !== 'review') {
        throw new SfError('exit-not-reached', `${workItemId}/${stageId}: state ${currentState} cannot exit (needs running/review)`);
      }
      const executor = this.executors.get(stageId);
      if (!executor) throw new NotFoundError('stage executor', stageId);
      const ctx = this.buildContext(workItemId, stageId, model, stage);
      const check = await executor.checkExit(ctx);
      // 引擎侧门禁评估（§6.1）：自定义项判定器（运行时注入）+ 默认 Run 证据判定 + 人工节点。
      const { runs, evidence } = await this.stageRunsAndEvidence(workItemId, stageId);
      const evidenceByRun = new Map<string, Array<{ evidenceId: string; pendingReview?: boolean }>>();
      for (const item of evidence) {
        const list = evidenceByRun.get(item.runId) ?? [];
        list.push({ evidenceId: item.evidenceId, pendingReview: item.pendingReview });
        evidenceByRun.set(item.runId, list);
      }
      const stageRefs = workItem.stageRefs[stageId] ?? {};
      const buildVersion = String(
        options?.buildVersion
        ?? stageRefs.buildVersion
        ?? (workItem.stageRefs.__build as Record<string, JsonValue> | undefined)?.version
        ?? 'unbound',
      );
      const rawDecisions = (stageRefs.decisions as Array<Record<string, JsonValue>> | undefined) ?? [];
      const singleHumanNode = stage.humanNodes.length === 1 ? stage.humanNodes[0]?.node : undefined;
      const humanDecisions = rawDecisions
        .filter(entry => entry.decision !== 'reject')
        .map(entry => ({
          node: String(entry.node ?? singleHumanNode ?? ''),
          decisionId: String(entry.decisionId ?? ''),
        }));
      const criticalStages = model.stages
        .filter(candidate => candidate.humanNodes.some(node => node.critical))
        .map(candidate => candidate.stageId);
      const gate = await evaluateGate({
        stageId,
        workItemId,
        mode: this.mode,
        now: this.now(),
        items: stage.machineGates,
        humanNodes: stage.humanNodes,
        runs,
        buildVersion,
        evidenceByRun,
        scenarioIds: workItem.scenarioIds,
        humanDecisions,
        criticalStages,
        itemEvaluators: this.gateItemEvaluators,
      });
      const gateFile = await this.nextStageFile(workItemId, stageId, 'gate');
      await this.writeStageData(workItemId, stageId, gateFile, {
        check: check as unknown as Record<string, JsonValue>,
        gate: gate as unknown as Record<string, JsonValue>,
      });
      const machineItemsPassed = gate.items.every(item => item.status === 'passed' || item.status === 'waived');
      const humansSatisfied = gate.humanNodes.filter(node => node.enabled).every(node => node.status === 'satisfied');
      const passed = check.machinePassed && machineItemsPassed && humansSatisfied && check.humanPending.length === 0;
      if (!passed) {
        const details = [
          ...check.issues,
          ...gate.items.filter(item => item.status !== 'passed' && item.status !== 'waived').map(item => `${item.id}:${item.status}${item.gap ? ` (${item.gap})` : ''}`),
          ...gate.humanNodes.filter(node => node.enabled && node.status === 'pending').map(node => `human node pending: ${node.node}`),
          ...check.humanPending.map(node => `human node pending: ${node}`),
        ];
        await this.audit(AUDIT_ACTIONS.stageGate, `${workItemId}/${stageId}`, currentState, 'gate-failed', details.join('; '), options?.dialogRef);
        this.eventBus.emit('gate.result', { workItemId, stageId, passed: false }, this.now());
        throw new GateFailureError(`${workItemId}/${stageId}`, details.length > 0 ? details : ['exit check failed']);
      }
      assertStageTransition(currentState, 'confirmed');
      workItem.stageStates[stageId] = 'confirmed';
      const refs = (workItem.stageRefs[stageId] ??= {});
      refs.buildVersion = options?.buildVersion ?? refs.buildVersion ?? null;
      refs.exitCheckFile = `process/stages/${workItemId}-${stageId}/${gateFile}.json`;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.stageGate, `${workItemId}/${stageId}`, currentState, 'confirmed', '机器准出通过（§4.2）', options?.dialogRef);
      this.eventBus.emit('gate.result', { workItemId, stageId, passed: true }, this.now());
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: currentState, to: 'confirmed' }, this.now());
      // 基线冻结点后移：工作项验收合并后才冻结（§8.4）；此处不建基线。
      if (index < model.stages.length - 1) {
        await this.advanceWorkItemAfterStageConfirm(workItemId, stageId);
      }
      return { gate, workItem };
    });
  }

  private async advanceWorkItemAfterStageConfirm(workItemId: string, stageId: string): Promise<void> {
    const workItem = this.requireWorkItem(workItemId);
    const { model, index } = this.stageOf(workItemId, stageId);
    const next = WORKITEM_STATE_AFTER_CONFIRM[index];
    if (!next) return;
    if (workItem.state === next) return;
    // 继续修改回流/正常推进均经状态机断言。
    try {
      assertWorkItemTransition(workItem.state, next);
    } catch {
      return;
    }
    const from = workItem.state;
    workItem.state = next;
    workItem.updatedAt = this.now();
    await this.persistWorkItem(workItem);
    await this.audit(AUDIT_ACTIONS.workitemTransition, workItemId, from, next, `stage ${stageId} confirmed`, undefined);
    this.eventBus.emit('workitem.transition', { workItemId, from, to: next }, this.now());
  }

  async skipStage(workItemId: string, stageId: string, reason: string, options?: { dialogRef?: string }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      const { model, stage, index } = this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const critical = stage.humanNodes.some(node => node.critical);
      if (critical) {
        await this.audit(AUDIT_ACTIONS.stageSkipped, `${workItemId}/${stageId}`, undefined, 'forbidden', `skip attempted: ${reason}`, options?.dialogRef);
        throw new SkipForbiddenError(stageId, 'critical human node stages (S01/S05) cannot be skipped by default (§4.4)');
      }
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      assertStageTransition(currentState, 'skipped');
      workItem.stageStates[stageId] = 'skipped';
      const refs = (workItem.stageRefs[stageId] ??= {});
      refs.skipReason = reason;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.stageSkipped, `${workItemId}/${stageId}`, currentState, 'skipped', reason, options?.dialogRef);
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: currentState, to: 'skipped' }, this.now());
      void model; void index;
      return workItem;
    });
  }

  /** 重做：生成新版本，旧版保留（§4.4）；旧引用归档进 stageRefs。 */
  async redoStage(workItemId: string, stageId: string, reason: string, options?: { dialogRef?: string }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      assertStageTransition(currentState, 'not-started');
      const refs = (workItem.stageRefs[stageId] ??= {});
      const history = (refs.redoHistory as Array<Record<string, JsonValue>> | undefined) ?? [];
      history.push({ from: currentState, reason, at: this.now(), dialogRef: options?.dialogRef ?? null });
      refs.redoHistory = history;
      workItem.stageStates[stageId] = 'not-started';
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.stageTransition, `${workItemId}/${stageId}`, currentState, 'not-started', `redo: ${reason}（旧版保留）`, options?.dialogRef);
      this.eventBus.emit('stage.transition', { workItemId, stageId, from: currentState, to: 'not-started' }, this.now());
      return workItem;
    });
  }

  /** 人工接管模式（§5.5：引擎只管状态、版本、评审）。 */
  async setHumanMode(workItemId: string, stageId: string, enabled: boolean, options?: { dialogRef?: string }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      this.stageOf(workItemId, stageId);
      const workItem = this.requireWorkItem(workItemId);
      const currentState = workItem.stageStates[stageId] ?? 'not-started';
      const target = enabled ? 'human-mode' : 'review';
      assertStageTransition(currentState, target as WorkItem['stageStates'][string]);
      workItem.stageStates[stageId] = target;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.humanTakeover, `${workItemId}/${stageId}`, currentState, target, enabled ? '人工接管' : '交回自动环', options?.dialogRef);
      return workItem;
    });
  }

  // ---------- Run / Evidence（§9.3；REQ-013 待复查规则） ----------

  async recordRun(workItemId: string, stageId: string, run: Run): Promise<void> {
    await this.scheduler.enqueue(async () => {
      this.stageOf(workItemId, stageId);
      await this.storage.mkdirp(`process/stages/${workItemId}-${stageId}/runs`);
      await this.storage.writeJson(`process/stages/${workItemId}-${stageId}/runs/${run.runId}.json`, run);
      await this.audit(AUDIT_ACTIONS.runRecorded, `${workItemId}/${stageId}/${run.runId}`, undefined, `result=${run.result}`, `kind=${run.kind} executor=${run.executor}`, undefined);
      this.eventBus.emit('audit.appended', { runId: run.runId }, this.now());
    });
  }

  async recordEvidence(workItemId: string, stageId: string, evidence: Evidence): Promise<void> {
    await this.scheduler.enqueue(async () => {
      this.stageOf(workItemId, stageId);
      await this.storage.mkdirp(`process/stages/${workItemId}-${stageId}/evidence`);
      await this.storage.writeJson(`process/stages/${workItemId}-${stageId}/evidence/${evidence.evidenceId}.json`, evidence);
      await this.audit(AUDIT_ACTIONS.evidenceRecorded, `${workItemId}/${stageId}/${evidence.evidenceId}`, undefined, `run=${evidence.runId}`, `scenario=${evidence.scenarioId ?? '-'} build=${evidence.buildVersion}`, undefined);
    });
  }

  /** 代码或环境变化后：受影响验证证据标记待复查，不得沿用旧通过标记（REQ-013/§8.7）。 */
  async markEvidenceStale(workItemId: string, stageId: string, reason: string): Promise<string[]> {
    return this.scheduler.enqueue(async () => {
      const dir = `process/stages/${workItemId}-${stageId}/evidence`;
      const marked: string[] = [];
      const names = await this.storage.listDir(dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const loaded = await this.storage.readJson<Evidence>(`${dir}/${name}`);
        if (!loaded) continue;
        if (loaded.data.pendingReview) continue;
        loaded.data.pendingReview = true;
        await this.storage.writeJson(`${dir}/${name}`, loaded.data, loaded.revision);
        marked.push(name.slice(0, -5));
      }
      if (marked.length > 0) {
        await this.audit(AUDIT_ACTIONS.evidenceStale, `${workItemId}/${stageId}`, undefined, marked.join(', '), reason, undefined);
        this.eventBus.emit('evidence.stale', { workItemId, stageId, marked }, this.now());
      }
      return marked;
    });
  }

  // ---------- 合并 / 放弃（REQ-014/REQ-016） ----------

  async mergeWorkItem(workItemId: string, options: { integrationRegressionRunId: string; operator: string; dialogRef?: string }): Promise<MergeResult> {
    return this.scheduler.enqueue(async () => {
      const workItem = this.requireWorkItem(workItemId);
      assertWorkItemTransition(workItem.state, 'merged');
      // REQ-016：合并前重查主分支变化并执行集成回归——证据硬要求。
      const regression = await this.findRun(workItemId, options.integrationRegressionRunId);
      if (!regression || regression.result !== 'passed' || regression.kind !== 'test') {
        throw new ValidationError([`merge requires a passed integration regression run: ${options.integrationRegressionRunId}`]);
      }
      let mainCheck = 'main-branch-check not configured (unverified, REQ-016 gap)';
      if (this.mainBranchCheck) {
        const result = await this.mainBranchCheck();
        if (!result.ok) throw new SfError('main-branch-changed', `pre-merge main check failed: ${result.detail}`);
        mainCheck = result.detail;
      }
      const from = workItem.state;
      workItem.state = 'merged';
      workItem.updatedAt = this.now();
      const refs = (workItem.stageRefs.__merge ??= {});
      refs.integrationRegressionRunId = options.integrationRegressionRunId;
      refs.mainCheck = mainCheck;
      refs.operator = options.operator;
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.workitemTransition, workItemId, from, 'merged', `integration regression=${options.integrationRegressionRunId}; ${mainCheck}`, options.dialogRef);
      this.eventBus.emit('workitem.transition', { workItemId, from, to: 'merged' }, this.now());
      return { workItem, integrationRegressionRunId: options.integrationRegressionRunId, mainCheck };
    });
  }

  async abandonWorkItem(workItemId: string, reason: string, options?: { dialogRef?: string }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      const workItem = this.requireWorkItem(workItemId);
      assertWorkItemTransition(workItem.state, 'abandoned');
      const from = workItem.state;
      workItem.state = 'abandoned';
      workItem.stateNote = reason;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.workitemTransition, workItemId, from, 'abandoned', reason, options?.dialogRef);
      this.eventBus.emit('workitem.transition', { workItemId, from, to: 'abandoned' }, this.now());
      return workItem;
    });
  }

  private async findRun(workItemId: string, runId: string): Promise<Run | null> {
    const names = await this.storage.listDir('process/stages').catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith(`${workItemId}-`)) continue;
      const loaded = await this.storage.readJson<Run>(`process/stages/${name}/runs/${runId}.json`).catch(() => null);
      if (loaded) return loaded.data;
    }
    return null;
  }

  // ---------- 预算 / 红线（REQ-017） ----------

  budgetStatus(workItemId: string): BudgetStatus {
    const ledger = this.ledgers.get(workItemId);
    if (!ledger) throw new NotFoundError('budget ledger', workItemId);
    return ledger.status();
  }

  get isPausedByRedline(): boolean {
    return this.redlines.isPaused;
  }

  async reportRedline(workItemId: string, kind: RedlineKind, evidence: string[], options?: { dialogRef?: string }): Promise<void> {
    const at = this.now();
    this.redlines.report(kind, evidence, at, workItemId);
    await this.audit(AUDIT_ACTIONS.redline, workItemId, undefined, `paused: ${kind}`, evidence.join('; '), options?.dialogRef);
    this.eventBus.emit('redline.raised', { workItemId, kind, evidence }, at);
  }

  async resumeAfterRedline(operator: string, reason: string, options?: { dialogRef?: string }): Promise<void> {
    this.redlines.resume();
    await this.audit(AUDIT_ACTIONS.redline, operator, 'paused', 'resumed', reason, options?.dialogRef);
  }

  private assertNotPaused(): void {
    if (this.redlines.isPaused) {
      throw new RedlineError('persistent-failure', ['engine paused by redline; resume or abandon required (REQ-017)']);
    }
  }

  // ---------- 持续检查（§6.6：只报告不自动修改） ----------

  async continuousChecks(): Promise<ContinuousCheckIssue[]> {
    const issues: ContinuousCheckIssue[] = [];
    const now = this.now();
    const thresholdMs = this.reviewStagnationDays * 24 * 3600 * 1000;
    // 1) 评审滞留；2) 已确认版本仍有未决意见。
    const opinionNames = await this.storage.listDir('process/reviews/opinions').catch(() => [] as string[]);
    const openByArtifact = new Map<string, string[]>();
    for (const name of opinionNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<{ opinionId: string; status: string; createdAt: string; artifactId: string; workItemId: string; stageId: string }>(`process/reviews/opinions/${name}`).catch(() => null);
      if (!loaded) continue;
      const opinion = loaded.data;
      if (opinion.status === 'open') {
        const age = Date.parse(now) - Date.parse(opinion.createdAt);
        if (age > thresholdMs) {
          issues.push({ kind: 'review-stagnant', object: opinion.opinionId, detail: `open opinion older than ${this.reviewStagnationDays} days`, severity: 'warn' });
        }
        const list = openByArtifact.get(opinion.artifactId) ?? [];
        list.push(opinion.opinionId);
        openByArtifact.set(opinion.artifactId, list);
      }
    }
    // 3) 基线缺确认记录。
    const baselineNames = await this.storage.listDir('process/baselines').catch(() => [] as string[]);
    for (const name of baselineNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<{ baselineId: string; basis: string }>(`process/baselines/${name}`).catch(() => null);
      if (!loaded || !loaded.data.basis) {
        issues.push({ kind: 'baseline-missing-confirmation', object: loaded?.data.baselineId ?? name, detail: 'baseline without confirmation record', severity: 'warn' });
      }
    }
    // 4) 门禁绕过尝试：阶段 confirmed 但无 gate 文件。
    for (const workItem of this.workItems.values()) {
      for (const [stageId, state] of Object.entries(workItem.stageStates)) {
        if (state !== 'confirmed' && state !== 'baselined' && state !== 'merged') continue;
        const gateFiles = await this.storage.listDir(`process/stages/${workItem.workItemId}-${stageId}`).catch(() => [] as string[]);
        if (!gateFiles.some(file => file.startsWith('gate-'))) {
          issues.push({ kind: 'gate-bypass', object: `${workItem.workItemId}/${stageId}`, detail: 'stage confirmed without gate record', severity: 'warn' });
        }
      }
    }
    // 已确认版本仍有未决意见（按 stageRefs 产物关联粗粒度检查）。
    for (const [artifactId, opinions] of openByArtifact) {
      for (const workItem of this.workItems.values()) {
        for (const [stageId, state] of Object.entries(workItem.stageStates)) {
          if ((state === 'confirmed' || state === 'baselined') && (workItem.stageRefs[stageId]?.artifactId === artifactId)) {
            issues.push({ kind: 'confirmed-with-open-opinions', object: `${workItem.workItemId}/${stageId}`, detail: `confirmed version has open opinions: ${opinions.join(', ')}`, severity: 'warn' });
          }
        }
      }
    }
    // 5) 变更执行后受影响阶段未重评审；6) 合并后未集成回归；7) 旧证据待复查未清零。
    const crNames = await this.storage.listDir('process/changes').catch(() => [] as string[]);
    for (const name of crNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<{ crId: string; status: string }>(`process/changes/${name}`).catch(() => null);
      if (!loaded || loaded.data.status !== 'closed') continue;
      const execution = await this.storage.readJson<{ crId: string; closedAt?: string }>(`process/changes/${name.replace('.json', '')}-execution.json`).catch(() => null);
      if (execution && !execution.data.closedAt) {
        issues.push({ kind: 'change-not-revalidated', object: loaded.data.crId, detail: 'CR closed without execution closure record', severity: 'warn' });
      }
    }
    for (const workItem of this.workItems.values()) {
      if (workItem.state === 'merged') {
        const refs = workItem.stageRefs.__merge ?? {};
        if (!refs.integrationRegressionRunId) {
          issues.push({ kind: 'merge-without-integration-regression', object: workItem.workItemId, detail: 'merged without integration regression record (REQ-016)', severity: 'warn' });
        }
      }
    }
    const stageNames = await this.storage.listDir('process/stages').catch(() => [] as string[]);
    for (const name of stageNames) {
      const evidenceNames = await this.storage.listDir(`process/stages/${name}/evidence`).catch(() => [] as string[]);
      for (const evidenceName of evidenceNames) {
        if (!evidenceName.endsWith('.json')) continue;
        const loaded = await this.storage.readJson<{ evidenceId: string; pendingReview?: boolean }>(`process/stages/${name}/evidence/${evidenceName}`).catch(() => null);
        if (loaded?.data.pendingReview) {
          issues.push({ kind: 'stale-evidence', object: `${name}/${loaded.data.evidenceId}`, detail: 'evidence pending re-review not cleared (REQ-013)', severity: 'warn' });
        }
      }
    }
    return issues;
  }

  // ---------- 内部 ----------

  private async persistWorkItem(workItem: WorkItem): Promise<void> {
    await this.storage.writeJson(`process/workitems/${workItem.workItemId}.json`, workItem);
  }

  private async nextStageFile(workItemId: string, stageId: string, prefix: string): Promise<string> {
    const dir = `process/stages/${workItemId}-${stageId}`;
    const names = await this.storage.listDir(dir).catch(() => [] as string[]);
    let max = 0;
    const pattern = new RegExp(`^${prefix}-(\\d+)\\.json$`);
    for (const name of names) {
      const match = pattern.exec(name);
      if (match && match[1]) max = Math.max(max, Number.parseInt(match[1], 10));
    }
    return `${prefix}-${String(max + 1).padStart(3, '0')}`;
  }

  private async writeStageData(workItemId: string, stageId: string, file: string, data: Record<string, JsonValue>): Promise<void> {
    await this.storage.mkdirp(`process/stages/${workItemId}-${stageId}`);
    await this.storage.writeJson(`process/stages/${workItemId}-${stageId}/${file}.json`, data);
  }

  private async audit(action: string, object: string, before: string | undefined, after: string | undefined, reason: string | undefined, dialogRef: string | undefined): Promise<void> {
    const event: AuditEvent = {
      ts: this.now(),
      actor: this.actor,
      role: this.role,
      action,
      object,
      before: before ?? '',
      after: after ?? '',
      reason: reason ?? '',
      dialogRef: dialogRef ?? '',
    };
    await this.storage.appendAudit(event);
  }

  private buildContext(workItemId: string, stageId: string, model: ProcessModel, stage: StageDef): SfStageContext {
    const workItem = this.requireWorkItem(workItemId);
    const ledger = this.ledgers.get(workItemId);
    return {
      workItemId,
      stageId,
      model,
      stage,
      mode: this.mode,
      workItem,
      now: this.now,
      storage: this.storage,
      eventBus: this.eventBus,
      services: this.services ?? {
        renderTemplate: () => { throw new SfError('services-not-injected', 'StageServices not injected'); },
        saveArtifact: async () => { throw new SfError('services-not-injected', 'StageServices not injected'); },
        addTraceLink: async () => { throw new SfError('services-not-injected', 'StageServices not injected'); },
        readArtifact: async () => null,
        stageDataDir: (wi, st) => `process/stages/${wi}-${st}`,
        computeVerdict: () => { throw new SfError('services-not-injected', 'StageServices not injected'); },
      },
      redline: {
        isPaused: this.redlines.isPaused,
        report: (kind, evidence) => { this.redlines.report(kind, evidence, this.now(), workItemId); },
      },
      budget: {
        status: () => ledger?.status() ?? { within: true, exceededBy: [], options: [] },
        remaining: () => ledger?.remaining() ?? {},
      },
    };
  }

  /** 继续修改回流（预览反馈→S03：previewing→building，附录 A）。 */
  async continueModify(workItemId: string, reason: string, options?: { dialogRef?: string }): Promise<WorkItem> {
    return this.scheduler.enqueue(async () => {
      const workItem = this.requireWorkItem(workItemId);
      assertWorkItemTransition(workItem.state, 'building');
      const from = workItem.state;
      workItem.state = 'building';
      workItem.stateNote = reason;
      workItem.updatedAt = this.now();
      await this.persistWorkItem(workItem);
      await this.audit(AUDIT_ACTIONS.workitemTransition, workItemId, from, 'building', `继续修改回流：${reason}`, options?.dialogRef);
      this.eventBus.emit('workitem.transition', { workItemId, from, to: 'building' }, this.now());
      return workItem;
    });
  }

  /** 供引擎外（适配层）订阅事件。 */
  on(listener: SfEventListener): () => void {
    return this.eventBus.subscribe('*', listener);
  }

  /** 阶段数据读取（Run/Evidence 归集，供门禁与投影）。 */
  async stageRunsAndEvidence(workItemId: string, stageId: string): Promise<{ runs: Run[]; evidence: Evidence[] }> {
    const base = `process/stages/${workItemId}-${stageId}`;
    const runNames = await this.storage.listDir(`${base}/runs`).catch(() => [] as string[]);
    const runs: Run[] = [];
    for (const name of runNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<Run>(`${base}/runs/${name}`).catch(() => null);
      if (loaded) runs.push(loaded.data);
    }
    const evidenceNames = await this.storage.listDir(`${base}/evidence`).catch(() => [] as string[]);
    const evidence: Evidence[] = [];
    for (const name of evidenceNames) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<Evidence>(`${base}/evidence/${name}`).catch(() => null);
      if (loaded) evidence.push(loaded.data);
    }
    return { runs, evidence };
  }
}

/** 阶段确认后的工作项状态推进（waterfall-5：S01→designing、S02→building、S03→verifying、S04→previewing；S05 合并走 mergeWorkItem）。 */
export const WORKITEM_STATE_AFTER_CONFIRM: Array<WorkItemState | undefined> = [
  'designing', 'building', 'verifying', 'previewing', undefined,
];

export type { InputPackage, ExitCheckResult, PostProcessResult, BudgetUsed };
