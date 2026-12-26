/**
 * 评审与变更流程测试（§6 评审循环；§7 CR 状态机/审批分级/执行验证）。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { ChangeService } from './change-service.js';
import { ReviewService } from './review-service.js';
import { NotFoundError, ValidationError } from '../core/errors.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-review-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function opinionInput(overrides: Record<string, unknown> = {}) {
  return {
    workItemId: 'WI-001', stageId: 'S01', artifactId: 'requirement-card-WI-001', baseVersion: 'v0.1',
    author: 'user', role: 'user(需求方)', type: 'suggestion' as const, severity: 'L2' as const,
    content: '建议补充边界', dialogRef: 'conv:1', ...overrides,
  };
}

describe('评审循环（§6.3/§6.4）', () => {
  it('意见登记→处置（open→adopted）；重复处置拒绝', async () => {
    const reviews = new ReviewService(new FileStorageAdapter(makeRoot()), new EventBus());
    const opinion = await reviews.addOpinion(opinionInput());
    expect(opinion.status).toBe('open');
    const resolved = await reviews.resolveOpinion(opinion.opinionId, {
      status: 'adopted', resolution: '已补充', resolvedBy: 'agent',
    });
    expect(resolved.status).toBe('adopted');
    await expect(reviews.resolveOpinion(opinion.opinionId, { status: 'rejected', resolution: 'x', resolvedBy: 'y' })).rejects.toThrow(ValidationError);
  });

  it('路径 B 修订必须带 revalidate 钩子（自动重跑受影响测试，§6.2）', async () => {
    const reviews = new ReviewService(new FileStorageAdapter(makeRoot()), new EventBus());
    await expect(reviews.recordRevision({
      artifactId: 'card', fromVersion: 'v0.1', toVersion: 'v0.2', path: 'B',
      opinionIds: ['OP-001'], diffSummary: 'x', testEvidenceIds: [], author: 'agent',
    })).rejects.toThrow(ValidationError);
    const revision = await reviews.recordRevision({
      artifactId: 'card', fromVersion: 'v0.1', toVersion: 'v0.2', path: 'B',
      opinionIds: ['OP-001'], diffSummary: 'x', testEvidenceIds: [], author: 'agent',
    }, async () => ['EV-NEW-1', 'EV-NEW-2']);
    expect(revision.testEvidenceIds).toEqual(['EV-NEW-1', 'EV-NEW-2']);
    expect(revision.path).toBe('B');
  });

  it('决定记录留痕（决定人/条件/引用）', async () => {
    const reviews = new ReviewService(new FileStorageAdapter(makeRoot()), new EventBus());
    const decision = await reviews.recordDecision({
      stageId: 'S01', artifactId: 'card', version: 'v1.0', decision: 'confirm-with-conditions',
      decider: 'user', conditions: ['补充回退说明'], dialogRef: 'conv:2',
    });
    expect(decision.decision).toBe('confirm-with-conditions');
    expect(decision.conditions).toEqual(['补充回退说明']);
  });
});

describe('CR 流程（§7.2/§7.5/§7.6）', () => {
  it('主路径：create→submitted→analyze→approve(L2)→execute（下游标待复查）→verify→closed', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const bus = new EventBus();
    const staleCalls: Array<{ workItemId: string; stageId: string }> = [];
    const changes = new ChangeService(storage, bus, {
      markStale: async (workItemId, stageId) => {
        staleCalls.push({ workItemId, stageId });
        return [`EV-${workItemId}-${stageId}`];
      },
    });
    const cr = await changes.create({ title: '调整边界', description: 'd', requester: 'user', targets: ['S01'], reason: 'r', riskLevel: 'L2' });
    expect(cr.status).toBe('draft');
    await changes.transition(cr.crId, 'submitted');
    await changes.analyze(cr.crId, {
      artifactImpacts: ['requirement-card-WI-001'], stageImpacts: ['S01'], requirementImpacts: ['REQ-001'],
      testImpacts: ['SC-001'], conflicts: [], driftAlerts: [],
    });
    expect((await changes.get(cr.crId))?.status).toBe('pending-approval');
    const approved = await changes.approve(cr.crId, { approver: 'user', conclusion: 'approved', basis: '需求方确认' });
    expect(approved.cr.status).toBe('approved');
    const execution = await changes.execute(cr.crId, {
      newVersions: ['requirement-card-WI-001@v1.1'],
      downstreamStages: [{ workItemId: 'WI-001', stageId: 'S04' }],
      executedBy: 'agent',
    });
    expect(execution.downstreamPendingReview).toEqual(['EV-WI-001-S04']);
    expect(staleCalls).toEqual([{ workItemId: 'WI-001', stageId: 'S04' }]);
    const closed = await changes.verify(cr.crId, { verificationRef: 'RUN-REG', verifier: 'user' });
    expect(closed.status).toBe('closed');
  });

  it('未执行不得关闭（§7.7）', async () => {
    const changes = new ChangeService(new FileStorageAdapter(makeRoot()), new EventBus());
    const cr = await changes.create({ title: 't', description: 'd', requester: 'u', targets: [], reason: 'r', riskLevel: 'L1' });
    await expect(changes.verify(cr.crId, { verificationRef: 'x', verifier: 'u' })).rejects.toThrow(ValidationError);
  });

  it('L3 审批要求兼容方案+回退计划（§7.5）', async () => {
    const changes = new ChangeService(new FileStorageAdapter(makeRoot()), new EventBus());
    const cr = await changes.create({ title: 't', description: 'd', requester: 'u', targets: [], reason: 'r', riskLevel: 'L3' });
    await changes.transition(cr.crId, 'submitted');
    await changes.analyze(cr.crId, {
      artifactImpacts: [], stageImpacts: [], requirementImpacts: [], testImpacts: [], conflicts: [],
      rollbackStrategy: '回退到 B1', driftAlerts: [],
    });
    // 缺兼容方案 → 拒绝。
    await expect(changes.approve(cr.crId, { approver: 'lead', conclusion: 'approved', basis: '同意' })).rejects.toThrow(ValidationError);
    // 兼容+回退齐备 → 通过。
    const approved = await changes.approve(cr.crId, {
      approver: 'lead', conclusion: 'approved', basis: '兼容方案已确认', conditions: ['回退到 B1 已演练'],
    });
    expect(approved.cr.status).toBe('approved');
  });

  it('L4 审批要求明确授权记录（§7.5/REQ-017）', async () => {
    const changes = new ChangeService(new FileStorageAdapter(makeRoot()), new EventBus());
    const cr = await changes.create({ title: 't', description: 'd', requester: 'u', targets: [], reason: 'r', riskLevel: 'L4' });
    await changes.transition(cr.crId, 'submitted');
    await changes.analyze(cr.crId, {
      artifactImpacts: [], stageImpacts: [], requirementImpacts: [], testImpacts: [], conflicts: [], driftAlerts: [],
    });
    await expect(changes.approve(cr.crId, { approver: 'lead', conclusion: 'approved', basis: '同意' })).rejects.toThrow(ValidationError);
    const approved = await changes.approve(cr.crId, { approver: 'lead', conclusion: 'approved', basis: '有权人员授权记录 AUTH-9' });
    expect(approved.cr.status).toBe('approved');
  });

  it('状态机非法迁移拒绝（draft 不能直接 approved）', async () => {
    const changes = new ChangeService(new FileStorageAdapter(makeRoot()), new EventBus());
    const cr = await changes.create({ title: 't', description: 'd', requester: 'u', targets: [], reason: 'r', riskLevel: 'L2' });
    await expect(changes.transition(cr.crId, 'approved')).rejects.toThrow();
  });

  it('变更域设置（CR-004/REQ-035）：合法域写入+审计；越域值拒绝；未知 CR 拒绝', async () => {
    const root = makeRoot();
    const storage = new FileStorageAdapter(root);
    const changes = new ChangeService(storage, new EventBus());
    const cr = await changes.create({ title: 't', description: 'd', requester: 'u', targets: [], reason: 'r', riskLevel: 'L2', domains: ['requirement'] });
    expect(cr.domains).toEqual(['requirement']);
    const updated = await changes.setDomains(cr.crId, ['requirement', 'design'], 'conv:dom');
    expect(updated.domains).toEqual(['requirement', 'design']);
    // 审计留痕（before/after domains）。
    const auditText = readFileSync(path.join(root, 'process', 'audit.log'), 'utf8');
    expect(auditText).toContain('domains=requirement,design');
    expect(auditText).toContain('conv:dom');
    // 越域值拒绝。
    await expect(changes.setDomains(cr.crId, ['unknown-domain'])).rejects.toThrow(ValidationError);
    // 未知 CR 拒绝。
    await expect(changes.setDomains('CR-999', ['code'])).rejects.toThrow(NotFoundError);
  });
});