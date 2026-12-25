/**
 * sf-domain · PreviewRuntime（设计 §3.3-S05/§3.4：体验版本生命周期——入口/有效期/已知限制/新旧对比；
 * 体验版变更流程 REQ-020/CR-002：PreviewChange 记录、升级规则（触及验收场景/目标边界→拒绝直改升级 CR）、
 * 用户知悉（替换试用中的体验版须提示+旧版保留供对比）、可审计入追溯图；
 * 试用/认可/合并/发布四个独立动作（REQ-014）：合并不自动触发正式发布；正式发布单独授权）。
 */
import type { Preview, PreviewChange, ReviewOpinion } from '../core/types.js';
import { AUDIT_ACTIONS, type StorageAdapter } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { SfError, ValidationError } from '../core/errors.js';
import type { ChangeService } from './change-service.js';
import type { ReviewService } from './review-service.js';

/** 触及验收场景或目标边界的体验版变更：拒绝直改，升级 CR（REQ-020）。 */
export class PreviewChangeEscalationError extends SfError {
  readonly crId: string | null;
  constructor(previewId: string, crId: string | null, reason: string) {
    super('preview-change-escalated', `${previewId}: change touches acceptance scenarios/boundary — direct change refused, escalated to CR: ${crId ?? '(none)'} (${reason})`);
    this.name = 'PreviewChangeEscalationError';
    this.crId = crId;
  }
}

/** 替换试用中的体验版须用户知悉（REQ-020 面板提示+知悉）。 */
export class PreviewAckRequiredError extends SfError {
  constructor(previewId: string) {
    super('preview-ack-required', `${previewId}: user acknowledgment required before replacing an active preview in trial (REQ-020)`);
    this.name = 'PreviewAckRequiredError';
  }
}

export type PreviewChangeTrigger = PreviewChange['trigger'];

export interface PreviewRuntimeOptions {
  actor?: string;
  role?: string;
  now?: () => string;
  changes?: Pick<ChangeService, 'create'>;
  reviews?: Pick<ReviewService, 'addOpinion'>;
  /** 接受合并挂接（引擎 mergeWorkItem；REQ-016 集成回归证据由引擎硬校验）。 */
  onAcceptMerge?: (workItemId: string, options: { integrationRegressionRunId: string; operator: string; dialogRef?: string }) => Promise<unknown>;
  /** 继续修改回流挂接（引擎：previewing→building）。 */
  onContinueModify?: (workItemId: string, reason: string, dialogRef?: string) => Promise<unknown>;
  /** 放弃清理挂接（停止预览/清理临时资源；原版本不受影响）。 */
  onAbandonCleanup?: (previewId: string) => Promise<unknown>;
}

let previewSeq = 0;
let changeSeq = 0;

export class PreviewRuntime {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;
  private readonly changes: PreviewRuntimeOptions['changes'];
  private readonly reviews: PreviewRuntimeOptions['reviews'];
  private readonly onAcceptMerge: PreviewRuntimeOptions['onAcceptMerge'];
  private readonly onContinueModify: PreviewRuntimeOptions['onContinueModify'];
  private readonly onAbandonCleanup: PreviewRuntimeOptions['onAbandonCleanup'];

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: PreviewRuntimeOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-preview-runtime';
    this.role = options?.role ?? 'agent(preview-runtime)';
    this.now = options?.now ?? (() => new Date().toISOString());
    this.changes = options?.changes;
    this.reviews = options?.reviews;
    this.onAcceptMerge = options?.onAcceptMerge;
    this.onContinueModify = options?.onContinueModify;
    this.onAbandonCleanup = options?.onAbandonCleanup;
  }

  private previewPath(previewId: string): string {
    return `process/previews/${previewId}.json`;
  }

  async createPreview(input: {
    workItemId: string;
    buildId: string;
    entry: string;
    validUntil: string;
    knownLimits: string[];
    compareWith?: string;
    previewId?: string;
    dialogRef?: string;
  }): Promise<Preview> {
    const previewId = input.previewId ?? `PV-${String(++previewSeq).padStart(3, '0')}`;
    const preview: Preview = {
      previewId,
      workItemId: input.workItemId,
      buildId: input.buildId,
      entry: input.entry,
      validUntil: input.validUntil,
      knownLimits: input.knownLimits,
      compareWith: input.compareWith,
      feedbackIds: [],
      state: 'active',
      userAcked: false,
      changes: [],
    };
    await this.storage.writeJson(this.previewPath(previewId), preview);
    await this.audit(AUDIT_ACTIONS.previewCreated, previewId, undefined, `build=${input.buildId} entry=${input.entry}`, `workItem=${input.workItemId} validUntil=${input.validUntil}`, input.dialogRef);
    this.eventBus.emit('preview.changed', { previewId, state: 'active' }, this.now());
    return preview;
  }

  async getPreview(previewId: string): Promise<Preview | null> {
    const loaded = await this.storage.readJson<Preview>(this.previewPath(previewId));
    return loaded?.data ?? null;
  }

  /**
   * 体验版变更（旧构建→新构建，REQ-020）：
   * 1) 触及验收场景或目标边界 → 拒绝直改，升级 CR 变更流程（涉及已基线产物，§7.1）；
   * 2) 试用中（active）替换须用户已知悉（面板提示+userAcked），旧版保留供对比；
   * 3) PreviewChange 写入审计并纳入追溯图（体验构建↔反馈↔CR↔Run）。
   */
  async changePreview(input: {
    previewId: string;
    toBuild: string;
    trigger: PreviewChangeTrigger;
    diffSummary: string;
    operator: string;
    /** 变更内容是否触及验收场景或目标边界。 */
    touchesScenarioOrBoundary: boolean;
    affectsScenarioIds?: string[];
    affectsBoundaryRefs?: string[];
    dialogRef?: string;
  }): Promise<{ change: PreviewChange; preview: Preview } | { escalated: true; crId: string | null }> {
    const loaded = await this.storage.readJson<Preview>(this.previewPath(input.previewId));
    if (!loaded) throw new SfError('preview-not-found', `preview not found: ${input.previewId}`);
    const preview = loaded.data;
    const affects = (input.affectsScenarioIds?.length ?? 0) > 0 || (input.affectsBoundaryRefs?.length ?? 0) > 0;
    if (input.touchesScenarioOrBoundary || affects) {
      // 升级规则：拒绝直改、升级 CR（REQ-020）。
      let crId: string | null = null;
      if (this.changes) {
        const cr = await this.changes.create({
          title: `体验版变更触及验收场景/边界：${input.previewId} ${preview.buildId}→${input.toBuild}`,
          description: input.diffSummary,
          requester: input.operator,
          targets: [input.previewId, ...(input.affectsScenarioIds ?? []), ...(input.affectsBoundaryRefs ?? [])],
          reason: `REQ-020 升级规则：变更触及验收场景或目标边界，拒绝直改（${input.trigger}）`,
          riskLevel: 'L2',
          urgency: 'normal',
          attachments: [input.dialogRef ?? ''].filter(Boolean),
          dialogRef: input.dialogRef,
        });
        crId = cr.crId;
      }
      await this.audit(AUDIT_ACTIONS.previewChanged, input.previewId, preview.buildId, 'escalated-to-cr', `trigger=${input.trigger} cr=${crId ?? 'none'}（REQ-020 升级规则）`, input.dialogRef);
      throw new PreviewChangeEscalationError(input.previewId, crId, input.diffSummary.slice(0, 120));
    }
    if (preview.state === 'active' && !preview.userAcked) {
      throw new PreviewAckRequiredError(input.previewId);
    }
    const change: PreviewChange = {
      changeId: `PC-${String(++changeSeq).padStart(3, '0')}`,
      previewId: input.previewId,
      fromBuild: preview.buildId,
      toBuild: input.toBuild,
      trigger: input.trigger,
      diffSummary: input.diffSummary,
      operator: input.operator,
      at: this.now(),
      userAcked: false,
    };
    const from = preview.buildId;
    preview.buildId = input.toBuild;
    preview.changes.push(change);
    preview.userAcked = false;
    await this.storage.writeJson(this.previewPath(input.previewId), preview, loaded.revision);
    await this.audit(AUDIT_ACTIONS.previewChanged, input.previewId, from, input.toBuild, `trigger=${input.trigger} operator=${input.operator} old build retained for comparison`, input.dialogRef);
    this.eventBus.emit('preview.changed', { previewId: input.previewId, fromBuild: from, toBuild: input.toBuild }, change.at);
    return { change, preview };
  }

  /** 用户知悉（面板提示后确认；REQ-020 替换试用中的体验版须用户知悉）。 */
  async ackPreview(previewId: string, user: string, dialogRef?: string): Promise<Preview> {
    const loaded = await this.storage.readJson<Preview>(this.previewPath(previewId));
    if (!loaded) throw new SfError('preview-not-found', `preview not found: ${previewId}`);
    loaded.data.userAcked = true;
    await this.storage.writeJson(this.previewPath(previewId), loaded.data, loaded.revision);
    await this.audit(AUDIT_ACTIONS.previewAck, previewId, 'userAcked=false', 'userAcked=true', `user=${user}`, dialogRef);
    return loaded.data;
  }

  /** 试用反馈一键回流（§7.1：关联体验版本与验收场景，保留上一版供比较）。 */
  async addFeedback(input: {
    previewId: string;
    workItemId: string;
    text: string;
    scenarioId?: string;
    author: string;
    role?: string;
    severity?: ReviewOpinion['severity'];
    dialogRef?: string;
    /** 同时升级为 CR（缺陷/变更）。 */
    escalateToCr?: boolean;
  }): Promise<{ opinion: ReviewOpinion; crId?: string }> {
    const loaded = await this.storage.readJson<Preview>(this.previewPath(input.previewId));
    if (!loaded) throw new SfError('preview-not-found', `preview not found: ${input.previewId}`);
    if (!this.reviews) throw new ValidationError(['feedback requires ReviewService injected']);
    const opinion = await this.reviews.addOpinion({
      workItemId: input.workItemId,
      stageId: 'S05',
      artifactId: input.previewId,
      baseVersion: loaded.data.buildId,
      author: input.author,
      role: input.role ?? 'user(需求方)',
      type: 'preview-feedback',
      severity: input.severity ?? 'L2',
      location: input.previewId,
      content: input.text,
      previewId: input.previewId,
      scenarioId: input.scenarioId,
      dialogRef: input.dialogRef,
    });
    loaded.data.feedbackIds.push(opinion.opinionId);
    await this.storage.writeJson(this.previewPath(input.previewId), loaded.data, loaded.revision);
    await this.audit(AUDIT_ACTIONS.feedback, opinion.opinionId, undefined, `preview=${input.previewId} scenario=${input.scenarioId ?? '-'}`, input.text.slice(0, 120), input.dialogRef);
    // 追溯：体验构建↔反馈（§3.4 纳入 TraceService 由调用方/引擎登记 opinion→preview 链接）。
    let crId: string | undefined;
    if (input.escalateToCr && this.changes) {
      const cr = await this.changes.create({
        title: `体验反馈升级：${opinion.opinionId}（${input.previewId}）`,
        description: input.text,
        requester: input.author,
        targets: [input.previewId, input.scenarioId ?? input.workItemId],
        reason: '体验反馈一键转缺陷/CR（§7.1）',
        riskLevel: 'L2',
        attachments: [opinion.opinionId],
        dialogRef: input.dialogRef,
      });
      crId = cr.crId;
      await this.audit(AUDIT_ACTIONS.feedback, opinion.opinionId, undefined, `cr=${cr.crId}`, '反馈升级 CR', input.dialogRef);
    }
    this.eventBus.emit('preview.changed', { previewId: input.previewId, feedback: opinion.opinionId }, this.now());
    return { opinion, crId };
  }

  /** 接受（认可+合并）：四个独立动作之一；合并不自动触发正式发布（REQ-014）。 */
  async accept(input: {
    workItemId: string;
    previewId: string;
    operator: string;
    integrationRegressionRunId: string;
    dialogRef?: string;
  }): Promise<unknown> {
    if (!this.onAcceptMerge) throw new ValidationError(['accept requires onAcceptMerge hook (engine merge)']);
    const result = await this.onAcceptMerge(input.workItemId, {
      integrationRegressionRunId: input.integrationRegressionRunId,
      operator: input.operator,
      dialogRef: input.dialogRef,
    });
    await this.audit('acceptance.merge', input.previewId, 'previewing', 'merged', `operator=${input.operator} regression=${input.integrationRegressionRunId}；合并不自动触发正式发布（REQ-014）`, input.dialogRef);
    return result;
  }

  /** 继续修改：反馈回流 S03（工作项 previewing→building）。 */
  async continueModify(input: { workItemId: string; previewId: string; reason: string; operator: string; dialogRef?: string }): Promise<unknown> {
    if (!this.onContinueModify) throw new ValidationError(['continueModify requires hook (engine)']);
    const result = await this.onContinueModify(input.workItemId, input.reason, input.dialogRef);
    await this.audit('acceptance.continue', input.previewId, 'previewing', 'building', `operator=${input.operator} reason=${input.reason.slice(0, 120)}`, input.dialogRef);
    return result;
  }

  /** 放弃：停止预览、清理临时资源、保留必要记录；原版本不受影响（REQ-014/SC-007）。 */
  async abandon(input: { previewId: string; operator: string; reason: string; dialogRef?: string }): Promise<Preview> {
    const loaded = await this.storage.readJson<Preview>(this.previewPath(input.previewId));
    if (!loaded) throw new SfError('preview-not-found', `preview not found: ${input.previewId}`);
    loaded.data.state = 'closed';
    await this.storage.writeJson(this.previewPath(input.previewId), loaded.data, loaded.revision);
    if (this.onAbandonCleanup) await this.onAbandonCleanup(input.previewId);
    await this.audit('acceptance.abandon', input.previewId, 'active/replaced', 'closed', `operator=${input.operator} reason=${input.reason.slice(0, 120)}；原版本不受影响（REQ-014）`, input.dialogRef);
    this.eventBus.emit('preview.changed', { previewId: input.previewId, state: 'closed' }, this.now());
    return loaded.data;
  }

  private async audit(action: string, object: string, before: string | undefined, after: string | undefined, reason: string | undefined, dialogRef: string | undefined): Promise<void> {
    const event = {
      ts: this.now(), actor: this.actor, role: this.role, action, object,
      before: before ?? '', after: after ?? '', reason: reason ?? '', dialogRef: dialogRef ?? '',
    };
    await this.storage.appendAudit(event);
  }
}
