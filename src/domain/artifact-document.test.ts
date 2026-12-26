/**
 * artifact-document 测试（CR-005/REQ-037：blocks 模型 + MD↔JSON 转换 + 块提取）。
 * 覆盖：解析形状/渲染往返幂等/三类产物块提取规则/文档守卫/迁移构造。
 * 真实产物等价性核验（MD 解析 vs 块提取）在迁移脚本报告中执行（tools/migrate-artifacts-to-json.mjs）。
 */
import { describe, expect, it } from 'vitest';
import {
  blocksToMarkdown, designSpecFromBlocks, documentFromMarkdown, isArtifactDocument,
  markdownToBlocks, recordKindOf, renderDocumentMarkdown, requirementEntriesFromBlocks,
  scenarioEntriesFromBlocks, stripMarkdown, extractTokens, type ArtifactBlock,
} from './artifact-document.js';

const REQ_CARD_MD = [
  '# 需求卡 T-001 v1.0（测试夹具）',
  '',
  '| 字段 | 内容 |',
  '| --- | --- |',
  '| 工作项 | T-001 |',
  '',
  '## 1 目标（REQ-001 ～ REQ-002）与变更增补',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-001 | **第一需求**：做某事 | conv:1 |',
  '| REQ-002 | 第二需求无粗体 | conv:2；CR-003 |',
  '',
  '## 2 边界（REQ-009 ～ REQ-010）',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-009 | 做 | §2.3 |',
  '',
  '## 3 保持不变（REQ-011 ～ REQ-012）',
  '',
  '| 编号 | 需求 | 来源 |',
  '| --- | --- | --- |',
  '| REQ-011 | 不变 | §8.7 |',
  '',
  '## 7 评审要点',
  '',
  '- [ ] 边界清晰',
  '- [x] 验收可观察',
  '',
  '**冻结规则**：用户确认后冻结。',
  '',
].join('\n');

const SCENARIO_MD = [
  '| 编号 | 场景 | 前置条件 | 操作 | 可观察的预期结果 | 验证方法 | 对应 |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| SC-001 | 场景一 | 前置一 | 操作一 | 预期一 | 验证一 | REQ-001、REQ-002/003 |',
  '| SC-002 | 场景二 | 前置二 | 操作二 | 预期二 | 验证二 | SC-001 |',
  '',
].join('\n');

const DESIGN_MD = [
  '## 1 设计概要（已确认约束速览）',
  '',
  '- 约束速览：REQ-001、REQ-002（汇总行不计入设计落点）',
  '- 范围受控（REQ-010）',
  '',
  '## 2 受影响模块分析（greenfield）',
  '',
  '| 模块 | 职责 | 依赖 |',
  '| --- | --- | --- |',
  '| sf-core | 内核职责 | 无 |',
  '| sf-adapters-dsh | 适配职责 | sf-core、sf-domain |',
  '',
  '## 3 实现方案',
  '',
  '### 3.1 数据层（sf-storage）',
  '',
  '存储 JSON（REQ-037）。',
  '',
  '### 3.5 DSH 适配（sf-adapters-dsh）',
  '',
  '- ① 阶段产物（REQ-021）：五阶段列表',
  '- ② 追溯图（REQ-022）：神经网络式',
  '',
  '## 5 回归检查单（覆盖全部验收场景）',
  '',
  '| 编号 | 对应 | 回归项 | 验证方法 |',
  '| --- | --- | --- | --- |',
  '| RC-001 | SC-001、REQ-001 | 回归项一 | 验证一 |',
  '',
].join('\n');

describe('markdownToBlocks 解析', () => {
  it('标题/表格/列表/段落/引用/代码块形状', () => {
    const blocks = markdownToBlocks([
      '# 标题一', '## 1 节', '段落文本。', '',
      '| a | b |', '| --- | --- |', '| 1 | 2 |', '',
      '- 项一', '- 项二', '', '1. 首', '2. 次', '',
      '> 引用行', '> 第二行', '', '```ts', 'const x = 1;', '```', '',
    ].join('\n'));
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, text: '标题一' },
      { kind: 'heading', level: 2, text: '1 节' },
      { kind: 'paragraph', text: '段落文本。' },
      { kind: 'table', headers: ['a', 'b'], rows: [['1', '2']] },
      { kind: 'list', ordered: false, items: ['项一', '项二'], indent: 0, gapAfter: true },
      { kind: 'list', ordered: true, items: ['首', '次'], indent: 0, gapAfter: true },
      { kind: 'quote', text: '引用行\n第二行' },
      { kind: 'code', lang: 'ts', text: 'const x = 1;' },
    ]);
  });

  it('复选框列表项保留 [ ]/[x] 文本', () => {
    const blocks = markdownToBlocks('- [ ] 边界清晰\n- [x] 验收可观察\n');
    expect(blocks).toEqual([{ kind: 'list', ordered: false, items: ['[ ] 边界清晰', '[x] 验收可观察'], indent: 0 }]);
  });

  it('嵌套子列表缩进保留（设计说明 §3.5 等）', () => {
    const md = '- 父项\n  - 子一（REQ-021）\n  - 子二（REQ-022）\n- 父项二\n';
    const blocks = markdownToBlocks(md);
    expect(blocks).toEqual([
      { kind: 'list', ordered: false, items: ['父项'], indent: 0 },
      { kind: 'list', ordered: false, items: ['子一（REQ-021）', '子二（REQ-022）'], indent: 2 },
      { kind: 'list', ordered: false, items: ['父项二'], indent: 0 },
    ]);
    expect(blocksToMarkdown(blocks)).toBe(md.trimEnd());
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
  });

  it('列表块间空行分隔还原（gapAfter）', () => {
    const md = '- 项甲\n\n- 项乙\n';
    const blocks = markdownToBlocks(md);
    expect(blocks).toEqual([
      { kind: 'list', ordered: false, items: ['项甲'], indent: 0, gapAfter: true },
      { kind: 'list', ordered: false, items: ['项乙'], indent: 0 },
    ]);
    expect(blocksToMarkdown(blocks)).toBe('- 项甲\n\n- 项乙');
    expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
  });
});

describe('blocksToMarkdown 渲染往返', () => {
  it('六类块渲染形状', () => {
    const blocks: ArtifactBlock[] = [
      { kind: 'heading', level: 2, text: '1 节' },
      { kind: 'paragraph', text: '段落。' },
      { kind: 'table', headers: ['a', 'b'], rows: [['1', '2']] },
      { kind: 'list', ordered: false, items: ['项一'], gapAfter: true },
      { kind: 'list', ordered: true, items: ['首', '次'] },
      { kind: 'quote', text: '引' },
      { kind: 'code', lang: '', text: 'raw' },
    ];
    expect(blocksToMarkdown(blocks)).toBe([
      '## 1 节', '', '段落。', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '',
      '- 项一', '', '1. 首', '2. 次', '', '> 引', '', '```\nraw\n```',
    ].join('\n'));
    // indent 显式为 0 时渲染不变。
    expect(blocksToMarkdown([{ kind: 'list', ordered: false, items: ['项'], indent: 0 }])).toBe('- 项');
    expect(blocksToMarkdown([{ kind: 'list', ordered: false, items: ['子'], indent: 2 }])).toBe('  - 子');
  });

  it('往返幂等：blocks→MD→blocks 同构（真实夹具）', () => {
    for (const md of [REQ_CARD_MD, SCENARIO_MD, DESIGN_MD]) {
      const blocks = markdownToBlocks(md);
      expect(markdownToBlocks(blocksToMarkdown(blocks))).toEqual(blocks);
    }
  });

  it('导出补尾随换行后与源一致（RC-017 内容与源一致——单行段落夹具）', () => {
    const source = '# 需求卡 v1.0\n\n目标：x\n';
    const blocks = markdownToBlocks(source);
    let rendered = blocksToMarkdown(blocks);
    if (!rendered.endsWith('\n')) rendered += '\n';
    expect(rendered).toBe(source);
  });
});

describe('requirementEntriesFromBlocks（与 MD 解析规则等价）', () => {
  it('编号/名称/分组/正文/来源齐备', () => {
    const entries = requirementEntriesFromBlocks(markdownToBlocks(REQ_CARD_MD));
    expect(entries).toEqual([
      { code: 'REQ-001', name: '第一需求', group: '目标', text: '第一需求：做某事', src: '需求卡 §1（来源 conv:1）' },
      { code: 'REQ-002', name: '第二需求无粗体', group: '增补 · CR-003', text: '第二需求无粗体', src: '需求卡 §1（来源 conv:2；CR-003）' },
      { code: 'REQ-009', name: '做', group: '边界', text: '做', src: '需求卡 §2（来源 §2.3）' },
      { code: 'REQ-011', name: '不变', group: '不变项', text: '不变', src: '需求卡 §3（来源 §8.7）' },
    ]);
  });
});

describe('scenarioEntriesFromBlocks（与 MD 解析规则等价）', () => {
  it('场景表 7 列提取 + 对应编号展开', () => {
    const entries = scenarioEntriesFromBlocks(markdownToBlocks(SCENARIO_MD), true);
    expect(entries).toEqual([
      {
        code: 'SC-001', name: '场景一', corresponds: ['REQ-001', 'REQ-002', 'REQ-003'], frozen: true,
        text: '前置：前置一；操作：操作一；预期：预期一；验证：验证一',
        src: '验收场景 场景表（对应 REQ-001、REQ-002/003）',
      },
      {
        code: 'SC-002', name: '场景二', corresponds: ['SC-001'], frozen: true,
        text: '前置：前置二；操作：操作二；预期：预期二；验证：验证二',
        src: '验收场景 场景表（对应 SC-001）',
      },
    ]);
  });
});

describe('designSpecFromBlocks（与 MD 解析规则等价）', () => {
  it('设计节 des 序号/模块表/RC 表/代码模块（§3.5 圆圈编号）', () => {
    const parsed = designSpecFromBlocks(markdownToBlocks(DESIGN_MD));
    expect(parsed.designSections.map(section => ({ id: section.id, label: section.label }))).toEqual([
      { id: 'des1', label: '§1 设计概要（已确认约束速览）' },
      { id: 'des2', label: '§3.1 数据层' },
      { id: 'des3', label: '§3.5 DSH 适配' },
    ]);
    expect(parsed.modules).toEqual([
      { code: 'sf-core', name: '内核', text: '职责：内核职责。依赖：无。' },
      { code: 'sf-adapters-dsh', name: 'DSH 适配', text: '职责：适配职责。依赖：sf-core、sf-domain。' },
    ]);
    expect(parsed.rcItems).toEqual([
      { rcId: 'RC-001', corresponds: ['REQ-001', 'SC-001'], item: '回归项一', verify: '验证一' },
    ]);
    expect(parsed.codeModules).toEqual([
      { name: '阶段产物', req: 'REQ-021' },
      { name: '追溯图', req: 'REQ-022' },
    ]);
    // §1 节文本 REQ token（约束速览汇总行由 overview.sectionReqTokens 排除——此处验节体含 token）。
    expect(extractTokens(parsed.designSections[0]!.body)).toEqual(['REQ-001', 'REQ-002', 'REQ-010']);
  });
});

describe('文档构造/守卫/渲染', () => {
  it('recordKindOf 派生', () => {
    expect(recordKindOf('需求卡-WI-001')).toBe('requirement-card');
    expect(recordKindOf('验收场景-WI-001')).toBe('acceptance-scenarios');
    expect(recordKindOf('设计说明-WI-001')).toBe('design-spec');
    expect(recordKindOf('other')).toBe('other');
  });

  it('documentFromMarkdown → renderDocumentMarkdown 内容保真（往返）', () => {
    const document = documentFromMarkdown(REQ_CARD_MD, {
      artifactId: '需求卡-T-001', version: 'v1.0', kind: 'confirmed', stageId: 'S01', workItemId: 'T-001',
      frozen: true, createdAt: '2026-12-26T00:00:00.000Z', createdBy: 'test', sourceMd: 'exports/history/S01/需求卡-T-001-v1.0.md',
    });
    expect(document.schemaVersion).toBe(1);
    expect(document.recordType).toBe('requirement-card');
    expect(document.frozen).toBe(true);
    expect(document.sourceMd).toContain('exports/history/');
    expect(isArtifactDocument(document)).toBe(true);
    let rendered = renderDocumentMarkdown(document);
    if (!rendered.endsWith('\n')) rendered += '\n';
    expect(rendered).toBe(REQ_CARD_MD);
  });

  it('isArtifactDocument 守卫拒绝非法形状', () => {
    expect(isArtifactDocument(null)).toBe(false);
    expect(isArtifactDocument({ schemaVersion: 2, artifactId: 'a', version: 'v1.0', stageId: 'S01', workItemId: 'W', frozen: true, createdAt: '', createdBy: '', blocks: [] })).toBe(false);
    expect(isArtifactDocument({ schemaVersion: 1, artifactId: 'a', version: 'v1.0', stageId: 'S01', workItemId: 'W', frozen: true, createdAt: '', createdBy: '', blocks: [{ kind: 'unknown' }] })).toBe(false);
  });

  it('stripMarkdown/extractTokens 行为不变（自 overview 移入）', () => {
    expect(stripMarkdown('**粗**与`码`')).toBe('粗与码');
    expect(extractTokens('REQ-012/013')).toEqual(['REQ-012', 'REQ-013']);
    expect(extractTokens('SC-001~SC-003')).toEqual(['SC-001', 'SC-002', 'SC-003']);
  });
});