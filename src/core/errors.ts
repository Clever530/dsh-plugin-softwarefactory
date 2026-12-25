/**
 * sf-core · 类型化错误（升级/拒绝语义显式化：红线、预算、乐观锁、门禁、状态迁移）。
 */
import type { Budget, BudgetUsed, RedlineKind } from './types.js';

export class SfError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = new.target.name;
  }
}

/** revision 乐观锁冲突（§9.4：原子写+乐观锁）。 */
export class RevisionConflictError extends SfError {
  constructor(path: string, expected: number, actual: number) {
    super('revision-conflict', `${path}: expected revision ${expected}, actual ${actual}`);
    this.name = 'RevisionConflictError';
  }
}

/** 状态机非法迁移（附录 A）。 */
export class TransitionError extends SfError {
  constructor(machine: string, from: string, to: string) {
    super('invalid-transition', `${machine}: cannot transition ${from} → ${to}`);
    this.name = 'TransitionError';
  }
}

/** 门禁拒绝（机器门禁不通过；只报告不自动修改 §6.6）。 */
export class GateFailureError extends SfError {
  constructor(stageId: string, details: string[]) {
    super('gate-failed', `${stageId}: gate failed — ${details.join('; ')}`);
    this.name = 'GateFailureError';
  }
}

/** 预算超限（§5.5：暂停并给出选项；REQ-017）。 */
export class BudgetExceededError extends SfError {
  readonly options: string[];
  constructor(used: Partial<BudgetUsed>, limit: Budget) {
    super(
      'budget-exceeded',
      `budget exceeded: used=${JSON.stringify(used)} limit=${JSON.stringify(limit)}`,
    );
    this.name = 'BudgetExceededError';
    this.options = ['continue-with-more-budget', 'reduce-scope', 'human-takeover', 'abandon'];
  }
}

/** 红线触发（§5.5/REQ-017：立即暂停升级人工，保留证据）。 */
export class RedlineError extends SfError {
  readonly kind: RedlineKind;
  readonly evidence: string[];
  constructor(kind: RedlineKind, evidence: string[]) {
    super('redline', `redline raised: ${kind} — ${evidence.join('; ')}`);
    this.name = 'RedlineError';
    this.kind = kind;
    this.evidence = evidence;
  }
}

/** 跳过被禁止（§4.4：S01/S05 关键人工节点默认禁止跳过）。 */
export class SkipForbiddenError extends SfError {
  constructor(stageId: string, reason: string) {
    super('skip-forbidden', `${stageId}: skip forbidden — ${reason}`);
    this.name = 'SkipForbiddenError';
  }
}

export class NotFoundError extends SfError {
  constructor(object: string, id: string) {
    super('not-found', `${object} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends SfError {
  constructor(details: string[]) {
    super('validation', details.join('; '));
    this.name = 'ValidationError';
  }
}
