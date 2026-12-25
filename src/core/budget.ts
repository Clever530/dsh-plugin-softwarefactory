/**
 * sf-core · 预算控制与红线（§5.5；REQ-017）。
 * 超限暂停并给出选项（继续加预算/缩小范围/人工接管/放弃）；红线立即暂停升级人工，保留证据。
 * budgetUsed 如实累计，不因任何 override 停记（WI-001 预算决定记录）。
 */
import type { Budget, BudgetUsed, RedlineKind } from './types.js';

export interface BudgetStatus {
  within: boolean;
  exceededBy: string[];
  options: string[];
}

export class BudgetLedger {
  readonly limit: Budget;
  used: BudgetUsed;

  constructor(limit: Budget, used?: Partial<BudgetUsed>) {
    this.limit = limit;
    this.used = {
      rounds: used?.rounds ?? 0,
      minutes: used?.minutes ?? 0,
      tokens: used?.tokens ?? null,
      note: used?.note,
    };
  }

  remaining(): { rounds?: number; minutes?: number; tokens?: number | null } {
    return {
      rounds: this.limit.rounds === undefined ? undefined : this.limit.rounds - this.used.rounds,
      minutes: this.limit.minutes === undefined ? undefined : this.limit.minutes - this.used.minutes,
      tokens: this.limit.tokens === undefined || this.used.tokens === null
        ? undefined
        : this.limit.tokens - this.used.tokens,
    };
  }

  /** 消耗一轮（阶段执行/Agent 任务发出各计一轮）。 */
  consumeRound(note?: string): void {
    this.used.rounds += 1;
    if (note) this.used.note = note;
  }

  consumeMinutes(minutes: number, note?: string): void {
    this.used.minutes += minutes;
    if (note) this.used.note = note;
  }

  consumeTokens(tokens: number, note?: string): void {
    this.used.tokens = (this.used.tokens ?? 0) + tokens;
    if (note) this.used.note = note;
  }

  status(): BudgetStatus {
    const exceededBy: string[] = [];
    if (this.limit.rounds !== undefined && this.used.rounds > this.limit.rounds) {
      exceededBy.push(`rounds ${this.used.rounds}/${this.limit.rounds}`);
    }
    if (this.limit.minutes !== undefined && this.used.minutes > this.limit.minutes) {
      exceededBy.push(`minutes ${this.used.minutes}/${this.limit.minutes}`);
    }
    if (this.limit.tokens !== undefined && this.used.tokens !== null && this.used.tokens > this.limit.tokens) {
      exceededBy.push(`tokens ${this.used.tokens}/${this.limit.tokens}`);
    }
    return {
      within: exceededBy.length === 0,
      exceededBy,
      // §5.5：超限暂停并给出选项。
      options: ['continue-with-more-budget', 'reduce-scope', 'human-takeover', 'abandon'],
    };
  }
}

export interface RedlineRecord {
  kind: RedlineKind;
  evidence: string[];
  at: string;
  workItemId?: string;
  /** 升级人工后的处置（保留证据，人工接管）。 */
  escalated: boolean;
}

export class RedlineReporter {
  readonly records: RedlineRecord[] = [];
  private paused = false;

  get isPaused(): boolean {
    return this.paused;
  }

  /** 红线：越权/删除真实数据/扩大权限/目标冲突/持续失败 → 立即暂停升级（REQ-017）。 */
  report(kind: RedlineKind, evidence: string[], at: string, workItemId?: string): RedlineRecord {
    const record: RedlineRecord = { kind, evidence, at, workItemId, escalated: true };
    this.records.push(record);
    this.paused = true;
    return record;
  }

  resume(): void {
    this.paused = false;
  }
}