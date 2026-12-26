/**
 * 组合根测试（createSfRuntime）：装配完整、模型/检查单加载、执行器注册、断点恢复、门禁判定器接线。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSfRuntime } from './runtime.js';
import { GateFailureError } from './core/errors.js';
import { DialogueKit } from './executors/dialogue-kit.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-runtime-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

describe('createSfRuntime 装配', () => {
  it('模型/检查单/执行器齐备；初始状态干净', async () => {
    const root = makeRoot();
    const runtime = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    expect(runtime.model.modelId).toBe('waterfall-5');
    expect(runtime.model.stages).toHaveLength(5);
    // 检查单 33 条（设计说明 v1.3 §5；CR-004/CR-005 后 RC-023~033 覆盖 UI 六模块/SC-017~027 与 JSON 真源）。
    expect(runtime.checklist.items).toHaveLength(33);
    expect(runtime.checklist.items.map(item => item.rcId)).toContain('RC-033');
    expect(runtime.executorIds).toEqual(['w5-s01', 'w5-s02', 'w5-s03', 'w5-s04', 'w5-s05']);
    expect(runtime.engine.isPausedByRedline).toBe(false);
    expect(runtime.engine.listWorkItems()).toHaveLength(0);
    expect(runtime.git).toBeNull();
    expect(runtime.buildRunner).toBeNull();
  });

  it('断点恢复：重启后工作项状态从文件恢复（SC-008）', async () => {
    const root = makeRoot();
    const runtime = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    await runtime.engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: ['SC-001'] });
    // 要素齐备（goal+constraint）→ startStage 输入完整，进入 running。
    await new DialogueKit(runtime.storage).addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-2', kind: 'constraint', text: '约束', source: { dialogRef: 'conv:1' }, status: 'extracted' },
    ]);
    await runtime.engine.startStage('WI-001', 'S01');

    const restarted = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    expect(restarted.engine.getWorkItem('WI-001')?.stageStates.S01).toBe('running');
  });

  it('S01 门禁接线：要素不齐套时 exitStage 拒绝（真实判定器，非默认放行）', async () => {
    const root = makeRoot();
    const runtime = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    // 要素池非空但缺边界/保持不变要素 → 输入完整可进入 running，但要素齐套门禁不通过。
    await new DialogueKit(runtime.storage).addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
    ]);
    await runtime.engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: ['SC-001'] });
    await runtime.engine.startStage('WI-001', 'S01');
    await runtime.engine.submitDraft('WI-001', 'S01', {
      requirementCard: {
        title: 't', goals: 'g', boundaries: 'b', invariants: 'i',
        decisions: [{ item: 'd', status: 'decided' }], defaults: 'd',
        scenarios: [{ scenarioId: 'SC-001', precondition: 'p', action: 'a', expected: 'e', verifyMethod: 'v' }],
      },
    });
    await runtime.engine.recordHumanDecision('WI-001', 'S01', {
      decision: 'confirm', decisionId: 'DE-1', decider: 'user', node: 'confirm-requirements', dialogRef: 'conv:1',
    });
    // 要素池为空（无对话要素）→ s01-elements-complete 判定器 + checkExit 双重拒绝。
    await expect(runtime.engine.exitStage('WI-001', 'S01')).rejects.toThrow(GateFailureError);
  });

  it('S01 全流程：要素齐备 + 人工决定 → exitStage 通过并推进工作项', async () => {
    const root = makeRoot();
    const runtime = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    const { DialogueKit } = await import('./executors/dialogue-kit.js');
    const kit = new DialogueKit(runtime.storage);
    await kit.addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-2', kind: 'constraint', text: '约束', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-3', kind: 'decision', text: '决定', source: { dialogRef: 'conv:1' }, status: 'decided' },
    ]);
    await runtime.engine.createWorkItem({ title: 't', goal: 'g', scope: [], scenarioIds: ['SC-001'] });
    await runtime.engine.startStage('WI-001', 'S01');
    await runtime.engine.submitDraft('WI-001', 'S01', {
      requirementCard: {
        title: 't', goals: 'g', boundaries: 'b', invariants: 'i',
        decisions: [{ item: 'd', status: 'decided' }], defaults: 'd',
        scenarios: [{ scenarioId: 'SC-001', precondition: 'p', action: 'a', expected: 'e', verifyMethod: 'v' }],
      },
    });
    await runtime.engine.recordHumanDecision('WI-001', 'S01', {
      decision: 'confirm', decisionId: 'DE-1', decider: 'user', node: 'confirm-requirements', dialogRef: 'conv:1',
    });
    const { gate, workItem } = await runtime.engine.exitStage('WI-001', 'S01');
    expect(gate.passed).toBe(true);
    expect(gate.items.find(item => item.id === 's01-elements-complete')?.status).toBe('passed');
    expect(workItem.stageStates.S01).toBe('confirmed');
    expect(workItem.state).toBe('designing');
  });
});
