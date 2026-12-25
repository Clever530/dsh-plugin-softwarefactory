/**
 * 状态机测试（附录 A；§6.3/§7.2）。
 */
import { describe, expect, it } from 'vitest';
import {
  assertCrTransition, assertReviewTransition, assertStageTransition, assertWorkItemTransition,
  CR_TRANSITIONS, STAGE_TRANSITIONS, WORKITEM_TRANSITIONS,
} from './state-machines.js';
import { TransitionError } from './errors.js';

describe('工作项状态机（附录 A）', () => {
  it('瀑布主路径合法：confirming→designing→building→verifying→previewing→merged', () => {
    const path: Array<[string, string]> = [
      ['confirming', 'designing'], ['designing', 'building'], ['building', 'verifying'],
      ['verifying', 'previewing'], ['previewing', 'merged'],
    ];
    for (const [from, to] of path) expect(() => assertWorkItemTransition(from as never, to as never)).not.toThrow();
  });

  it('继续修改回流 previewing→building 合法', () => {
    expect(() => assertWorkItemTransition('previewing', 'building')).not.toThrow();
  });

  it('跳跃迁移非法（confirming 不能直接 building）', () => {
    expect(() => assertWorkItemTransition('confirming', 'building')).toThrow(TransitionError);
  });

  it('merged/abandoned 是终态', () => {
    expect(WORKITEM_TRANSITIONS.merged).toEqual([]);
    expect(WORKITEM_TRANSITIONS.abandoned).toEqual([]);
    expect(() => assertWorkItemTransition('merged', 'building')).toThrow(TransitionError);
  });
});

describe('阶段状态机（附录 A）', () => {
  it('主路径合法', () => {
    expect(() => assertStageTransition('not-started', 'inputs-ready')).not.toThrow();
    expect(() => assertStageTransition('inputs-ready', 'running')).not.toThrow();
    expect(() => assertStageTransition('running', 'review')).not.toThrow();
    expect(() => assertStageTransition('review', 'confirmed')).not.toThrow();
    expect(() => assertStageTransition('confirmed', 'merged')).not.toThrow();
  });

  it('人工接管分支显式建模（running↔human-mode↔review）', () => {
    expect(() => assertStageTransition('running', 'human-mode')).not.toThrow();
    expect(() => assertStageTransition('human-mode', 'review')).not.toThrow();
    expect(() => assertStageTransition('human-mode', 'running')).not.toThrow();
  });

  it('skipped 是终态（重做须先回 not-started 之外——redo 走 not-started 重建）', () => {
    expect(STAGE_TRANSITIONS.skipped).toEqual([]);
    expect(() => assertStageTransition('skipped', 'running')).toThrow(TransitionError);
  });

  it('未达 running 不能直接 confirmed（防门禁绕过）', () => {
    expect(() => assertStageTransition('not-started', 'confirmed')).toThrow(TransitionError);
    expect(() => assertStageTransition('inputs-ready', 'confirmed')).toThrow(TransitionError);
  });
});

describe('评审状态机（§6.3）', () => {
  it('路径 B：意见驱动修订后重提交', () => {
    expect(() => assertReviewTransition('draft', 'review-submitted')).not.toThrow();
    expect(() => assertReviewTransition('review-submitted', 'revising')).not.toThrow();
    expect(() => assertReviewTransition('revising', 'resubmitted')).not.toThrow();
    expect(() => assertReviewTransition('resubmitted', 'pending-confirmation')).not.toThrow();
    expect(() => assertReviewTransition('pending-confirmation', 'confirmed')).not.toThrow();
  });

  it('rejected 回到 draft 重做', () => {
    expect(() => assertReviewTransition('rejected', 'draft')).not.toThrow();
  });
});

describe('CR 状态机（§7.2）', () => {
  it('主路径：draft→submitted→impact-analysis→pending-approval→approved→executing→verifying→closed', () => {
    const path: Array<[string, string]> = [
      ['draft', 'submitted'], ['submitted', 'impact-analysis'], ['impact-analysis', 'pending-approval'],
      ['pending-approval', 'approved'], ['approved', 'executing'], ['executing', 'verifying'],
      ['verifying', 'closed'],
    ];
    for (const [from, to] of path) expect(() => assertCrTransition(from as never, to as never)).not.toThrow();
  });

  it('shelved 可重新提交（挂起不是终态）', () => {
    expect(() => assertCrTransition('shelved', 'submitted')).not.toThrow();
    expect(CR_TRANSITIONS.shelved).toContain('impact-analysis');
  });

  it('closed 不可回退到执行（只可 rolled-back）', () => {
    expect(CR_TRANSITIONS.closed).toEqual(['rolled-back']);
    expect(() => assertCrTransition('closed', 'executing')).toThrow(TransitionError);
  });
});