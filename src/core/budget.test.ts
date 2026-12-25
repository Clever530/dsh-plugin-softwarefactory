/**
 * 预算与红线测试（§5.5；REQ-011 预算如实累计、REQ-017 红线即停）。
 */
import { describe, expect, it } from 'vitest';
import { BudgetLedger, RedlineReporter } from './budget.js';

describe('BudgetLedger（§5.5）', () => {
  it('未超限：within=true', () => {
    const ledger = new BudgetLedger({ rounds: 8, minutes: 60, tokens: 200000 });
    ledger.consumeRound('round 1');
    expect(ledger.status().within).toBe(true);
    expect(ledger.remaining().rounds).toBe(7);
  });

  it('轮次超限：exceededBy 如实列明 + 四个选项（继续加预算/缩小范围/人工接管/放弃）', () => {
    const ledger = new BudgetLedger({ rounds: 8 }, { rounds: 9 });
    const status = ledger.status();
    expect(status.within).toBe(false);
    expect(status.exceededBy).toContain('rounds 9/8');
    expect(status.options).toEqual(['continue-with-more-budget', 'reduce-scope', 'human-takeover', 'abandon']);
  });

  it('时长/token 超限分别列明', () => {
    const ledger = new BudgetLedger({ minutes: 10, tokens: 100 }, { minutes: 12, tokens: 150 });
    const status = ledger.status();
    expect(status.exceededBy).toEqual(expect.arrayContaining(['minutes 12/10', 'tokens 150/100']));
  });

  it('budgetUsed 如实累计（consumeMinutes/consumeTokens）', () => {
    const ledger = new BudgetLedger({ rounds: 5, minutes: 30, tokens: 1000 });
    ledger.consumeRound();
    ledger.consumeRound();
    ledger.consumeMinutes(5, 'build');
    ledger.consumeTokens(300);
    expect(ledger.used).toMatchObject({ rounds: 2, minutes: 5 });
    expect(ledger.used.tokens).toBe(300);
  });

  it('tokens 未启用（null）时不计超限', () => {
    const ledger = new BudgetLedger({ rounds: 1, tokens: undefined });
    ledger.consumeRound();
    expect(ledger.status().within).toBe(true);
  });
});

describe('RedlineReporter（REQ-017）', () => {
  it('红线报告→立即暂停，记录升级人工与证据', () => {
    const reporter = new RedlineReporter();
    expect(reporter.isPaused).toBe(false);
    const record = reporter.report('delete-real-data', ['file: process/x', 'op: rm'], '2026-12-26T00:00:00.000Z', 'WI-001');
    expect(reporter.isPaused).toBe(true);
    expect(record.escalated).toBe(true);
    expect(record.kind).toBe('delete-real-data');
    expect(reporter.records).toHaveLength(1);
  });

  it('resume 后恢复（人工处置完成）', () => {
    const reporter = new RedlineReporter();
    reporter.report('unauthorized', ['evidence']);
    reporter.resume();
    expect(reporter.isPaused).toBe(false);
  });

  it('五类红线均可报告（越权/删除真实数据/扩大权限/目标冲突/持续失败）', () => {
    const kinds = ['unauthorized', 'delete-real-data', 'expand-permission', 'goal-conflict', 'persistent-failure'] as const;
    for (const kind of kinds) {
      const reporter = new RedlineReporter();
      reporter.report(kind, ['x'], '2026-12-26T00:00:00.000Z');
      expect(reporter.isPaused).toBe(true);
      expect(reporter.records[0]?.kind).toBe(kind);
    }
  });
});