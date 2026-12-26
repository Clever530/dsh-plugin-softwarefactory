/**
 * sf-domain · MaterialPolicy（设计 §3.4/§3.7，CR-004/REQ-036）：资料调用权限矩阵。
 * 各生成步骤白名单（Q9 已裁决=初始聊天为每步基础资料、总则优先，conv:2026-12-26T15:09）：
 *   需求生成={初始聊天}；设计生成={需求，初始聊天}；代码生成={设计}；测试生成={需求，设计}；
 *   验收={体验版，反馈}；变更={CR，基线，历史}。
 * 测试生成默认由设计生成测试用例、不读代码；设计质量不足时放大到代码须用户明确确认（Q10 已裁决按建议）——
 * 留痕于生成任务与 audit.log（MaterialAccessRecord）。越权调用拒绝并记 audit.log（MaterialAccessRecord{step,whitelist,denied,at}）。
 * 执行器 buildTask 按步骤注入白名单构造 AgentTask（§3.3）；适配层按白名单过滤会话上下文与产物引用。
 * 矩阵静态数据在 sf-core/material-matrix（执行器仅可 import core/templates——§11.2）；本服务承载判定与审计逻辑。
 */
import type { StorageAdapter } from '../core/storage-interface.js';
import { AUDIT_ACTIONS } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { ValidationError } from '../core/errors.js';
import {
  MATERIAL_STEP_LABELS, MATERIAL_WHITELIST, withInitialChat,
  type MaterialKind, type MaterialStep,
} from '../core/material-matrix.js';

export { MATERIAL_STEP_LABELS, MATERIAL_WHITELIST, withInitialChat };
export type { MaterialKind, MaterialStep };

export interface MaterialAccessRecord {
  step: MaterialStep;
  whitelist: MaterialKind[];
  requested: MaterialKind[];
  denied: MaterialKind[];
  at: string;
  dialogRef?: string;
  /** 测试生成放大到代码的用户明确确认留痕（Q10）。 */
  expansion?: { userConfirmationRef: string; at: string };
}

export interface MaterialPolicyOptions {
  actor?: string;
  role?: string;
  now?: () => string;
}

const ALL_STEPS = Object.keys(MATERIAL_WHITELIST) as MaterialStep[];

export class MaterialPolicy {
  private readonly storage: StorageAdapter | undefined;
  private readonly eventBus: EventBus | undefined;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;

  constructor(storage?: StorageAdapter, eventBus?: EventBus, options?: MaterialPolicyOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-material-policy';
    this.role = options?.role ?? 'agent(material-policy)';
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  /** 步骤白名单（含初始聊天总则——Q9）。 */
  whitelistFor(step: MaterialStep): MaterialKind[] {
    if (!ALL_STEPS.includes(step)) throw new ValidationError([`MaterialPolicy: unknown step ${step}`]);
    return ['initial-chat', ...MATERIAL_WHITELIST[step]];
  }

  /** 单项放行判定：白名单内或初始聊天（总则优先）。 */
  isAllowed(step: MaterialStep, kind: MaterialKind): boolean {
    return kind === 'initial-chat' || (MATERIAL_WHITELIST[step] as readonly string[]).includes(kind);
  }

  /**
   * 调用检查：requested 中越权项 → 拒绝 + MaterialAccessRecord 审计（append-only）。
   * 返回 denied 非空时 allowed=false——调用方（执行器/适配层）须拒绝该资料访问。
   */
  async check(
    step: MaterialStep,
    requested: MaterialKind[],
    options?: { dialogRef?: string; expansion?: { userConfirmationRef: string } },
  ): Promise<{ allowed: boolean; denied: MaterialKind[]; record?: MaterialAccessRecord }> {
    const whitelist = this.whitelistFor(step);
    // Q10：测试生成放大到代码——用户明确确认即放行（留痕于生成任务与 audit.log）。
    const expansionCodeAllowed = step === 'test-gen' && !!options?.expansion?.userConfirmationRef;
    const denied = requested.filter(kind => !this.isAllowed(step, kind)
      && !(expansionCodeAllowed && kind === 'code'));
    const expansionUsed = expansionCodeAllowed && requested.includes('code');
    if (denied.length === 0) {
      if (expansionUsed) {
        const trace = await this.recordCodeExpansion(options?.expansion?.userConfirmationRef ?? '', options?.dialogRef);
        return { allowed: true, denied: [], record: trace };
      }
      return { allowed: true, denied: [] };
    }
    const at = this.now();
    const record: MaterialAccessRecord = {
      step,
      whitelist: [...whitelist],
      requested: [...requested],
      denied: [...denied],
      at,
      ...(options?.dialogRef !== undefined ? { dialogRef: options.dialogRef } : {}),
      ...(options?.expansion !== undefined ? { expansion: { ...options.expansion, at } } : {}),
    };
    if (this.storage) {
      await this.storage.appendAudit({
        ts: at, actor: this.actor, role: this.role, action: AUDIT_ACTIONS.materialDenied,
        object: `${MATERIAL_STEP_LABELS[step]}（${step}）`,
        before: `whitelist=${whitelist.join(',') || '（仅初始聊天）'}`,
        after: `denied=${denied.join(',')} requested=${requested.join(',')}`,
        reason: '越权资料调用拒绝（REQ-036 资料权限矩阵）',
        dialogRef: options?.dialogRef ?? '',
      });
    }
    this.eventBus?.emit('audit.appended', { action: AUDIT_ACTIONS.materialDenied, object: step }, at);
    return { allowed: false, denied, record };
  }

  /** 测试生成放大到代码的用户明确确认留痕（Q10——留痕于生成任务与 audit.log）。 */
  async recordCodeExpansion(userConfirmationRef: string, dialogRef?: string): Promise<MaterialAccessRecord> {
    const at = this.now();
    const record: MaterialAccessRecord = {
      step: 'test-gen',
      whitelist: [...this.whitelistFor('test-gen')],
      requested: ['requirement', 'design', 'code'],
      denied: [],
      at,
      ...(dialogRef !== undefined ? { dialogRef } : {}),
      expansion: { userConfirmationRef, at },
    };
    if (this.storage) {
      await this.storage.appendAudit({
        ts: at, actor: this.actor, role: this.role, action: AUDIT_ACTIONS.materialExpansion,
        object: '测试生成放大到代码（Q10）',
        before: 'whitelist=requirement,design（默认不读代码）',
        after: `用户明确确认：${userConfirmationRef}；放大={requirement,design,code}`,
        reason: '设计质量不足时放大到代码须用户明确确认（REQ-036/Q10）',
        dialogRef: dialogRef ?? '',
      });
    }
    return record;
  }
}