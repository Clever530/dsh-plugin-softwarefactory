/**
 * sf-domain · ReviewService（设计 §3.4/§6：ReviewOpinion/ReviewDecision/RevisionRecord 实体与状态机 §6.3、
 * 两条修订路径 §6.2（路径 B 自动重跑受影响测试）、闭环完整性检查 §6.6）。
 */
import type { ReviewDecision, ReviewOpinion, RevisionRecord } from '../core/types.js';
import { AUDIT_ACTIONS, type StorageAdapter } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { assertReviewTransition } from '../core/state-machines.js';
import { NotFoundError, ValidationError } from '../core/errors.js';

export type OpinionStatus = ReviewOpinion['status'];

export interface ReviewServiceOptions {
  actor?: string;
  role?: string;
  now?: () => string;
  /** 评审滞留阈值（天，§6.6）。 */
  stagnationDays?: number;
}

let opinionSeq = 0;
let decisionSeq = 0;
let revisionSeq = 0;

export class ReviewService {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;
  private readonly stagnationDays: number;

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: ReviewServiceOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-review-service';
    this.role = options?.role ?? 'agent(review-service)';
    this.now = options?.now ?? (() => new Date().toISOString());
    this.stagnationDays = options?.stagnationDays ?? 7;
  }

  private nextId(prefix: string, seq: () => number): string {
    return `${prefix}-${String(seq() + 1).padStart(3, '0')}`;
  }

  async addOpinion(input: Omit<ReviewOpinion, 'status' | 'createdAt' | 'opinionId'> & { opinionId?: string }): Promise<ReviewOpinion> {
    const opinionId = input.opinionId ?? `OP-${String(++opinionSeq).padStart(3, '0')}`;
    const opinion: ReviewOpinion = { ...input, opinionId, status: 'open', createdAt: this.now() };
    await this.storage.writeJson(`process/reviews/opinions/${opinionId}.json`, opinion);
    await this.audit(AUDIT_ACTIONS.reviewOpinion, opinionId, undefined, `status=open severity=${opinion.severity}`, opinion.content.slice(0, 120), opinion.dialogRef);
    this.eventBus.emit('review.updated', { opinionId, status: 'open' }, opinion.createdAt);
    return opinion;
  }

  async resolveOpinion(
    opinionId: string,
    resolution: { status: Exclude<OpinionStatus, 'open'>; resolution: string; resolvedBy: string; dialogRef?: string },
  ): Promise<ReviewOpinion> {
    const path = `process/reviews/opinions/${opinionId}.json`;
    const loaded = await this.storage.readJson<ReviewOpinion>(path);
    if (!loaded) throw new NotFoundError('review opinion', opinionId);
    const opinion = loaded.data;
    if (opinion.status !== 'open') {
      throw new ValidationError([`${opinionId}: already ${opinion.status}, resolution requires open (§6.3 意见循环)`]);
    }
    const before = opinion.status;
    opinion.status = resolution.status;
    opinion.resolution = resolution.resolution;
    opinion.resolvedBy = resolution.resolvedBy;
    opinion.resolvedAt = this.now();
    await this.storage.writeJson(path, opinion, loaded.revision);
    await this.audit(AUDIT_ACTIONS.reviewOpinion, opinionId, before, opinion.status, resolution.resolution.slice(0, 120), resolution.dialogRef);
    this.eventBus.emit('review.updated', { opinionId, status: opinion.status }, opinion.resolvedAt);
    return opinion;
  }

  async recordDecision(input: Omit<ReviewDecision, 'decidedAt' | 'decisionId'> & { decisionId?: string }): Promise<ReviewDecision> {
    const decisionId = input.decisionId ?? `DE-${String(++decisionSeq).padStart(3, '0')}`;
    const decision: ReviewDecision = { ...input, decisionId, decidedAt: this.now() };
    await this.storage.writeJson(`process/reviews/decisions/${decisionId}.json`, decision);
    await this.audit(AUDIT_ACTIONS.reviewDecision, decisionId, undefined, `decision=${decision.decision} version=${decision.version}`, `decider=${decision.decider}`, decision.dialogRef);
    this.eventBus.emit('review.updated', { decisionId, decision: decision.decision }, decision.decidedAt);
    return decision;
  }

  /**
   * 修订记录（§6.2/§6.4）。路径 B（意见驱动）：revalidate 回调自动重跑受影响测试，
   * 返回的证据 id 写入 testEvidenceIds（逐条回应附「修订后测试证据」）。
   */
  async recordRevision(
    input: Omit<RevisionRecord, 'at' | 'revisionId'> & { revisionId?: string },
    revalidate?: () => Promise<string[]>,
  ): Promise<RevisionRecord> {
    const revisionId = input.revisionId ?? `RV-${String(++revisionSeq).padStart(3, '0')}`;
    let testEvidenceIds = input.testEvidenceIds;
    if (input.path === 'B') {
      if (!revalidate) {
        throw new ValidationError([`${revisionId}: path B requires revalidate hook (auto re-run affected tests, §6.2)`]);
      }
      testEvidenceIds = await revalidate();
    }
    const record: RevisionRecord = { ...input, testEvidenceIds, revisionId, at: this.now() };
    await this.storage.writeJson(`process/reviews/revisions/${revisionId}.json`, record);
    await this.audit(AUDIT_ACTIONS.revision, revisionId, input.fromVersion, input.toVersion, `path=${input.path} opinions=${input.opinionIds.join(',') || '-'}`, input.author);
    this.eventBus.emit('review.updated', { revisionId, path: input.path }, record.at);
    return record;
  }

  async getOpinion(opinionId: string): Promise<ReviewOpinion | null> {
    const loaded = await this.storage.readJson<ReviewOpinion>(`process/reviews/opinions/${opinionId}.json`);
    return loaded?.data ?? null;
  }

  async listOpinions(filter?: { status?: OpinionStatus; workItemId?: string }): Promise<ReviewOpinion[]> {
    const names = await this.storage.listDir('process/reviews/opinions');
    const result: ReviewOpinion[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<ReviewOpinion>(`process/reviews/opinions/${name}`);
      if (!loaded) continue;
      if (filter?.status && loaded.data.status !== filter.status) continue;
      if (filter?.workItemId && loaded.data.workItemId !== filter.workItemId) continue;
      result.push(loaded.data);
    }
    return result;
  }

  /** 闭环完整性检查（§6.6 子集：评审滞留；只报告不自动修改）。 */
  async closureCheck(): Promise<Array<{ kind: 'review-stagnant'; opinionId: string; detail: string }>> {
    const nowMs = Date.parse(this.now());
    const threshold = this.stagnationDays * 24 * 3600 * 1000;
    const opinions = await this.listOpinions({ status: 'open' });
    const issues: Array<{ kind: 'review-stagnant'; opinionId: string; detail: string }> = [];
    for (const opinion of opinions) {
      const age = nowMs - Date.parse(opinion.createdAt);
      if (age > threshold) {
        issues.push({ kind: 'review-stagnant', opinionId: opinion.opinionId, detail: `open for ${Math.floor(age / (24 * 3600 * 1000))} days (> ${this.stagnationDays})` });
      }
    }
    return issues;
  }

  /** 评审状态机推进（§6.3：提交/修订/重提交/待确认/确认/驳回）。 */
  transitionOpinion(opinionId: string, to: string): Promise<ReviewOpinion> {
    return this.schedulerlessTransition(opinionId, to);
  }

  private async schedulerlessTransition(opinionId: string, to: string): Promise<ReviewOpinion> {
    const path = `process/reviews/opinions/${opinionId}.json`;
    const loaded = await this.storage.readJson<ReviewOpinion & { reviewState?: string }>(path);
    if (!loaded) throw new NotFoundError('review opinion', opinionId);
    const from = loaded.data.reviewState ?? 'draft';
    assertReviewTransition(from, to);
    loaded.data.reviewState = to;
    await this.storage.writeJson(path, loaded.data, loaded.revision);
    await this.audit(AUDIT_ACTIONS.reviewOpinion, opinionId, `reviewState=${from}`, `reviewState=${to}`, '评审状态机推进（§6.3）', undefined);
    return loaded.data;
  }

  private async audit(action: string, object: string, before: string | undefined, after: string | undefined, reason: string | undefined, dialogRef: string | undefined): Promise<void> {
    const event = {
      ts: this.now(), actor: this.actor, role: this.role, action, object,
      before: before ?? '', after: after ?? '', reason: reason ?? '', dialogRef: dialogRef ?? '',
    };
    await this.storage.appendAudit(event);
    this.eventBus.emit('audit.appended', { action, object }, event.ts);
  }
}
