/**
 * PreviewRuntime 测试（§3.3-S05/REQ-020/CR-002；RC-018；REQ-014 四动作独立）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EventBus } from '../core/events.js';
import { FileStorageAdapter } from '../storage/file-storage.js';
import { ChangeService } from './change-service.js';
import { ReviewService } from './review-service.js';
import {
  PreviewAckRequiredError, PreviewChangeEscalationError, PreviewRuntime,
} from './preview-runtime.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-preview-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function makeRuntime(root: string, hooks: { onAcceptMerge?: (workItemId: string, options: { integrationRegressionRunId: string; operator: string }) => Promise<unknown>; onContinueModify?: (workItemId: string, reason: string) => Promise<unknown> } = {}) {
  const storage = new FileStorageAdapter(root);
  const bus = new EventBus();
  const changes = new ChangeService(storage, bus);
  const reviews = new ReviewService(storage, bus);
  const previews = new PreviewRuntime(storage, bus, {
    changes,
    reviews,
    onAcceptMerge: hooks.onAcceptMerge,
    onContinueModify: hooks.onContinueModify,
  });
  return { storage, bus, changes, reviews, previews };
}

async function makePreview(root: string): Promise<{ previews: PreviewRuntime; previewId: string }> {
  const { previews } = makeRuntime(root);
  const preview = await previews.createPreview({
    workItemId: 'WI-001', buildId: 'build-1', entry: 'dsh-panel', validUntil: '2027-01-01T00:00:00.000Z',
    knownLimits: ['缺移动端'], compareWith: 'build-0',
  });
  return { previews, previewId: preview.previewId };
}

describe('体验版生命周期（§9.3/REQ-020）', () => {
  it('创建：入口/有效期/已知限制/新旧对比齐备', async () => {
    const { previews, previewId } = await makePreview(makeRoot());
    const preview = await previews.getPreview(previewId);
    expect(preview?.state).toBe('active');
    expect(preview?.entry).toBe('dsh-panel');
    expect(preview?.knownLimits).toEqual(['缺移动端']);
    expect(preview?.compareWith).toBe('build-0');
    expect(preview?.userAcked).toBe(false);
  });

  it('RC-018：触及验收场景/边界的变更拒绝直改并升级 CR（CR 真实创建，版本未变）', async () => {
    const root = makeRoot();
    const { previews, changes } = makeRuntime(root);
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'build-1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    await expect(previews.changePreview({
      previewId: preview.previewId, toBuild: 'build-2', trigger: 'feedback', diffSummary: '改了场景断言',
      operator: 'agent', touchesScenarioOrBoundary: true, affectsScenarioIds: ['SC-001'],
    })).rejects.toThrow(PreviewChangeEscalationError);
    const crs = await changes.list();
    expect(crs).toHaveLength(1);
    const stored = await previews.getPreview(preview.previewId);
    expect(stored?.buildId).toBe('build-1'); // 直改被拒，版本未变。
  });

  it('升级时 crId 随错误返回（边界引用同样触发升级）', async () => {
    const root = makeRoot();
    const { previews } = makeRuntime(root);
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'b1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    await expect(previews.changePreview({
      previewId: preview.previewId, toBuild: 'b2', trigger: 'cr', diffSummary: 'd', operator: 'u',
      touchesScenarioOrBoundary: true, affectsBoundaryRefs: ['boundary-1'],
    })).rejects.toSatisfy((err: unknown) => err instanceof PreviewChangeEscalationError && typeof err.crId === 'string' && err.crId.length > 0);
  });

  it('替换试用中版本须用户知悉（REQ-020）：未 ack 拒绝，ack 后成功且旧构建保留在变更记录', async () => {
    const root = makeRoot();
    const { previews } = makeRuntime(root);
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'build-1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    await expect(previews.changePreview({
      previewId: preview.previewId, toBuild: 'build-2', trigger: 'dev-fix', diffSummary: '修复缺陷', operator: 'agent',
      touchesScenarioOrBoundary: false,
    })).rejects.toThrow(PreviewAckRequiredError);
    await previews.ackPreview(preview.previewId, 'user');
    const result = await previews.changePreview({
      previewId: preview.previewId, toBuild: 'build-2', trigger: 'dev-fix', diffSummary: '修复缺陷', operator: 'agent',
      touchesScenarioOrBoundary: false,
    });
    if ('escalated' in result) throw new Error('unexpected escalation');
    expect(result.preview.buildId).toBe('build-2');
    expect(result.change.fromBuild).toBe('build-1');
    expect(result.preview.changes[0]?.fromBuild).toBe('build-1');
    // 变更后重新置为未 ack（替换须再次知悉）。
    expect(result.preview.userAcked).toBe(false);
  });

  it('反馈一键回流：意见登记+关联场景；可升级 CR', async () => {
    const root = makeRoot();
    const { previews, reviews } = makeRuntime(root);
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'b1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    const feedback = await previews.addFeedback({
      previewId: preview.previewId, workItemId: 'WI-001', text: '入口找不到', scenarioId: 'SC-002',
      author: 'user', escalateToCr: true,
    });
    expect(feedback.opinion.type).toBe('preview-feedback');
    expect(feedback.opinion.scenarioId).toBe('SC-002');
    expect(feedback.crId).toBeTruthy();
    const opinions = await reviews.listOpinions({ status: 'open' });
    expect(opinions.some(opinion => opinion.opinionId === feedback.opinion.opinionId)).toBe(true);
    const stored = await previews.getPreview(preview.previewId);
    expect(stored?.feedbackIds).toContain(feedback.opinion.opinionId);
  });

  it('REQ-014 四动作独立：accept 走引擎合并挂接；continue 回流 building；abandon 关闭且原版本不受影响', async () => {
    const root = makeRoot();
    const mergeCalls: string[] = [];
    const continueCalls: string[] = [];
    const { previews } = makeRuntime(root, {
      onAcceptMerge: async (workItemId, options) => {
        mergeCalls.push(`${workItemId}:${options.integrationRegressionRunId}`);
        return { merged: true };
      },
      onContinueModify: async (workItemId, reason) => {
        continueCalls.push(`${workItemId}:${reason}`);
        return { state: 'building' };
      },
    });
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'b1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    await previews.accept({ workItemId: 'WI-001', previewId: preview.previewId, operator: 'user', integrationRegressionRunId: 'RUN-REG' });
    expect(mergeCalls).toEqual(['WI-001:RUN-REG']);
    await previews.continueModify({ workItemId: 'WI-001', previewId: preview.previewId, reason: '需修改', operator: 'user' });
    expect(continueCalls).toEqual(['WI-001:需修改']);
    const abandoned = await previews.abandon({ previewId: preview.previewId, operator: 'user', reason: '不再需要' });
    expect(abandoned.state).toBe('closed');
  });

  it('accept 未挂接引擎 → 明确报错（不静默）', async () => {
    const root = makeRoot();
    const { previews } = makeRuntime(root);
    const preview = await previews.createPreview({ workItemId: 'WI-001', buildId: 'b1', entry: 'e', validUntil: '2027-01-01T00:00:00.000Z', knownLimits: [] });
    await expect(previews.accept({ workItemId: 'WI-001', previewId: preview.previewId, operator: 'u', integrationRegressionRunId: 'R' })).rejects.toThrow();
  });
});
