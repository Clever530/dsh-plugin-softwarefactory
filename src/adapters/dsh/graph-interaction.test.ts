/**
 * 追溯图交互纯逻辑测试（CR-003/REQ-022/RC-020；WP3「图布局、点击关联」）。
 * 语义定稿来源：docs/过程总览-UI预览-v0.6.html（用户确认稿）——
 * 一跳高亮/同向级联（交叉关联不点亮）/下级全量（传递下游闭包 ∪ 一跳/级联集，
 * 2026-12-26 追加修订：不取消上级选择）/边高亮/列布局确定性。
 * 期望集由测试夹具派生（小型确定性图），不硬编码真实工程数量。
 */
import { describe, expect, it } from 'vitest';
import {
  buildAdjacency, descClosure, edgeHighlight, graphViewBox, hopSet, mergeHighlight,
  layoutGraphNodes, DEFAULT_GRAPH_COLUMNS,
  nodeFullClosure, upClosure,
} from './graph-interaction.js';

// 夹具图：治理层 w1/b1；需求层 r1/r2；场景层 s1；设计层 d1；代码层 c1；回归层 t1/e1。
// 边：w1→b1（治理），b1→r1（纳入），r1→s1（验收），r2→s1（验收），s1→t1（回归），d1→c1（实现），e1→w1（证据）。
const NODE_IDS = ['w1', 'b1', 'r1', 'r2', 's1', 'd1', 'c1', 't1', 'e1'];
const EDGES = [
  { from: 'w1', to: 'b1', rel: '基线对象' },
  { from: 'b1', to: 'r1', rel: '纳入', ink: true },
  { from: 'r1', to: 's1', rel: '验收' },
  { from: 'r2', to: 's1', rel: '验收' },
  { from: 's1', to: 't1', rel: '回归' },
  { from: 'd1', to: 'c1', rel: '实现', planned: true },
  { from: 'e1', to: 'w1', rel: 'S02 准出证据' },
];

describe('buildAdjacency', () => {
  it('双向邻接：方向标注正确（from→to 记 down/up）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    expect(adjacency['r1']?.some(item => item.other === 's1' && item.dir === 'down')).toBe(true);
    expect(adjacency['s1']?.some(item => item.other === 'r1' && item.dir === 'up')).toBe(true);
    expect(adjacency['s1']?.some(item => item.other === 'r2' && item.dir === 'up')).toBe(true);
  });

  it('防御：端点不在节点集的边被跳过（查询可用性优先）', () => {
    const adjacency = buildAdjacency(['r1'], [{ from: 'r1', to: 'ghost', rel: 'x' }]);
    expect(adjacency['r1']).toEqual([]);
  });

  it('planned/ink 标记透传', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    expect(adjacency['d1']?.[0]?.planned).toBe(true);
    expect(adjacency['b1']?.some(item => item.ink === true)).toBe(true);
  });
});

describe('hopSet（一跳 + 同向级联）', () => {
  it('cascade=false：仅直连一跳', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = hopSet(adjacency, 's1', false);
    expect(Object.keys(set).sort()).toEqual(['r1', 'r2', 's1', 't1']);
    expect(set['s1']).toBe(0);
    expect(set['r1']).toBe(1);
    expect(set['t1']).toBe(1);
  });

  it('cascade=true：沿同向延伸二跳（下游链 s1→t1；上游链 b1→w1）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = hopSet(adjacency, 'r1', true);
    // r1 一跳：b1（up，经 b1→r1）、s1（down，经 r1→s1）
    expect(set['s1']).toBe(1);
    expect(set['b1']).toBe(1);
    // 同向级联：s1（down 项）的 down 邻接 t1 → 二跳；b1（up 项）的 up 邻接 w1（经 w1→b1）→ 二跳
    expect(set['t1']).toBe(2);
    expect(set['w1']).toBe(2);
    // r2 是 s1 的上游（交叉方向：s1 项为 down，不沿 up 延伸）→ 不点亮
    expect(set['r2']).toBeUndefined();
  });

  it('v0.5 反馈④语义：前向节点的后向节点（交叉关联）不点亮', () => {
    // p→q（q 的上游 p）、q→r（q 的下游 r）、p→x（p 的下游 x，与 q 无直接边）。
    // 从 q 看：p（up 项）与 r（down 项）一跳；级联只沿同向——p 的 up 邻接无、r 的 down 邻接无；
    // x 是 p（上游方向项）的下游节点 =「前向节点的后向节点」交叉关联 → 不点亮。
    const crossEdges = [
      { from: 'p', to: 'q', rel: '验收' },
      { from: 'q', to: 'r', rel: '验收' },
      { from: 'p', to: 'x', rel: '回归' },
    ];
    const adjacency = buildAdjacency(['q', 'p', 'r', 'x'], crossEdges);
    const set = hopSet(adjacency, 'q', true);
    expect(set['p']).toBe(1);
    expect(set['r']).toBe(1);
    expect(set['x']).toBeUndefined();
  });
});

describe('descClosure（下级全量 · 传递下游闭包）', () => {
  it('r1 闭包：r1→s1→t1（只沿 down）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = descClosure(adjacency, 'r1');
    expect(Object.keys(set).sort()).toEqual(['r1', 's1', 't1']);
  });

  it('上游方向不入闭包（s1 闭包不含 r1/r2）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = descClosure(adjacency, 's1');
    expect(Object.keys(set).sort()).toEqual(['s1', 't1']);
  });

  it('环安全：自环/互环不死循环', () => {
    const adjacency = buildAdjacency(['a', 'b'], [
      { from: 'a', to: 'a', rel: 'x' },
      { from: 'a', to: 'b', rel: 'y' },
      { from: 'b', to: 'a', rel: 'z' },
    ]);
    const set = descClosure(adjacency, 'a');
    expect(set['a']).toBe(0);
    expect(set['b']).toBe(1);
  });
});

describe('mergeHighlight（下级全量追加语义 · 用户确认 2026-12-26）', () => {
  it('hopSet ∪ descClosure：保留上级、追加传递下游', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    // 选中 r1：一跳 {r1,b1,s1}（b1 为上级）；闭包 {r1,s1,t1}（t1 为传递下游）。
    const merged = mergeHighlight(hopSet(adjacency, 'r1', false), descClosure(adjacency, 'r1'));
    expect(Object.keys(merged).sort()).toEqual(['b1', 'r1', 's1', 't1']);
    expect(merged['r1']).toBe(0);
    expect(merged['b1']).toBe(1); // 上级选择保留（base 跳数优先）
    expect(merged['t1']).toBe(1); // 传递下游追加
  });

  it('mergeHighlight：base 值优先、extra 只补缺失成员', () => {
    const merged = mergeHighlight({ a: 0, b: 1 }, { a: 9, b: 2, c: 3 });
    expect(merged).toEqual({ a: 0, b: 1, c: 3 });
  });
});

describe('nodeFullClosure（节点全量 · 用户确认 2026-12-26）', () => {
  it('全部上级+全部下级都选择（传递上下游）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    // 链 w1→b1→r1→s1→t1，另有 r2→s1 交叉验收边、e1→w1 证据边（w1 的上游）。
    expect(Object.keys(nodeFullClosure(adjacency, 'r1')).sort()).toEqual(['b1', 'e1', 'r1', 's1', 't1', 'w1']);
    expect(Object.keys(nodeFullClosure(adjacency, 's1')).sort()).toEqual(['b1', 'e1', 'r1', 'r2', 's1', 't1', 'w1']);
  });

  it('upClosure 传递上游且环安全', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    expect(Object.keys(upClosure(adjacency, 's1')).sort()).toEqual(['b1', 'e1', 'r1', 'r2', 's1', 'w1']);
    const cyclic = buildAdjacency(['a', 'b'], [
      { from: 'a', to: 'b', rel: 'x' },
      { from: 'b', to: 'a', rel: 'y' },
    ]);
    expect(Object.keys(upClosure(cyclic, 'a')).sort()).toEqual(['a', 'b']);
  });
});

describe('edgeHighlight', () => {
  it('无选择：不高亮不淡化', () => {
    const result = edgeHighlight(EDGES, null, null);
    expect(result.highlighted).toEqual([]);
    expect(result.dimmed).toEqual([]);
  });

  it('选中 s1：incident 边（r1→s1/r2→s1/s1→t1）高亮，其余淡化', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = hopSet(adjacency, 's1', false);
    const result = edgeHighlight(EDGES, set, 's1');
    // incident：index 2（r1→s1）、3（r2→s1）、4（s1→t1）
    expect(result.highlighted.sort()).toEqual([2, 3, 4]);
    expect(result.dimmed.sort()).toEqual([0, 1, 5, 6]);
  });

  it('两端都在集合内的边高亮（级联集合）', () => {
    const adjacency = buildAdjacency(NODE_IDS, EDGES);
    const set = hopSet(adjacency, 'r1', true); // r1/s1/t1/b1...
    const result = edgeHighlight(EDGES, set, 'r1');
    // s1→t1（index 4）两端都在集合（s1、t1）→ 高亮（即使非 incident）
    expect(result.highlighted).toContain(4);
  });
});

describe('layoutGraphNodes（列布局确定性）', () => {
  const nodes = [
    { id: 'w1', type: 'workitem' }, { id: 'b1', type: 'baseline' }, { id: 'cr1', type: 'cr' },
    { id: 'r2', type: 'req' }, { id: 'r1', type: 'req' },
    { id: 's1', type: 'sc' }, { id: 'd1', type: 'design' }, { id: 'c1', type: 'code' },
    { id: 't1', type: 'test' }, { id: 'e1', type: 'evidence' },
  ];

  it('同输入同输出（确定性）；列内按 id 排序等距堆叠', () => {
    const first = layoutGraphNodes(nodes);
    const second = layoutGraphNodes(nodes);
    expect(first).toEqual(second);
    // 需求层：r1 在 r2 前（localeCompare），y 步距 44，顶部 70
    expect(first['r1']?.y).toBe(70);
    expect(first['r2']?.y).toBe(114);
    // 治理层三节点同列同 x
    expect(first['w1']?.x).toBe(first['b1']?.x);
    expect(first['b1']?.x).toBe(first['cr1']?.x);
    expect(first['w1']?.x).toBe(74);
  });

  it('回归层含 test 与 evidence 两类', () => {
    const positions = layoutGraphNodes(nodes);
    expect(positions['t1']?.x).toBe(positions['e1']?.x);
    expect(positions['t1']?.x).toBe(1324);
  });

  it('viewBox：宽=末列+余量，高随最高列增长', () => {
    const positions = layoutGraphNodes(nodes);
    const box = graphViewBox(positions);
    expect(box.width).toBeGreaterThanOrEqual(1324 + 240);
    expect(box.height).toBeGreaterThanOrEqual(400);
    expect(box.height).toBeGreaterThan(box.width - 2000); //  sanity
  });

  it('未知类型节点不丢失（排入末列右侧）', () => {
    const positions = layoutGraphNodes([{ id: 'x1', type: 'future-type' }]);
    expect(positions['x1']).toBeDefined();
    expect(positions['x1']?.x).toBeGreaterThan(1324);
  });

  it('默认列定义符合 v0.2 布局定稿（治理层左竖列 + 五层追溯列）', () => {
    expect(DEFAULT_GRAPH_COLUMNS.map(column => column.label)).toEqual([
      '治理层', '需求层', '验收场景层', '设计落点', '代码层（规划）', '回归层',
    ]);
  });
});
