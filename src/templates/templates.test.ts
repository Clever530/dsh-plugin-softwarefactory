/**
 * 模板数据测试（§4.6 过程模型为数据定义；检查单覆盖；模板渲染）。
 */
import { describe, expect, it } from 'vitest';
import {
  listTemplateIds, loadProcessModel, loadRegressionChecklist, renderTemplate,
  validateChecklistCoverage, validateModelExecutorBindings, validateRequirementCoverage, validateTemplateReferences,
  type RegressionItem, type TemplateProcessModel,
} from './index.js';

describe('waterfall-5 过程模型（§4.2/§4.6）', () => {
  const model = loadProcessModel();

  it('五阶段齐备且有序（S01→S05）', () => {
    expect(model.stages.map(stage => stage.stageId)).toEqual(['S01', 'S02', 'S03', 'S04', 'S05']);
  });

  it('执行器绑定 w5-s01..w5-s05（§11.3）', () => {
    expect(model.stages.map(stage => stage.executorId)).toEqual(['w5-s01', 'w5-s02', 'w5-s03', 'w5-s04', 'w5-s05']);
  });

  it('关键人工节点：S01 confirm-requirements / S05 acceptance-decision（critical，§4.4）', () => {
    const s01 = model.stages[0];
    const s05 = model.stages[4];
    expect(s01?.humanNodes.some(node => node.node === 'confirm-requirements' && node.critical)).toBe(true);
    expect(s05?.humanNodes.some(node => node.node === 'acceptance-decision' && node.critical)).toBe(true);
  });

  it('机器门禁项齐备（S01 要素齐套/S02 覆盖+依赖+范围/S03 构建+自测+无红线/S04 分层/S05 集成回归）', () => {
    const gateIds = model.stages.flatMap(stage => stage.machineGates.map(gate => gate.id));
    expect(gateIds).toContain('s01-elements-complete');
    expect(gateIds).toContain('s02-scenario-coverage');
    expect(gateIds).toContain('s02-requirement-coverage');
    expect(gateIds).toContain('s02-dependency-direction');
    expect(gateIds).toContain('s02-scope');
    expect(gateIds).toContain('s03-build');
    expect(gateIds).toContain('s03-selftest');
    expect(gateIds).toContain('s03-no-redline');
    expect(gateIds).toContain('s04-static');
    expect(gateIds).toContain('s04-unit');
    expect(gateIds).toContain('s04-integration');
    expect(gateIds).toContain('s04-scenario');
    expect(gateIds).toContain('s05-integration-regression');
  });

  it('模板引用校验通过（outputs 均有模板）', () => {
    expect(validateTemplateReferences(model)).toEqual([]);
  });

  it('执行器绑定校验：缺失绑定如实报错（§11.3 快速失败）', () => {
    expect(validateModelExecutorBindings(model, ['w5-s01', 'w5-s02', 'w5-s03', 'w5-s04', 'w5-s05'])).toEqual([]);
    const problems = validateModelExecutorBindings(model, ['w5-s01', 'w5-s02']);
    expect(problems.length).toBe(3);
  });
});

describe('回归检查单（§4.2 检查单覆盖）', () => {
  const checklist = loadRegressionChecklist();

  it('RC-001..RC-033 齐备且编号唯一（设计 v1.3 §5；CR-004/CR-005 后 RC-023~033 覆盖 UI 六模块与 JSON 真源）', () => {
    expect(checklist.items).toHaveLength(33);
    const ids = checklist.items.map(item => item.rcId);
    expect(new Set(ids).size).toBe(33);
    expect(ids[0]).toBe('RC-001');
    expect(ids[17]).toBe('RC-018');
    expect(ids[21]).toBe('RC-022');
    expect(ids[32]).toBe('RC-033');
    // CR-001~CR-005 增补后覆盖 SC-001~SC-027（验收场景 v1.5，27/27）。
    const scCovered = new Set<string>();
    for (const item of checklist.items) {
      for (const ref of item.corresponds) {
        if (/^SC-\d{3}$/.test(ref)) scCovered.add(ref);
      }
    }
    for (let i = 1; i <= 27; i += 1) {
      expect(scCovered.has(`SC-${String(i).padStart(3, '0')}`)).toBe(true);
    }
  });

  it('每条检查单有对应引用（corresponds 非空——期望集派生基础）', () => {
    for (const item of checklist.items) {
      expect(item.corresponds.length).toBeGreaterThan(0);
    }
  });

  it('validateChecklistCoverage：缺失场景如实列明', () => {
    const items: RegressionItem[] = [
      { rcId: 'RC-001', corresponds: ['SC-001'], item: 'x', verify: 'y' },
    ];
    const coverage = validateChecklistCoverage({ checklistId: 't', source: 'test', items }, ['SC-001', 'SC-002']);
    expect(coverage.missing).toEqual(['SC-002']);
    expect(coverage.covered).toContain('SC-001');
  });

  it('validateRequirementCoverage：REQ 落点检查', () => {
    const items: RegressionItem[] = [
      { rcId: 'RC-001', corresponds: ['REQ-001'], item: 'x', verify: 'y' },
      { rcId: 'RC-002', corresponds: ['REQ-003'], item: 'x', verify: 'y' },
    ];
    const coverage = validateRequirementCoverage({ checklistId: 't', source: 'test', items }, ['REQ-001', 'REQ-002', 'REQ-003']);
    expect(coverage.missing).toEqual(['REQ-002']);
  });
});

describe('MD 模板渲染', () => {
  it('四个模板齐备', () => {
    expect(listTemplateIds().sort()).toEqual(['acceptance-record', 'design-spec', 'requirement-card', 'test-report']);
  });

  it('需求卡模板渲染含全部章节与场景表', () => {
    const rendered = renderTemplate('requirement-card', {
      workItemId: 'WI-001', version: 'v0.1', title: '测试工作项', processModel: 'waterfall-5',
      mode: 'standard', riskLevel: 'L2', versionStatus: '草案', author: 'agent', dialogRef: 'conv:1',
      goals: '目标文本', boundaries: '边界文本', invariants: '不变量文本', decisions: '决定文本',
      defaults: '默认值文本', scenarios: '| SC-001 | p | a | e | v |', reviewPoints: '要点',
      revisionHistory: '历史',
    });
    expect(rendered).toContain('WI-001');
    expect(rendered).toContain('v0.1');
    expect(rendered).toContain('目标文本');
    expect(rendered).toContain('SC-001');
  });

  it('缺值报错（不静默渲染半截模板）', () => {
    expect(() => renderTemplate('requirement-card', { workItemId: 'WI-001' })).toThrow();
  });

  it('不存在的模板 id 报错', () => {
    expect(() => renderTemplate('nope', {})).toThrow();
  });
});