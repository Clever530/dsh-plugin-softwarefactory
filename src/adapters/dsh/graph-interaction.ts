/**
 * sf-adapters-dsh · 追溯图交互纯逻辑（CR-003/REQ-022/RC-020；设计 v1.1 §3.5：
 * 「一跳/级联展开由 Client 侧按查询结果计算，领域层不新增接口」——本模块是该语义的规范实现，
 * 由 graph-interaction.test.ts 覆盖；client.js 因 bundle 加载机制（经典脚本、零 import）保持同一语义的自包含实现）。
 *
 * 语义定稿来源（docs/过程总览-UI预览-v0.6.html，用户确认稿）：
 * - 一跳高亮：点击节点 → 直连上下游节点点亮，其余淡出；
 * - 级联展开（2 跳）：只沿同向延伸——由上游链只再往上游、由下游链只再往下游；
 *   不点亮「前向节点的后向节点」交叉关联（与选中节点直连的除外，其已在一跳集合内）（v0.5 反馈④）；
 * - 下级全量（desc-btn）：点亮选中节点的全部下级（传递下游闭包）（v0.6 反馈⑤）；
 *   2026-12-26 用户确认修订：追加语义——与一跳/级联集合并集使用（mergeHighlight），
 *   只多选择该节点下级的所有节点，不取消上级与既有选择；
 * - 节点全量（node-full，用户确认 2026-12-26）：该节点的全部上级+全部下级都选择/点亮
 *   （传递上下游，nodeFullClosure = upClosure ∪ descClosure）；与下级全量互斥；
 * - 边高亮：与选中节点关联的边，或两端都在集合内的边点亮，其余淡出（基线纳入边 bl-ink 淡线，选中基线时点亮）。
 *
 * 零依赖：纯函数，无 DOM/无宿主/无第三方（REQ-022 零运行时依赖渲染）。
 */

/** 邻接项：other=对端节点 id，dir=相对选中节点的方向（up=对端是上游，down=对端是下游）。 */
export interface GraphAdjacencyItem {
  other: string;
  rel: string;
  dir: 'up' | 'down';
  planned?: boolean;
  ink?: boolean;
}

export type GraphAdjacency = Record<string, GraphAdjacencyItem[]>;

export interface GraphEdgeInput {
  from: string;
  to: string;
  rel: string;
  planned?: boolean;
  ink?: boolean;
}

/** 由边集构建双向邻接表（from→to 记为 to 的 down 项、from 的 up 项；无向遍历、方向标注）。 */
export function buildAdjacency(nodeIds: string[], edges: GraphEdgeInput[]): GraphAdjacency {
  const adjacency: GraphAdjacency = {};
  for (const id of nodeIds) adjacency[id] = [];
  for (const edge of edges) {
    if (!adjacency[edge.from] || !adjacency[edge.to]) continue; // 防御：端点不在节点集（损坏数据跳过，查询可用性优先）
    adjacency[edge.from]?.push({ other: edge.to, rel: edge.rel, dir: 'down', planned: edge.planned, ink: edge.ink });
    adjacency[edge.to]?.push({ other: edge.from, rel: edge.rel, dir: 'up', planned: edge.planned, ink: edge.ink });
  }
  return adjacency;
}

/**
 * 一跳集合（含级联）。返回值 id→跳数（0=选中，1=一跳，2=级联二跳）。
 * cascade=false：仅直连一跳。
 * cascade=true：一跳之后沿同向再延伸一跳——一跳项 a（dir=D）的对端邻接中只取 dir===D 的项；
 * 交叉关联（前向节点的后向节点）不点亮（v0.5 反馈④定稿语义）。
 */
export function hopSet(adjacency: GraphAdjacency, root: string, cascade: boolean): Record<string, number> {
  const set: Record<string, number> = {};
  set[root] = 0;
  const firstLevel: GraphAdjacencyItem[] = [];
  for (const item of adjacency[root] ?? []) {
    if (!(item.other in set)) {
      set[item.other] = 1;
      firstLevel.push(item);
    }
  }
  if (!cascade) return set;
  for (const item of firstLevel) {
    for (const next of adjacency[item.other] ?? []) {
      if (next.dir === item.dir && !(next.other in set)) set[next.other] = 2;
    }
  }
  return set;
}

/** 下级全量：传递下游闭包（只沿 dir==='down' 扩展；v0.6 反馈⑤ desc-btn 语义）。 */
export function descClosure(adjacency: GraphAdjacency, root: string): Record<string, number> {
  const set: Record<string, number> = {};
  set[root] = 0;
  let frontier = [root];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const item of adjacency[current] ?? []) {
        if (item.dir === 'down' && !(item.other in set)) {
          set[item.other] = 1;
          next.push(item.other);
        }
      }
    }
    frontier = next;
  }
  return set;
}

/**
 * 高亮集合合并（追加语义，用户确认 2026-12-26）：base 优先（保留 base 的跳数标注），
 * extra 仅补充 base 没有的成员。「下级全量」= hopSet ∪ descClosure——多选择该节点下级的
 * 所有节点，不取消上级与既有选择。
 */
export function mergeHighlight(base: Record<string, number>, extra: Record<string, number>): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const id of Object.keys(base)) {
    const value = base[id];
    if (value !== undefined) merged[id] = value;
  }
  for (const id of Object.keys(extra)) {
    const value = extra[id];
    if (value !== undefined && !(id in merged)) merged[id] = value;
  }
  return merged;
}

/**
 * 上级全量（传递上游闭包）：只沿 dir==='up' 扩展；与 descClosure 对称（节点全量用，
 * 用户确认 2026-12-26）。环安全（自环/互环不死循环）。
 */
export function upClosure(adjacency: GraphAdjacency, root: string): Record<string, number> {
  const set: Record<string, number> = {};
  set[root] = 0;
  let frontier = [root];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const current of frontier) {
      for (const item of adjacency[current] ?? []) {
        if (item.dir === 'up' && !(item.other in set)) {
          set[item.other] = 1;
          next.push(item.other);
        }
      }
    }
    frontier = next;
  }
  return set;
}

/**
 * 节点全量（用户确认 2026-12-26）：该节点的全部上级（传递上游）与全部下级（传递下游）
 * 都选择/点亮。= upClosure ∪ descClosure（root 跳数 0）。
 */
export function nodeFullClosure(adjacency: GraphAdjacency, root: string): Record<string, number> {
  return mergeHighlight(upClosure(adjacency, root), descClosure(adjacency, root));
}

/**
 * 边高亮判定：与选中节点关联（incident），或两端都在集合内（inSet）。
 * 返回 {highlighted: Set<edgeIndex>, dimmed: Set<edgeIndex>}（按 edges 数组下标）。
 */
export function edgeHighlight(edges: GraphEdgeInput[], set: Record<string, number> | null, root: string | null): { highlighted: number[]; dimmed: number[] } {
  const highlighted: number[] = [];
  const dimmed: number[] = [];
  edges.forEach((edge, index) => {
    if (set === null || root === null) return; // 无选择：不淡化（全亮）
    const incident = edge.from === root || edge.to === root;
    const inSet = set[edge.from] !== undefined && set[edge.to] !== undefined;
    if (incident || inSet) highlighted.push(index);
    else dimmed.push(index);
  });
  return { highlighted, dimmed };
}

/** 列布局定义：类型→列（v0.2 布局定稿：治理层左竖列 + 五层追溯列；轮③横带方案被否）。 */
export interface GraphColumn {
  label: string;
  types: string[];
  x: number;
}

export const DEFAULT_GRAPH_COLUMNS: GraphColumn[] = [
  { label: '治理层', types: ['workitem', 'baseline', 'cr'], x: 74 },
  { label: '需求层', types: ['req'], x: 324 },
  { label: '验收场景层', types: ['sc'], x: 594 },
  { label: '设计落点', types: ['design'], x: 846 },
  { label: '代码层（规划）', types: ['code'], x: 1086 },
  { label: '回归层', types: ['test', 'evidence'], x: 1324 },
];

/**
 * 列内纵排坐标：列 x 固定；列内按 id 排序后等距堆叠（步距 44，与 v0.2/v0.6 预览一致）。
 * 确定性：同输入同输出（测试可断言）；不依赖任何手动坐标。
 */
export function layoutGraphNodes<T extends { id: string; type: string }>(
  nodes: T[],
  columns: GraphColumn[] = DEFAULT_GRAPH_COLUMNS,
): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  const top = 70;
  const step = 44;
  for (const column of columns) {
    const inColumn = nodes
      .filter(node => column.types.includes(node.type))
      .sort((a, b) => a.id.localeCompare(b.id));
    inColumn.forEach((node, index) => {
      positions[node.id] = { x: column.x, y: top + index * step };
    });
  }
  // 防御：类型不在任何列的节点（数据演进新增类型）排入最后一列右侧，不丢节点。
  const known = new Set(columns.flatMap(column => column.types));
  const stray = nodes.filter(node => !known.has(node.type)).sort((a, b) => a.id.localeCompare(b.id));
  const lastX = columns.length > 0 ? (columns[columns.length - 1]?.x ?? 0) : 0;
  stray.forEach((node, index) => {
    positions[node.id] = { x: lastX + 240, y: top + index * step };
  });
  return positions;
}

/** viewBox 尺寸：宽=末列 x+标签余量；高=最高列堆叠高度。 */
export function graphViewBox(
  positions: Record<string, { x: number; y: number }>,
  columns: GraphColumn[] = DEFAULT_GRAPH_COLUMNS,
): { width: number; height: number } {
  let maxHeight = 0;
  let maxX = 0;
  for (const position of Object.values(positions)) {
    maxHeight = Math.max(maxHeight, position.y);
    maxX = Math.max(maxX, position.x);
  }
  const width = Math.max(maxX + 240, 1080);
  const height = Math.max(maxHeight + 60, 400);
  return { width, height };
}
