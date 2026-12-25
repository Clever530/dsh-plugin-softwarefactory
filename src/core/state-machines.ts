/**
 * sf-core · 状态机（附录 A；§6.3 评审；§7.2 CR）。
 * 纯函数：迁移合法性判定；引擎只经此表迁移，分支（skipped/human-mode）显式建模。
 */
import type { CrStatus, StageState, WorkItemState } from './types.js';
import { TransitionError } from './errors.js';

export const WORKITEM_TRANSITIONS: Record<WorkItemState, WorkItemState[]> = {
  'confirming': ['designing', 'abandoned'],
  'designing': ['building', 'abandoned'],
  'building': ['verifying', 'abandoned'],
  'verifying': ['previewing', 'abandoned'],
  'previewing': ['merged', 'building', 'abandoned'],
  'merged': [],
  'abandoned': [],
};

export const STAGE_TRANSITIONS: Record<StageState, StageState[]> = {
  'not-started': ['inputs-ready', 'skipped'],
  'inputs-ready': ['running', 'not-started'],
  'running': ['review', 'confirmed', 'human-mode', 'not-started'],
  'review': ['running', 'confirmed', 'human-mode'],
  'confirmed': ['baselined', 'merged', 'not-started'],
  'baselined': ['merged'],
  'merged': [],
  'skipped': [],
  'human-mode': ['review', 'running'],
};

export const REVIEW_TRANSITIONS: Record<string, string[]> = {
  'draft': ['review-submitted'],
  'review-submitted': ['revising', 'pending-confirmation', 'rejected'],
  'revising': ['resubmitted'],
  'resubmitted': ['pending-confirmation', 'revising', 'rejected'],
  'pending-confirmation': ['confirmed', 'rejected'],
  'confirmed': ['baselined', 'merged'],
  'baselined': ['merged'],
  'merged': [],
  'rejected': ['draft'],
};

export const CR_TRANSITIONS: Record<CrStatus, CrStatus[]> = {
  'draft': ['submitted', 'cancelled', 'shelved'],
  'submitted': ['impact-analysis', 'pending-approval', 'rejected', 'shelved', 'cancelled'],
  'impact-analysis': ['pending-approval', 'shelved', 'cancelled'],
  'pending-approval': ['approved', 'rejected', 'shelved', 'cancelled'],
  'approved': ['executing', 'cancelled'],
  'executing': ['verifying', 'rolled-back'],
  'verifying': ['closed', 'rolled-back'],
  'closed': ['rolled-back'],
  'rejected': [],
  'shelved': ['submitted', 'impact-analysis'],
  'cancelled': [],
  'rolled-back': [],
};

export function canTransition(table: Record<string, string[]>, machine: string, from: string, to: string): boolean {
  const allowed = table[from];
  if (!allowed) throw new TransitionError(machine, from, String(to));
  return allowed.includes(to);
}

export function assertWorkItemTransition(from: WorkItemState, to: WorkItemState): void {
  if (!canTransition(WORKITEM_TRANSITIONS, 'workitem', from, to)) {
    throw new TransitionError('workitem', from, to);
  }
}

export function assertStageTransition(from: StageState, to: StageState): void {
  if (!canTransition(STAGE_TRANSITIONS, 'stage', from, to)) {
    throw new TransitionError('stage', from, to);
  }
}

export function assertReviewTransition(from: string, to: string): void {
  if (!canTransition(REVIEW_TRANSITIONS, 'review', from, to)) {
    throw new TransitionError('review', from, to);
  }
}

export function assertCrTransition(from: CrStatus, to: CrStatus): void {
  if (!canTransition(CR_TRANSITIONS, 'change-request', from, to)) {
    throw new TransitionError('change-request', from, to);
  }
}