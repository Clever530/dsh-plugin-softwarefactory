/**
 * sf-domain · ChangeService（设计 §3.4/§7：CR 状态机 §7.2、影响分析挂接 §7.4、
 * 按风险分级审批 §7.5（M0 轻量：L0/L1 自动留痕、L2 需求方确认、L3/L4 升级人工）、执行与验证 §7.6）。
 */
import type { ApprovalRecord, ChangeExecution, ChangeRequest, CrStatus, ImpactAnalysis, RiskLevel } from '../core/types.js';
import { AUDIT_ACTIONS, type StorageAdapter } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { assertCrTransition } from '../core/state-machines.js';
import { NotFoundError, ValidationError } from '../core/errors.js';

export interface ChangeServiceOptions {
  actor?: string;
  role?: string;
  now?: () => string;
  /** 下游证据待复查挂接（engine.markEvidenceStale 注入，§7.6）。 */
  markStale?: (workItemId: string, stageId: string, reason: string) => Promise<string[]>;
  /** 基线/产物查询（审批规则用）。 */
  isVersionConfirmed?: (artifactId: string, version: string) => Promise<boolean>;
}

export class ChangeService {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;
  private readonly markStale: ChangeServiceOptions['markStale'];
  private readonly isVersionConfirmed: ChangeServiceOptions['isVersionConfirmed'];

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: ChangeServiceOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-change-service';
    this.role = options?.role ?? 'agent(change-service)';
    this.now = options?.now ?? (() => new Date().toISOString());
    this.markStale = options?.markStale;
    this.isVersionConfirmed = options?.isVersionConfirmed;
  }

  private crPath(crId: string): string {
    return `process/changes/${crId}.json`;
  }

  /**
   * 下一 CR 编号（从既有记录派生——缺陷修复 2026-12-26：原模块级计数器 crSeq 从 0 起，
   * 与既有 CR-001~005（手工富记录）冲突。进程内计数器不持久，重启即归零——派生自存储才可靠）。
   */
  async nextCrId(): Promise<string> {
    const existing = await this.list();
    let max = 0;
    for (const cr of existing) {
      const match = /^CR-(\d+)$/.exec(cr.crId);
      if (match?.[1]) max = Math.max(max, Number.parseInt(match[1], 10));
    }
    return `CR-${String(max + 1).padStart(3, '0')}`;
  }

  async create(spec: {
    crId?: string;
    title: string;
    description: string;
    requester: string;
    targets: string[];
    reason: string;
    urgency?: ChangeRequest['urgency'];
    riskLevel: RiskLevel;
    proposerImpact?: string;
    attachments?: string[];
    workItemId?: string;
    dialogRef?: string;
    /** 变更域（CR-004/设计 §4：变更域排序依据，REQ-035）。 */
    domains?: string[];
    domainsNote?: string;
  }): Promise<ChangeRequest> {
    const crId = spec.crId ?? await this.nextCrId();
    const existing = await this.storage.readJson<ChangeRequest>(this.crPath(crId));
    if (existing) throw new ValidationError([`CR already exists: ${crId}`]);
    const cr: ChangeRequest = {
      crId,
      title: spec.title,
      description: spec.description,
      requester: spec.requester,
      requestedAt: this.now(),
      targets: spec.targets,
      reason: spec.reason,
      urgency: spec.urgency ?? 'normal',
      riskLevel: spec.riskLevel,
      proposerImpact: spec.proposerImpact,
      attachments: spec.attachments,
      status: 'draft',
      ...(spec.domains !== undefined ? { domains: spec.domains } : {}),
      ...(spec.domainsNote !== undefined ? { domainsNote: spec.domainsNote } : {}),
    };
    await this.storage.writeJson(this.crPath(crId), cr);
    await this.audit(AUDIT_ACTIONS.changeRequest, crId, undefined, 'status=draft', `risk=${cr.riskLevel} requester=${cr.requester}`, spec.dialogRef);
    this.eventBus.emit('change.updated', { crId, status: 'draft' }, cr.requestedAt);
    void spec.workItemId;
    return cr;
  }

  async get(crId: string): Promise<ChangeRequest | null> {
    const loaded = await this.storage.readJson<ChangeRequest>(this.crPath(crId));
    return loaded?.data ?? null;
  }

  /**
   * 设置变更域（CR-004/设计 §4，REQ-035：需求提出者工作区变更域排序依据）。
   * 域集合：requirement/design/code/test/acceptance；越域值拒绝。
   */
  async setDomains(crId: string, domains: string[], dialogRef?: string): Promise<ChangeRequest> {
    const loaded = await this.storage.readJson<ChangeRequest>(this.crPath(crId));
    if (!loaded) throw new NotFoundError('change request', crId);
    const knownDomains = ['requirement', 'design', 'code', 'test', 'acceptance'];
    const invalid = domains.filter(domain => !knownDomains.includes(domain));
    if (invalid.length > 0) {
      throw new ValidationError([`${crId}: unknown domains ${invalid.join(',')} (known: ${knownDomains.join(',')})`]);
    }
    const cr = loaded.data;
    const before = cr.domains?.join(',') ?? '—';
    cr.domains = domains;
    await this.storage.writeJson(this.crPath(crId), cr, loaded.revision);
    await this.audit(AUDIT_ACTIONS.changeRequest, crId, `domains=${before}`, `domains=${domains.join(',') || '—'}`, '设置变更域（REQ-035 排序依据）', dialogRef);
    this.eventBus.emit('change.updated', { crId, domains }, this.now());
    return cr;
  }

  async list(): Promise<ChangeRequest[]> {
    const names = await this.storage.listDir('process/changes');
    const result: ChangeRequest[] = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.includes('-impact') || name.includes('-approval') || name.includes('-execution')) continue;
      const loaded = await this.storage.readJson<ChangeRequest>(`process/changes/${name}`);
      if (loaded) result.push(loaded.data);
    }
    return result;
  }

  /** 状态推进（审批/执行/验证走专用方法；此处覆盖 submitted/shelved/cancelled/rejected/rolled-back 等）。 */
  async transition(crId: string, to: CrStatus, reason?: string, dialogRef?: string): Promise<ChangeRequest> {
    const loaded = await this.storage.readJson<ChangeRequest>(this.crPath(crId));
    if (!loaded) throw new NotFoundError('change request', crId);
    const cr = loaded.data;
    assertCrTransition(cr.status, to);
    const from = cr.status;
    cr.status = to;
    await this.storage.writeJson(this.crPath(crId), cr, loaded.revision);
    await this.audit(AUDIT_ACTIONS.changeRequest, crId, `status=${from}`, `status=${to}`, reason ?? '', dialogRef);
    this.eventBus.emit('change.updated', { crId, status: to }, this.now());
    return cr;
  }

  /** 影响分析（§7.4：自动图+漂移；人工确认结论后作为审批与执行输入）。 */
  async analyze(crId: string, impact: Omit<ImpactAnalysis, 'crId' | 'at'>, dialogRef?: string): Promise<ImpactAnalysis> {
    const cr = await this.get(crId);
    if (!cr) throw new NotFoundError('change request', crId);
    if (cr.status !== 'submitted' && cr.status !== 'impact-analysis') {
      throw new ValidationError([`${crId}: analyze requires status submitted/impact-analysis, actual ${cr.status}`]);
    }
    if (cr.status === 'submitted') await this.transition(crId, 'impact-analysis', '影响分析开始', dialogRef);
    const record: ImpactAnalysis = { ...impact, crId, at: this.now() };
    await this.storage.writeJson(`process/changes/${crId}-impact.json`, record);
    // 影响分析完成→待审批（submitted/impact-analysis 两态均可达 pending-approval，§7.2）。
    await this.transition(crId, 'pending-approval', '影响分析完成，待审批', dialogRef);
    await this.audit(AUDIT_ACTIONS.changeRequest, crId, 'impact-analysis', 'pending-approval', `drift=${record.driftAlerts.length} conflicts=${record.conflicts.length}`, dialogRef);
    return record;
  }

  /**
   * 审批（§7.5，M0 轻量）：L0/L1 自动处置并留痕；L2 需求方确认；
   * L3 影响分析+兼容方案+回退计划确认后审批；L4 有权人员明确授权，否则升级人工。
   */
  async approve(
    crId: string,
    input: {
      approver: string;
      conclusion: 'approved' | 'rejected' | 'escalated';
      conditions?: string[];
      basis: string;
      dialogRef?: string;
    },
  ): Promise<{ cr: ChangeRequest; approval: ApprovalRecord }> {
    const cr = await this.get(crId);
    if (!cr) throw new NotFoundError('change request', crId);
    if (cr.status !== 'pending-approval') {
      throw new ValidationError([`${crId}: approve requires status pending-approval, actual ${cr.status}`]);
    }
    const risk = cr.riskLevel;
    const conditions = input.conditions ?? [];
    if (risk === 'L3') {
      const impact = await this.storage.readJson<ImpactAnalysis>(`process/changes/${crId}-impact.json`);
      if (!impact) throw new ValidationError([`${crId}: L3 requires impact analysis (§7.5)`]);
      const hasCompat = conditions.some(condition => condition.includes('兼容')) || input.basis.includes('兼容方案');
      const hasRollback = (impact.data.rollbackStrategy !== undefined && impact.data.rollbackStrategy.length > 0) || conditions.some(condition => condition.includes('回退'));
      if (!hasCompat || !hasRollback) {
        throw new ValidationError([`${crId}: L3 requires compatibility plan and rollback plan confirmed before approval (§7.5)`]);
      }
    }
    if (risk === 'L4' && input.conclusion === 'approved' && !input.basis.includes('授权')) {
      throw new ValidationError([`${crId}: L4 requires explicit authorization record from authorized personnel (§7.5/REQ-017)`]);
    }
    const approval: ApprovalRecord = {
      crId,
      approver: risk === 'L0' || risk === 'L1' ? `auto(${input.approver})` : input.approver,
      decidedAt: this.now(),
      conclusion: input.conclusion,
      conditions: input.conditions,
      basis: input.basis,
    };
    await this.storage.writeJson(`process/changes/${crId}-approval.json`, approval);
    const to: CrStatus = input.conclusion === 'approved' ? 'approved' : input.conclusion === 'rejected' ? 'rejected' : 'pending-approval';
    if (to !== 'pending-approval') await this.transition(crId, to, `审批=${input.conclusion} approver=${approval.approver}`, input.dialogRef);
    await this.audit(AUDIT_ACTIONS.changeApproval, crId, 'pending-approval', to, `risk=${risk} conclusion=${input.conclusion} basis=${input.basis.slice(0, 120)}`, input.dialogRef);
    this.eventBus.emit('change.updated', { crId, approval: input.conclusion }, approval.decidedAt);
    return { cr: (await this.get(crId)) as ChangeRequest, approval };
  }

  /** 执行（§7.6）：按清单修改（新版本）→ 同步追溯 → 受影响下游标「待复查」→ 验证人核对。 */
  async execute(
    crId: string,
    plan: { newVersions: string[]; downstreamStages: Array<{ workItemId: string; stageId: string }>; executedBy: string; dialogRef?: string },
  ): Promise<ChangeExecution> {
    const cr = await this.get(crId);
    if (!cr) throw new NotFoundError('change request', crId);
    if (cr.status !== 'approved') {
      throw new ValidationError([`${crId}: execute requires status approved, actual ${cr.status}`]);
    }
    await this.transition(crId, 'executing', '变更执行开始', plan.dialogRef);
    const downstreamPendingReview: string[] = [];
    if (this.markStale) {
      for (const downstream of plan.downstreamStages) {
        const marked = await this.markStale(downstream.workItemId, downstream.stageId, `CR ${crId} 执行后受影响阶段待复查（§7.6）`);
        downstreamPendingReview.push(...marked);
      }
    }
    const execution: ChangeExecution = {
      crId,
      executedBy: plan.executedBy,
      at: this.now(),
      newVersions: plan.newVersions,
      downstreamPendingReview,
    };
    await this.storage.writeJson(`process/changes/${crId}-execution.json`, execution);
    await this.audit(AUDIT_ACTIONS.changeExecution, crId, 'approved', 'executing', `newVersions=${plan.newVersions.join(',') || '-'}; stale=${downstreamPendingReview.join(',') || '-'}`, plan.dialogRef);
    this.eventBus.emit('change.updated', { crId, status: 'executing' }, execution.at);
    return execution;
  }

  /** 验证与关闭（§7.6/§7.7：已关闭 CR 须有执行与验证记录）。 */
  async verify(crId: string, input: { verificationRef: string; verifier: string; dialogRef?: string }): Promise<ChangeRequest> {
    const cr = await this.get(crId);
    if (!cr) throw new NotFoundError('change request', crId);
    const execution = await this.storage.readJson<ChangeExecution>(`process/changes/${crId}-execution.json`);
    if (!execution) throw new ValidationError([`${crId}: verify requires execution record (§7.7)`]);
    if (cr.status === 'executing') await this.transition(crId, 'verifying', '进入验证', input.dialogRef);
    // 重新读取（transition 写盘后本地对象已过期）。
    const current = await this.get(crId);
    if (!current) throw new NotFoundError('change request', crId);
    if (current.status !== 'verifying') throw new ValidationError([`${crId}: verify requires status verifying, actual ${current.status}`]);
    execution.data.verificationRef = input.verificationRef;
    execution.data.closedAt = this.now();
    await this.storage.writeJson(`process/changes/${crId}-execution.json`, execution.data, execution.revision);
    await this.transition(crId, 'closed', `验证=${input.verificationRef} verifier=${input.verifier}`, input.dialogRef);
    void this.isVersionConfirmed; void current;
    return (await this.get(crId)) as ChangeRequest;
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
