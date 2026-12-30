/**
 * sf-adapters-dsh · 过程总览只读聚合（CR-003/REQ-021~025；设计 v1.1 §3.5：
 * 「Host：进程文件只读路由（阶段产物内容/基线记录/待办聚合），供 Client 五模块消费；写路径不变（REQ-016 单写者）」
 * ——本模块只读不写：数据源 = 进程文件（process/ + artifacts/）+ TraceService 既有查询，零落盘副作用。
 *
 * 五模块数据路径（设计 §3.5）：
 * ① 阶段产物（REQ-021）：stageRefs 指向的产物文件解析（需求卡/验收场景/设计说明表格）；未生成阶段显示「未生成」；
 * ② 追溯图（REQ-022）：节点/边由进程文件结构派生（REQ/SC/设计落点/回归项/代码模块/基线/CR/证据/工作项），
 *    并集合并 TraceService 既有链接（links.jsonl，当前为空则仅结构派生边）；一跳/级联/下级全量由
 *    graph-interaction.ts 语义在 Client 侧计算（设计：领域层不新增接口）；
 * ③ 基线（REQ-023）：process/baselines/*.json 原始形状防御读取（includedVersions/artifactVersions 双形状兼容）；
 * ④ 当前阶段（REQ-024）：workitem 文件状态机/stageEntry/门禁/预算/环境；
 * ⑤ 待办（REQ-025）：workitem/CR/基线 tag 锚定/环境记录/评审意见聚合，每项带依据/来源/说明可定位。
 *
 * 派生规则与预览稿（docs/过程总览-UI预览-v0.6.html，用户确认定稿）的已知差异（诚实记录）：
 * 预览稿为人工策展的设计稿；本模块的图边集由文件交叉引用结构派生（SC 表「对应」列→REQ→SC、
 * RC 表「对应」列→SC→RC/REQ→RC、CR execution.plan→CR→REQ、基线纳入版本→纳入边、设计节文本→设计落点边），
 * 不追求复刻预览稿的人工映射（如 §1「约束速览」汇总行不计入设计落点）。数据以工程文件为准（REQ-021）。
 */
import type { StorageAdapter } from '../../core/storage-interface.js';
import type { TraceLink, WorkItem, WorkItemState } from '../../core/types.js';
import { selectCurrentWorkItem } from '../../core/current-workitem.js';
import { DEFAULT_GRAPH_COLUMNS, graphViewBox, layoutGraphNodes } from './graph-interaction.js';
// CR-005（REQ-037）：展示辅助函数与 JSON 真源读取共用 domain/artifact-document 单一实现。
import {
  extractTokens, isArtifactDocument, moduleShortName, renderDocumentMarkdown, stripMarkdown,
} from '../../domain/artifact-document.js';
export { extractTokens, stripMarkdown };

/** 状态机横条顺序（附录 A；merged/abandoned 为终态合列）。 */
export const WORKITEM_STATE_ORDER: WorkItemState[] = ['confirming', 'designing', 'building', 'verifying', 'previewing'];

export interface OverviewChip { text: string; kind: 'state' | 'warn' | 'plain'; }

export interface StripNode { state: string; label: string; status: 'done' | 'current' | 'pending'; note?: string; }

export interface ArtifactItem { code: string; name: string; group?: string; text: string; src: string; }

export interface StageArtifactCard {
  stageId: string;
  name: string;
  purpose: string;
  status: string;
  statusKind: 'frozen' | 'warn' | 'none' | 'current';
  brief: string[];
  itemsLabel: string;
  items: ArtifactItem[];
  note: string;
  src: string;
}

export interface BaselineIncluded { artifactId: string; version: string; sha256?: string; }

export interface BaselineRecord {
  id: string;
  type: string;
  state: string;
  stateKind: 'current' | 'superseded';
  created: string;
  creator: string;
  basis: string;
  included: BaselineIncluded[];
  related: string[];
  tag: string;
  workItemId?: string;
}

export interface BaselineDiff { tag: string; text: string; }

export interface TodoItem {
  id: string;
  title: string;
  kind: 'warn' | 'info' | 'plain';
  basis?: string;
  source: string;
  note: string;
}

export interface TodoGroup { group: string; items: TodoItem[]; }

export interface TraceNode {
  id: string;
  label: string;
  type: string;
  x: number;
  y: number;
  r: number;
  major?: boolean;
  desc: string;
  status?: string;
  src: string;
}

export interface TraceEdge { from: string; to: string; rel: string; planned?: boolean; ink?: boolean; }

export interface TraceGraphPayload {
  nodeTypes: Record<string, { color: string; name: string }>;
  nodes: TraceNode[];
  edges: TraceEdge[];
  columns: Array<{ label: string; x: number }>;
  viewBox: { width: number; height: number };
  counts: { nodes: number; edges: number };
  source: string;
}

export interface StageDetailEntry { label: string; value: string; kind: 'ok' | 'warn' | 'info' | 'plain'; }

export interface OverviewData {
  stateVersion: number;
  initialized: boolean;
  project: Record<string, unknown> | null;
  workItemIds: string[];
  topbar: { chips: OverviewChip[]; title: string; subtitle: string };
  stageStrip: { current: string; summary: string; nodes: StripNode[] };
  artifacts: StageArtifactCard[];
  baselines: { current: string; records: BaselineRecord[]; diffs: BaselineDiff[]; src: string };
  todos: { groups: TodoGroup[] };
  trace: TraceGraphPayload;
  stageDetail: { state: string; stateLabel: string; entries: StageDetailEntry[]; src: string };
}

/** 节点类型配色（v0.6 定稿色板；深浅主题均可读）。 */
export const TRACE_NODE_TYPES: Record<string, { color: string; name: string }> = {
  workitem: { color: '#0284c7', name: '工作项' },
  cr: { color: '#dc2626', name: '变更 CR' },
  req: { color: '#2563eb', name: '需求' },
  sc: { color: '#059669', name: '验收场景' },
  design: { color: '#7c3aed', name: '设计落点' },
  code: { color: '#d97706', name: '代码模块（规划）' },
  test: { color: '#0d9488', name: '回归项' },
  evidence: { color: '#0891b2', name: 'Run 证据' },
  baseline: { color: '#475569', name: '基线' },
};

// ================= Markdown 解析（产物正文 → 结构化条目） =================

/** 去除 Markdown 强调/行内码标记（展示用纯文本）——实现移入 domain/artifact-document（CR-005），此处再导出。 */

/** 取全角括号前片段（版本号提取：「v1.3（冻结——…」→「v1.3」）。 */
function firstSegment(text: string): string {
  return (text.split('（')[0] ?? '').trim();
}

/** 版本状态标签（如实显示：待确认 vs 冻结——版本文本含「待用户确认/待确认」→ 待确认；含「冻结」→ 冻结）。 */
function versionFreezeLabel(versionText: string): '待确认' | '冻结' | '' {
  if (/待用户确认|待确认/.test(versionText)) return '待确认';
  if (/冻结/.test(versionText)) return '冻结';
  return '';
}

interface MdSection { number: string; title: string; body: string; }

/** 按 `## N 标题` 切分顶层节（### 子节归入父节 body，子节标题保留在 body 内供逐节扫描）。 */
export function splitSections(md: string): MdSection[] {
  const lines = md.split('\n');
  const sections: MdSection[] = [];
  let current: MdSection | null = null;
  for (const line of lines) {
    const top = /^##\s+(\d+(?:\.\d+)*)\s+(.*)$/.exec(line);
    if (top && !line.startsWith('###')) {
      if (current) sections.push(current);
      current = { number: top[1] as string, title: top[2] as string, body: '' };
      continue;
    }
    if (current) current.body += `${line}\n`;
  }
  if (current) sections.push(current);
  return sections;
}

/** 提取 `### N.M 标题` 子节（编号 + 标题 + body）。 */
export function splitSubsections(body: string): Array<{ number: string; title: string; body: string }> {
  const lines = body.split('\n');
  const subs: Array<{ number: string; title: string; body: string }> = [];
  let current: { number: string; title: string; body: string } | null = null;
  for (const line of lines) {
    const sub = /^###\s+(\d+(?:\.\d+)+)\s+(.*)$/.exec(line);
    if (sub) {
      if (current) subs.push(current);
      current = { number: sub[1] as string, title: sub[2] as string, body: '' };
      continue;
    }
    if (current) current.body += `${line}\n`;
  }
  if (current) subs.push(current);
  return subs;
}

export interface RequirementEntry { code: string; name: string; group: string; text: string; src: string; }

/**
 * 需求卡解析：各节表格行 | REQ-NNN | 需求 | 来源 |。
 * 分组规则（派生，确定性）：§2→边界；§3→不变项；其余节→来源含 CR-NNN 则「增补 · CR-NNN」，否则「目标」。
 */
export function parseRequirementEntries(md: string): RequirementEntry[] {
  const entries: RequirementEntry[] = [];
  const sections = splitSections(md);
  for (const section of sections) {
    const rowPattern = /^\|\s*(REQ-\d{3})\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/;
    for (const line of section.body.split('\n')) {
      const match = rowPattern.exec(line);
      if (!match) continue;
      const code = match[1] as string;
      const requirement = stripMarkdown(match[2] as string);
      const source = stripMarkdown(match[3] as string);
      let group: string;
      if (section.number === '2') group = '边界';
      else if (section.number === '3') group = '不变项';
      else {
        const cr = /CR-(\d{3})/.exec(source);
        group = cr ? `增补 · CR-${cr[1]}` : '目标';
      }
      const bold = /^\*\*(.+?)\*\*/.exec(match[2] as string);
      let name: string;
      if (bold) name = stripMarkdown(bold[1] as string).replace(/[（(]\s*CR-\d{3}\s*[）)]\s*$/, '').trim();
      else {
        const colon = requirement.indexOf('：');
        name = colon > 0 && colon <= 30 ? requirement.slice(0, colon) : requirement.slice(0, 20);
      }
      entries.push({ code, name, group, text: requirement, src: `需求卡 §${section.number}（来源 ${source || '—'}）` });
    }
  }
  return entries;
}

export interface ScenarioEntry { code: string; name: string; corresponds: string[]; frozen: boolean; text: string; src: string; }

/** 验收场景表解析：| SC-NNN | 场景 | 前置 | 操作 | 预期 | 验证方法 | 对应 |（7 列；扫描全文——场景表节无编号）。 */
export function parseScenarioEntries(md: string): ScenarioEntry[] {
  const entries: ScenarioEntry[] = [];
  const frozen = /frozen/.test(md);
  for (const line of md.split('\n')) {
    const cells = line.split('|').map(cell => cell.trim());
    // cells[0] 为空（行首 |），cells[1]=编号 ... cells[7]=对应
    if (!/^SC-\d{3}$/.test(cells[1] ?? '')) continue;
    const code = cells[1] as string;
    const name = stripMarkdown(cells[2] ?? '');
    const precondition = stripMarkdown(cells[3] ?? '');
    const action = stripMarkdown(cells[4] ?? '');
    const expected = stripMarkdown(cells[5] ?? '');
    const verify = stripMarkdown(cells[6] ?? '');
    const correspond = stripMarkdown(cells[7] ?? '');
    const corresponds = extractTokens(correspond);
    entries.push({
      code, name, corresponds, frozen,
      text: `前置：${precondition}；操作：${action}；预期：${expected}；验证：${verify}`,
      src: `验收场景 场景表（对应 ${correspond || '—'}）`,
    });
  }
  return entries;
}

/** 从文本提取 REQ/SC/RC 编号——实现移入 domain/artifact-document（CR-005 单一来源），本文件顶部再导出。 */

export interface DesignSectionNode { id: string; label: string; title: string; body: string; }

export interface RcItemParsed { rcId: string; corresponds: string[]; item: string; verify: string; }

export interface ModuleEntryParsed { code: string; name: string; text: string; }

export interface CodeModuleParsed { name: string; req: string; }

/** 设计说明解析：设计节节点（§1 + §3.x 子节）、RC 表（§5）、模块表（§2）、代码模块（§3.5 ①~⑤）。 */
export function parseDesignSpec(md: string): {
  designSections: DesignSectionNode[];
  rcItems: RcItemParsed[];
  modules: ModuleEntryParsed[];
  codeModules: CodeModuleParsed[];
} {
  const sections = splitSections(md);
  const designSections: DesignSectionNode[] = [];
  let desIndex = 0;
  const rcItems: RcItemParsed[] = [];
  const modules: ModuleEntryParsed[] = [];
  const codeModules: CodeModuleParsed[] = [];

  for (const section of sections) {
    if (section.number === '1') {
      desIndex += 1;
      designSections.push({ id: `des${desIndex}`, label: `§${section.number} ${section.title}`, title: section.title, body: section.body });
    }
    if (section.number === '2') {
      const rowPattern = /^\|\s*(sf-[\w-]+)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/;
      for (const line of section.body.split('\n')) {
        const match = rowPattern.exec(line);
        if (!match) continue;
        modules.push({
          code: match[1] as string,
          name: moduleShortName(match[1] as string),
          text: `职责：${stripMarkdown(match[2] as string)}。依赖：${stripMarkdown(match[3] as string)}。`,
        });
      }
    }
    if (section.number === '5') {
      const rowPattern = /^\|\s*(RC-\d{3})\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/;
      for (const line of section.body.split('\n')) {
        const match = rowPattern.exec(line);
        if (!match) continue;
        rcItems.push({
          rcId: match[1] as string,
          corresponds: extractTokens(match[2] as string),
          item: stripMarkdown(match[3] as string),
          verify: stripMarkdown(match[4] as string),
        });
      }
    }
    if (section.number === '3') {
      // §3 实现方案：子节（### 3.x）为设计节节点（v0.6 des2~des7 = §3.1~§3.6）。
      for (const sub of splitSubsections(section.body)) {
        desIndex += 1;
        const shortTitle = sub.title.replace(/（.*?）/g, '').trim();
        designSections.push({ id: `des${desIndex}`, label: `§${sub.number} ${shortTitle}`, title: sub.title, body: sub.body });
        if (sub.number === '3.5') {
          const bulletPattern = /[①②③④⑤⑥⑦⑧⑨]\s*([^（(\n]+?)（(REQ-\d{3})）/g;
          let match: RegExpExecArray | null;
          while ((match = bulletPattern.exec(sub.body)) !== null) {
            codeModules.push({ name: (match[1] as string).trim(), req: match[2] as string });
          }
        }
      }
    }
  }
  return { designSections, rcItems, modules, codeModules };
}

/** 模块代码 → 展示短名——实现移入 domain/artifact-document（CR-005 单一来源），此处导入使用。 */

/** 节文本中的 REQ 编号（排除「约束速览」汇总行——汇总索引非设计落点，派生规则见模块头注释）。 */
export function sectionReqTokens(body: string): string[] {
  const tokens = new Set<string>();
  for (const line of body.split('\n')) {
    if (/^\s*-\s*约束速览/.test(line)) continue;
    for (const token of extractTokens(line)) {
      if (token.startsWith('REQ-')) tokens.add(token);
    }
  }
  return [...tokens].sort();
}

// ================= 节点 id 规则 =================

/** 编号对象 → 图节点 id（WI-001→wi001；REQ-001→req001；CR-003→cr003；B3→b3；RC-001→rc001）。 */
export function nodeId(kind: string, code: string): string {
  // baseline 编号自带 B 前缀（B3），前缀留空避免 bb3 重复。
  const prefix = { workitem: 'wi', req: 'req', sc: 'sc', cr: 'cr', baseline: '', test: 'rc' }[kind] ?? kind;
  return `${prefix}${code.replace(/^.*?-/, '').replace(/-/g, '').toLowerCase()}`;
}

// ================= 追溯图派生 =================

export interface GraphDeriveInput {
  workItems: WorkItem[];
  /** 工程声明清单（sf.json.workItems；当前工作项选择优先——用户指令 2026-12-29）。 */
  declaredIds?: readonly string[];
  requirementEntries: RequirementEntry[];
  scenarioEntries: ScenarioEntry[];
  designSections: DesignSectionNode[];
  rcItems: RcItemParsed[];
  codeModules: CodeModuleParsed[];
  crFiles: Array<Record<string, unknown>>;
  baselineFiles: Array<Record<string, unknown>>;
  runsByStage: Array<{ stageId: string; runs: Array<Record<string, unknown>> }>;
  traceLinks: TraceLink[];
  artifactFileReaders: Map<string, string>;
  designSectionFile: string;
}

interface RawNode { id: string; label: string; type: string; r: number; major?: boolean; desc: string; status?: string; src: string; }

/**
 * 追溯图节点/边派生（规则见模块头注释；确定性：同输入同输出）。
 * 布局坐标由 layoutGraphNodes 计算（graph-interaction.ts），本函数产出语义数据。
 */
export function deriveGraphData(input: GraphDeriveInput): { nodes: RawNode[]; edges: TraceEdge[] } {
  const nodes: RawNode[] = [];
  const edges: TraceEdge[] = [];
  const edgeKeys = new Set<string>();
  const pushEdge = (from: string, to: string, rel: string, extra?: { planned?: boolean; ink?: boolean }): void => {
    if (from === to) return;
    const key = `${from}->${to}:${rel}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ from, to, rel, planned: extra?.planned, ink: extra?.ink });
  };

  // 当前工作项选择（用户指令 2026-12-29）：声明清单优先/非 abandoned 最新 updatedAt——目录序尾部 abandoned 不再决定当前。
  const workItem = selectCurrentWorkItem(input.workItems, input.declaredIds);
  const wiId = workItem ? nodeId('workitem', workItem.workItemId) : 'wi000';
  if (workItem) {
    nodes.push({
      id: wiId, label: `${workItem.workItemId} 工作项`, type: 'workitem', r: 20, major: true,
      desc: workItem.title, status: workItem.state, src: `process/workitems/${workItem.workItemId}.json`,
    });
  }

  // 基线（治理层）：最新=当前（major），其余被取代保留。
  const baselines = input.baselineFiles
    .map(file => ({ id: String(file.baselineId ?? ''), file }))
    .filter(item => /^B\d+$/.test(item.id))
    .sort((a, b) => Number.parseInt(a.id.slice(1), 10) - Number.parseInt(b.id.slice(1), 10));
  for (let i = 0; i < baselines.length; i += 1) {
    const { id, file } = baselines[i] as { id: string; file: Record<string, unknown> };
    const isCurrent = i === baselines.length - 1;
    const nid = nodeId('baseline', id);
    const included = describeIncluded(file);
    let supersededNote = '';
    if (!isCurrent) {
      const nextItem = baselines[i + 1] as { id: string } | undefined;
      const nextId = nextItem ? String(nextItem.id) : '—';
      const superseded = file.supersededBaseline ? String(file.supersededBaseline) : `已被 ${nextId} 取代`;
      supersededNote = `；${superseded} · 保留`;
    }
    nodes.push({
      id: nid, label: `${id} 基线`, type: 'baseline', r: isCurrent ? 15 : 14, major: isCurrent,
      desc: `纳入 ${included || '—'}${supersededNote}`,
      status: isCurrent ? '当前基线' : '已被取代 · 保留',
      src: `process/baselines/${id}.json`,
    });
    if (workItem && String(file.workItemId ?? workItem.workItemId) === workItem.workItemId) pushEdge(nid, wiId, '基线对象');
    // 纳入边：按纳入版本文件实际解析的编号范围（需求卡→REQ、验收场景→SC、关联冻结设计→设计节）。
    for (const ref of normalizeIncluded(file)) {
      const content = input.artifactFileReaders.get(ref.path);
      if (!content) continue;
      if (/需求卡/.test(ref.artifactId)) {
        for (const entry of parseRequirementEntries(content)) pushEdge(nid, nodeId('req', entry.code), '纳入', { ink: true });
      } else if (/验收场景/.test(ref.artifactId)) {
        for (const entry of parseScenarioEntries(content)) pushEdge(nid, nodeId('sc', entry.code), '纳入', { ink: true });
      }
    }
    for (const related of normalizeRelated(file)) {
      const content = input.artifactFileReaders.get(related.path);
      if (!content || !/设计说明/.test(related.artifactId)) continue;
      const { designSections } = parseDesignSpec(content);
      for (const section of designSections) pushEdge(nid, section.id, '关联冻结', { ink: true });
    }
  }

  // CR（治理层）：最新 major；workitem→CR 变更对象；CR→REQ 增补（execution.plan 文本编号）。
  const crs = input.crFiles
    .map(file => ({ id: String(file.crId ?? ''), file }))
    .filter(item => /^CR-\d{3}$/.test(item.id))
    .sort((a, b) => Number.parseInt(a.id.slice(3), 10) - Number.parseInt(b.id.slice(3), 10));
  for (let i = 0; i < crs.length; i += 1) {
    const { id, file } = crs[i] as { id: string; file: Record<string, unknown> };
    const isLatest = i === crs.length - 1;
    const nid = nodeId('cr', id);
    const title = String(file.title ?? '');
    const shortTitle = title.split(/[：:，]/)[0] || title;
    nodes.push({
      id: nid, label: `${id} ${shortTitle.slice(0, 14)}`, type: 'cr', r: isLatest ? 16 : 15, major: isLatest,
      desc: String(file.description ?? title).slice(0, 120),
      status: `state=${String(file.state ?? '—')}`,
      src: `process/changes/${id}.json`,
    });
    const crWorkItem = file.workItemId ? String(file.workItemId) : null;
    if (workItem && (!crWorkItem || crWorkItem === workItem.workItemId)) pushEdge(wiId, nid, '变更对象');
    const execution = file.execution as Record<string, unknown> | undefined;
    const planText = Array.isArray(execution?.plan) ? execution.plan.join('\n') : '';
    const impactText = execution?.downstreamPendingRecheck && Array.isArray(execution.downstreamPendingRecheck)
      ? execution.downstreamPendingRecheck.join('\n') : '';
    for (const token of extractTokens(`${planText}\n${impactText}`)) {
      if (token.startsWith('REQ-')) pushEdge(nid, nodeId('req', token), '增补');
    }
  }

  // 需求/场景/设计/回归/代码模块节点。
  for (const entry of input.requirementEntries) {
    const firstClause = entry.text.split(/[：:。]/)[0] || entry.name;
    nodes.push({
      id: nodeId('req', entry.code), label: `${entry.code} ${entry.name}`, type: 'req', r: 12,
      desc: firstClause.slice(0, 60), src: entry.src,
    });
  }
  for (const entry of input.scenarioEntries) {
    nodes.push({
      id: nodeId('sc', entry.code), label: `${entry.code} ${entry.name}`, type: 'sc', r: 12,
      desc: entry.name, status: entry.frozen ? 'frozen · 待 S04 执行' : undefined,
      src: 'artifacts/S01/验收场景-WI-001（场景表）',
    });
  }
  for (const section of input.designSections) {
    nodes.push({
      id: section.id, label: section.label, type: 'design', r: 14,
      desc: section.title, status: '冻结', src: input.designSectionFile,
    });
  }
  for (const [index, module] of input.codeModules.entries()) {
    nodes.push({
      id: `code${String(index + 1).padStart(2, '0')}`, label: `client·${module.name}`, type: 'code', r: 12,
      desc: `S03 实现：${module.name}（${module.req}）`, status: '规划中', src: input.designSectionFile,
    });
  }
  for (const rc of input.rcItems) {
    nodes.push({
      id: nodeId('test', rc.rcId), label: `${rc.rcId} ${rc.item.slice(0, 14)}`, type: 'test', r: 12,
      desc: rc.item.slice(0, 80), status: '待 S04 执行', src: '设计说明 §5（回归检查单）',
    });
  }

  // 结构派生边：REQ→SC（场景表对应列）、SC/REQ→RC（RC 表对应列）、REQ→设计节（节文本）、设计节→代码模块。
  for (const entry of input.scenarioEntries) {
    for (const token of entry.corresponds) {
      if (token.startsWith('REQ-')) pushEdge(nodeId('req', token), nodeId('sc', entry.code), '验收');
    }
  }
  for (const rc of input.rcItems) {
    for (const token of rc.corresponds) {
      if (token.startsWith('SC-')) pushEdge(nodeId('sc', token), nodeId('test', rc.rcId), '回归');
      if (token.startsWith('REQ-')) pushEdge(nodeId('req', token), nodeId('test', rc.rcId), '回归');
    }
  }
  const designFileContent = input.artifactFileReaders.get(input.designSectionFile) ?? '';
  if (designFileContent) {
    const { designSections: freshSections } = parseDesignSpec(designFileContent);
    for (const section of freshSections) {
      for (const token of sectionReqTokens(section.body)) {
        pushEdge(nodeId('req', token), section.id, '设计落点');
      }
    }
  }
  const des35 = input.designSections.find(section => section.label.startsWith('§3.5'));
  if (des35) {
    for (const [index] of input.codeModules.entries()) {
      pushEdge(des35.id, `code${String(index + 1).padStart(2, '0')}`, '实现', { planned: true });
    }
  }

  // Run 证据：每阶段最新 run 一个节点；pendingReview 的 run 聚合为「待复查」节点（策展规则见模块头）。
  for (const { stageId, runs } of input.runsByStage) {
    if (runs.length === 0) continue;
    const sorted = [...runs].sort((a, b) => String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')));
    const stale = sorted.filter(run => run.pendingReview === true);
    const latest = sorted[sorted.length - 1] as Record<string, unknown>;
    if (stale.length > 0 && stale.every(run => run.pendingReview === true) && stale.length === sorted.length) {
      nodes.push({
        id: `ev-${stageId.toLowerCase()}-stale`, label: `${stageId} 待复查证据 ×${stale.length}`, type: 'evidence', r: 13,
        desc: `${stale.map(run => String(run.runId ?? '')).join(' / ')}——绑定旧需求范围，返工后须重跑不得沿用`,
        status: '待复查（REQ-013/§8.7）', src: `process/stages/${workItem?.workItemId ?? 'WI'}-${stageId}/`,
      });
      if (workItem) pushEdge(`ev-${stageId.toLowerCase()}-stale`, wiId, '待复查');
      continue;
    }
    const evId = String(latest.runId ?? `${stageId}-run`);
    nodes.push({
      id: evId, label: evId, type: 'evidence', r: 13,
      desc: String(latest.detail ?? latest.actualResult ?? evId).slice(0, 90),
      status: `result=${String(latest.result ?? '—')}`,
      src: `process/stages/${workItem?.workItemId ?? 'WI'}-${stageId}/runs/`,
    });
    if (workItem) pushEdge(evId, wiId, `${stageId} 准出证据`);
    if (stale.length > 0) {
      nodes.push({
        id: `ev-${stageId.toLowerCase()}-stale`, label: `${stageId} 待复查证据 ×${stale.length}`, type: 'evidence', r: 13,
        desc: `${stale.map(run => String(run.runId ?? '')).join(' / ')}——pendingReview=true`,
        status: '待复查（REQ-013/§8.7）', src: `process/stages/${workItem?.workItemId ?? 'WI'}-${stageId}/`,
      });
      if (workItem) pushEdge(`ev-${stageId.toLowerCase()}-stale`, wiId, '待复查');
    }
  }

  // TraceService 既有链接并集合并（links.jsonl；当前为空则仅结构派生边——机制已接通，数据增长自动入图）。
  for (const link of input.traceLinks) {
    pushEdge(link.from, link.to, link.kind);
  }

  return { nodes, edges };
}

function describeIncluded(file: Record<string, unknown>): string {
  const refs = normalizeIncluded(file);
  return refs.map(ref => `${ref.artifactId}@${ref.version}`).join(' + ');
}

/** 纳入版本双形状兼容：includedVersions（对象数组，实际文件形状）或 artifactVersions（artifactId@version 字符串，core 类型形状）。 */
export function normalizeIncluded(file: Record<string, unknown>): Array<{ artifactId: string; version: string; path: string; sha256?: string }> {
  const result: Array<{ artifactId: string; version: string; path: string; sha256?: string }> = [];
  const includedVersions = file.includedVersions;
  if (Array.isArray(includedVersions)) {
    for (const item of includedVersions) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        result.push({
          artifactId: String(record.artifactId ?? ''), version: String(record.version ?? ''),
          path: String(record.path ?? ''), sha256: record.sha256 ? String(record.sha256).slice(0, 8) : undefined,
        });
      }
    }
  }
  const artifactVersions = file.artifactVersions;
  if (result.length === 0 && Array.isArray(artifactVersions)) {
    for (const ref of artifactVersions) {
      const text = String(ref);
      const at = text.lastIndexOf('@');
      if (at > 0) result.push({ artifactId: text.slice(0, at), version: text.slice(at + 1), path: '' });
    }
  }
  return result.filter(ref => ref.artifactId);
}

function normalizeRelated(file: Record<string, unknown>): Array<{ artifactId: string; version: string; path: string }> {
  const related = file.relatedFrozenArtifacts;
  if (!Array.isArray(related)) return [];
  const result: Array<{ artifactId: string; version: string; path: string }> = [];
  for (const item of related) {
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>;
      result.push({ artifactId: String(record.artifactId ?? ''), version: String(record.version ?? ''), path: String(record.path ?? '') });
    }
  }
  return result.filter(item => item.artifactId);
}

// ================= 待办聚合 =================

export interface TodoDeriveInput {
  workItem: WorkItem | undefined;
  pendingHumanNodes: Array<{ stageId: string; node: string; description: string }>;
  crFiles: Array<Record<string, unknown>>;
  baselineFiles: Array<Record<string, unknown>>;
  openOpinions: Array<{ opinionId: string; stageId?: string; artifactId?: string; severity: string; title?: string }>;
  evidenceStaleByStage: Array<{ stageId: string; count: number; files: string[] }>;
}

/** 待办聚合（REQ-025）：分组顺序=REQ-025 列举顺序 + 补充组（待补记/等待用户指令）；每项带依据/来源/说明可定位。 */
export function deriveTodos(input: TodoDeriveInput): TodoGroup[] {
  const groups: TodoGroup[] = [];
  const workItem = input.workItem;
  const wiRef = workItem ? `process/workitems/${workItem.workItemId}.json` : '（无工作项）';

  // 待决定：未满足的人工节点 + openDecisions。
  const decideItems: TodoItem[] = [];
  for (const node of input.pendingHumanNodes) {
    decideItems.push({
      id: `decide-${node.stageId}-${node.node}`, title: `${node.stageId} 人工节点待用户决定：${node.description}`,
      kind: 'warn', basis: '阶段门禁（人工节点不可跳过/不代决）', source: `${wiRef}#stageRefs`, note: `节点 ${node.node}；决定须由用户作出（对话记录决定人与引用）。`,
    });
  }
  const openDecisions = (workItem as unknown as Record<string, unknown> | undefined)?.openDecisions;
  if (Array.isArray(openDecisions)) {
    for (const [index, decision] of openDecisions.entries()) {
      decideItems.push({
        id: `decide-open-${index}`, title: `待决定项：${String(decision).slice(0, 80)}`,
        kind: 'warn', source: `${wiRef}#openDecisions`, note: String(decision),
      });
    }
  }
  groups.push({ group: '待决定', items: decideItems });

  // 待审批或待执行 CR。
  const crItems: TodoItem[] = input.crFiles
    .filter(file => String(file.state ?? '') !== 'closed')
    .map(file => {
      const crId = String(file.crId ?? 'CR-?');
      return {
        id: `cr-${crId}`, title: `${crId} ${String(file.title ?? '').slice(0, 60)}（state=${String(file.state ?? '—')}）`,
        kind: 'warn' as const, basis: 'CR 状态机（§7.2）', source: `process/changes/${crId}.json`,
        note: String(file.reason ?? file.description ?? '').slice(0, 120),
      };
    });
  groups.push({ group: '待审批或待执行 CR', items: crItems });

  // 待复查：reworkPending + pendingReview 证据 + CR downstreamPendingRecheck。
  const recheckItems: TodoItem[] = [];
  const stageEntry = (workItem as unknown as Record<string, unknown> | undefined)?.stageEntry as Record<string, unknown> | undefined;
  if (stageEntry && typeof stageEntry === 'object') {
    for (const [stageId, entry] of Object.entries(stageEntry)) {
      if (!entry || typeof entry !== 'object') continue;
      const rework = (entry as Record<string, unknown>).reworkPending as Record<string, unknown> | undefined;
      if (rework && /待复查/.test(String(rework.evidenceStatus ?? ''))) {
        recheckItems.push({
          id: `recheck-${stageId}`, title: `${stageId} 旧准出证据待复查——返工后须在新构建版本上重跑，不得沿用`,
          kind: 'warn', basis: 'REQ-013 / §8.7', source: `${wiRef}#stageEntry.${stageId}.reworkPending`,
          note: String(rework.evidenceStatus ?? ''),
        });
      }
    }
  }
  for (const { stageId, count, files } of input.evidenceStaleByStage) {
    if (count === 0) continue;
    recheckItems.push({
      id: `recheck-evidence-${stageId}`, title: `${stageId} 证据 ×${count} 标记 pendingReview（${files.slice(0, 4).join('、')}${count > 4 ? ' 等' : ''}）`,
      kind: 'warn', basis: 'REQ-013（代码/环境变化后旧证据待复查）', source: `process/stages/${workItem?.workItemId ?? 'WI'}-${stageId}/`,
      note: '返工完成后须在新构建版本上重跑构建/自测/EXIT-CHECK 并产生新 Run/Evidence。',
    });
  }
  for (const file of input.crFiles) {
    const execution = file.execution as Record<string, unknown> | undefined;
    const pending = Array.isArray(execution?.downstreamPendingRecheck) ? execution.downstreamPendingRecheck : [];
    for (const [index, text] of pending.entries()) {
      recheckItems.push({
        id: `recheck-${String(file.crId ?? 'cr')}-${index}`, title: String(text).slice(0, 90),
        kind: 'warn', basis: `${String(file.crId ?? 'CR')} execution.downstreamPendingRecheck`,
        source: `process/changes/${String(file.crId ?? 'CR-?')}.json`, note: String(text),
      });
    }
  }
  groups.push({ group: '待复查', items: recheckItems });

  // 环境缺口：workitem.environment 中 status 以 open 开头的项。
  const gapItems: TodoItem[] = [];
  const environment = (workItem as unknown as Record<string, unknown> | undefined)?.environment as Record<string, unknown> | undefined;
  if (environment && typeof environment === 'object') {
    for (const [key, value] of Object.entries(environment)) {
      if (key === 'probedAt' || key === 'probeRule') continue;
      if (!value || typeof value !== 'object') continue;
      const status = String((value as Record<string, unknown>).status ?? '');
      if (!/^open/.test(status)) continue;
      gapItems.push({
        id: `gap-${key}`, title: `${key}：${status}——${String((value as Record<string, unknown>).detail ?? '').slice(0, 90)}`,
        kind: 'info', source: `${wiRef}#environment.${key}`,
        note: String((value as Record<string, unknown>).detail ?? ''),
      });
    }
  }
  groups.push({ group: '环境缺口', items: gapItems });

  // 未处理反馈：open 评审意见。
  const feedbackItems: TodoItem[] = input.openOpinions.map(opinion => ({
    id: `feedback-${opinion.opinionId}`, title: `${opinion.opinionId}（${opinion.severity}）${opinion.title ?? ''}`.slice(0, 90),
    kind: 'info', source: `process/reviews/（${opinion.opinionId}）`,
    note: `${opinion.stageId ?? ''} ${opinion.artifactId ?? ''} 状态=${opinion.severity ? 'open' : ''}`.trim(),
  }));
  groups.push({ group: '未处理反馈', items: feedbackItems });

  // 待补记：基线 git tag 锚定 pending。
  const pendingTags = input.baselineFiles
    .map(file => file as Record<string, unknown>)
    .filter(file => {
      const anchor = file.gitTagAnchor as Record<string, unknown> | undefined;
      return anchor ? String(anchor.status ?? '') === 'pending' : !file.gitTag;
    })
    .map(file => String(file.baselineId ?? ''));
  if (pendingTags.length > 0) {
    groups.push({
      group: '待补记',
      items: [{
        id: 'tag-anchor', title: `${pendingTags.join(' / ')} git tag 锚定补记（REQ-018 不伪造，补记时如实记录）`,
        kind: 'plain', basis: '§8.2 基线 tag 锚定', source: 'process/baselines/*.json#gitTagAnchor',
        note: 'E1 已解除（git 2.56.1 在案）；同批补记 tag 锚定。',
      }],
    });
  }

  // 等待用户指令：pendingUserConfirmations。
  const confirmations = (workItem as unknown as Record<string, unknown> | undefined)?.pendingUserConfirmations;
  if (Array.isArray(confirmations) && confirmations.length > 0) {
    groups.push({
      group: '等待用户指令',
      items: confirmations.map((text, index) => ({
        id: `confirm-${index}`, title: String(text).slice(0, 90),
        kind: 'plain', source: `${wiRef}#pendingUserConfirmations`, note: String(text),
      })),
    });
  }

  return groups;
}

// ================= 基线模块 =================

/** 基线展示记录（防御读取原始文件形状）+ 相邻基线差异。 */
export function deriveBaselineModule(baselineFiles: Array<Record<string, unknown>>): {
  current: string; records: BaselineRecord[]; diffs: BaselineDiff[];
} {
  const sorted = [...baselineFiles]
    .map(file => file as Record<string, unknown>)
    .filter(file => /^B\d+$/.test(String(file.baselineId ?? '')))
    .sort((a, b) => Number.parseInt(String(a.baselineId).slice(1), 10) - Number.parseInt(String(b.baselineId).slice(1), 10));
  const records: BaselineRecord[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const file = sorted[i] as Record<string, unknown>;
    const id = String(file.baselineId);
    const isCurrent = i === sorted.length - 1;
    const next = sorted[i + 1] as Record<string, unknown> | undefined;
    const included = normalizeIncluded(file).map(ref => ({ artifactId: ref.artifactId, version: ref.version, sha256: ref.sha256 }));
    const related = normalizeRelated(file).map(ref => `${ref.artifactId} ${ref.version}——同批冻结（${String(ref.path)}），记录于 stageRefs，不属本基线成员`);
    const anchor = file.gitTagAnchor as Record<string, unknown> | undefined;
    const tag = anchor
      ? (String(anchor.status ?? '') === 'pending' ? `待补（${String(anchor.reason ?? '')}）` : String(file.gitTag ?? anchor.status ?? '—'))
      : String(file.gitTag ?? '待补');
    records.push({
      id,
      type: String(file.type ?? '需求卡基线'),
      state: isCurrent ? '当前基线' : (next ? `已被 ${String(next.baselineId)} 取代 · 保留` : String(file.supersededBaseline ?? '保留')),
      stateKind: isCurrent ? 'current' : 'superseded',
      created: String(file.createdAt ?? '—'),
      creator: String(file.creator ?? '—'),
      basis: String(file.basis ?? '—'),
      included,
      related,
      tag,
      workItemId: file.workItemId ? String(file.workItemId) : undefined,
    });
  }
  const diffs: BaselineDiff[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const a = sorted[i] as Record<string, unknown>;
    const b = sorted[i + 1] as Record<string, unknown>;
    const aRefs = normalizeIncluded(a);
    const bRefs = normalizeIncluded(b);
    const parts: string[] = [];
    const artifactIds = [...new Set([...aRefs, ...bRefs].map(ref => ref.artifactId))];
    for (const artifactId of artifactIds) {
      const aVersion = aRefs.find(ref => ref.artifactId === artifactId)?.version;
      const bVersion = bRefs.find(ref => ref.artifactId === artifactId)?.version;
      if (aVersion && bVersion && aVersion !== bVersion) parts.push(`${artifactId}: ${aVersion} → ${bVersion}`);
      else if (!aVersion && bVersion) parts.push(`+${artifactId}@${bVersion}`);
      else if (aVersion && !bVersion) parts.push(`-${artifactId}@${aVersion}`);
    }
    diffs.push({ tag: `${String(a.baselineId)} → ${String(b.baselineId)}`, text: parts.length > 0 ? parts.join('；') : '纳入清单无变化' });
  }
  const current = sorted.length > 0 ? String((sorted[sorted.length - 1] as Record<string, unknown>).baselineId) : '—';
  diffs.push({ tag: `当前 vs ${current}`, text: `无更新冻结版本（当前 = ${current}）。在制工作记录不入基线（§8.3）` });
  return { current, records, diffs };
}

// ================= 阶段产物卡片 =================

export interface StageArtifactDeriveInput {
  workItem: WorkItem | undefined;
  model: { stages: Array<{ stageId: string; name: string; purpose: string; inputs: string[]; outputs: string[]; exitCriteria: string[] }> };
  requirementMd: string | null;
  scenarioMd: string | null;
  designMd: string | null;
  designFileLabel: string;
  requirementFileLabel: string;
  scenarioFileLabel: string;
  /** 测试识别（用户指令 2026-12-30）：test-report 家族与「测试记录」中文约定任一命中；null=未生成。 */
  testArtifact?: { path: string; version: string } | null;
  /** 验收识别：acceptance-record 家族与「验收记录」中文约定任一命中；null=未生成。 */
  acceptanceArtifact?: { path: string; version: string } | null;
  /** S02 设计文档路径版本号（refs.version 缺失时回退——草案态状态标签用）。 */
  designVersion?: string;
}

/** 产物路径提取版本号（test-report-WI-x-v0.1.json → v0.1）。 */
function versionFromPath(filePath: string): string {
  const match = /-v(\d+\.\d+)\.(json|md)$/.exec(filePath);
  return match ? `v${match[1]}` : '';
}

/** 五阶段产物卡片（REQ-021）：有产物→解析条目；未生成→「未生成」占位（不空白不报错）。 */
export function deriveStageArtifacts(input: StageArtifactDeriveInput): StageArtifactCard[] {
  const { workItem, model } = input;
  const stageRefs = (workItem?.stageRefs ?? {}) as Record<string, Record<string, unknown>>;
  const cards: StageArtifactCard[] = [];
  const reqEntries = input.requirementMd ? parseRequirementEntries(input.requirementMd) : [];
  const scEntries = input.scenarioMd ? parseScenarioEntries(input.scenarioMd) : [];
  const design = input.designMd ? parseDesignSpec(input.designMd) : null;

  for (const stage of model.stages) {
    const state = workItem?.stageStates?.[stage.stageId] ?? 'not-started';
    const refs = stageRefs[stage.stageId] ?? {};
    const isS01 = stage.stageId === 'S01';
    const isS02 = stage.stageId === 'S02';
    // S02 以「文档找到」为准（执行器 design-spec 模板章节结构与 parseDesignSpec 期望未必一致——
    // modules 空也出卡，条目留空如实展示）；S01 以解析条目为准。
    const hasArtifacts = (isS01 && reqEntries.length > 0) || (isS02 && design !== null);

    if (hasArtifacts) {
      const items: ArtifactItem[] = [];
      const brief: string[] = [`目标：${stage.purpose}`];
      let status = '已冻结';
      let statusKind: StageArtifactCard['statusKind'] = 'frozen';
      let itemsLabel = '';
      let note = '';
      let src = '';
      if (isS01) {
        const version = firstSegment(String(refs.version ?? ''));
        for (const entry of reqEntries) {
          items.push({ code: entry.code, name: entry.name, group: entry.group, text: entry.text, src: entry.src });
        }
        const reqCodes = reqEntries.map(entry => entry.code);
        itemsLabel = `需求 ${reqCodes[0] ?? 'REQ-?'} ~ ${reqCodes[reqCodes.length - 1] ?? 'REQ-?'}（${reqEntries.length} 条；点击看具体内容）`;
        note = scEntries.length > 0
          ? `验收场景 ${scEntries.length} 条（${scEntries[0]?.code ?? 'SC-?'}~${scEntries[scEntries.length - 1]?.code ?? 'SC-?'}）${scEntries.every(entry => entry.frozen) ? '全部 frozen=true' : ''}；分组见条目右标注。`
          : '';
        src = `${input.requirementFileLabel}${input.scenarioFileLabel ? ` · ${input.scenarioFileLabel}` : ''}`;
        brief.push(`产物：需求卡${version ? ` ${version}` : ''}（${reqEntries.length} 条 REQ）· 验收场景（${scEntries.length} 条，frozen）`);
        brief.push(`门禁：${String(refs.status ?? state)}；基线：${firstSegment(String(refs.baselineRef ?? '—'))}`);
        const freezeLabel = versionFreezeLabel(String(refs.version ?? ''));
        status = `${freezeLabel === '待确认' ? '待确认' : '已冻结'} · ${version || '—'}`;
        if (freezeLabel === '待确认') statusKind = 'warn';
      } else {
        const version = firstSegment(String(refs.version ?? '')) || input.designVersion || '';
        for (const module of design?.modules ?? []) {
          items.push({ code: module.code, name: module.name, text: module.text, src: `${input.designFileLabel} §2` });
        }
        itemsLabel = `模块划分（${design?.modules.length ?? 0} 模块 · 设计说明 §2；点击看具体内容）`;
        note = `回归项 RC-001~RC-${String((design?.rcItems.length ?? 0) + 0).padStart(3, '0')}（设计说明 §5）覆盖全部验收场景；关键设计决策见设计说明。`;
        src = input.designFileLabel;
        brief.push(`产物：设计说明${version ? ` ${version}` : ''}（含过程总览五模块设计）`);
        brief.push(`门禁：机器自检 ${String(refs.selfCheckResult ?? '—')} + 人工确认（${String(refs.confirmedDialogRef ?? '—').slice(0, 40)}）`);
        // 冻结标签看阶段状态：未确认（review/running 等）=待确认——草案态不得标「已冻结」。
        const freezeLabel = (state === 'confirmed' || state === 'baselined' || state === 'merged')
          ? versionFreezeLabel(String(refs.version ?? ''))
          : '待确认';
        status = `${freezeLabel === '待确认' ? '待确认' : '已冻结'} · ${version || '—'}`;
        if (freezeLabel === '待确认') statusKind = 'warn';
      }
      cards.push({
        stageId: stage.stageId, name: stage.name, purpose: stage.purpose,
        status, statusKind, brief, itemsLabel, items, note, src,
      });
      continue;
    }

    // S03：无产物文件但有 stageEntry 摘要（编码门禁/构建/自测/返工）。
    const stageEntryRaw = (workItem as unknown as Record<string, unknown> | undefined)?.stageEntry as Record<string, unknown> | undefined;
    const stageEntry = stageEntryRaw?.[stage.stageId] as Record<string, unknown> | undefined;
    if (stageEntry) {
      // 返工轮次：reworkPending2（CR-005 轮，2026-12-26 起）优先；reworkPending（CR-003 轮）兜底。
      const rework = (stageEntry.reworkPending2 ?? stageEntry.reworkPending) as Record<string, unknown> | undefined;
      const exit = stageEntry.exit as Record<string, unknown> | undefined;
      const isolation = stageEntry.isolation as Record<string, unknown> | undefined;
      const items: ArtifactItem[] = [
        { code: '门禁', name: '编码门禁', text: String(stageEntry.gate ?? '—'), src: `${stageEntry.dialogRef ?? 'stageEntry'}` },
        { code: '准出', name: rework?.completedAt ? '机器准出（返工后重跑）' : '机器准出（旧范围）', text: `${String(exit?.buildResult ?? '—')}；${String(exit?.selftestResult ?? '—')}；${String(exit?.exitCheckResult ?? '—')}`, src: 'process/stages/' },
        { code: '代码', name: '代码位置', text: `commit ${String((exit?.commit ?? '—') as string).slice(0, 7)} @ 分支 ${String((isolation as Record<string, unknown> | undefined)?.branch ?? '—')}（worktree 隔离 REQ-011）`, src: 'git worktree' },
      ];
      if (rework) {
        items.push({ code: '返工', name: '返工范围', text: String(rework.scope ?? rework.reason ?? '—'), src: `WI-001.json#stageEntry.${stage.stageId}.reworkPending2` });
        items.push({ code: '证据', name: '旧证据状态', text: String(rework.evidenceStatus ?? '—'), src: 'REQ-013/§8.7' });
      }
      const started = rework?.startedAt ? `；返工启动 ${String(rework.startedAt).slice(5, 16).replace('T', ' ')}` : '';
      const uploadTarget = stageEntry.uploadTarget as Record<string, unknown> | undefined;
      cards.push({
        stageId: stage.stageId, name: stage.name, purpose: stage.purpose,
        status: rework?.completedAt
          ? `返工完成（${String(rework.completedAt).slice(5, 16).replace('T', ' ')}）· 机器准出重跑通过`
          : `进行中${started} · 旧范围机器准出已通过`,
        statusKind: rework?.completedAt ? 'current' : 'warn',
        brief: [
          `目标：${stage.purpose}`,
          `隔离：${String((isolation as Record<string, unknown> | undefined)?.worktree ?? '—')}`,
          `推送：${String(uploadTarget?.s03Push ?? '—').slice(0, 60)}`,
        ],
        itemsLabel: '阶段进入摘要（stageEntry；点击看具体内容）',
        items,
        note: rework?.completedAt
          ? 'UI 布局与交互以用户确认稿（docs/过程总览-UI预览-v0.6.html）为准；返工已在新构建版本上重跑证据（REQ-013 满足）；旧证据保留 pendingReview 标记、不沿用。'
          : 'UI 布局与交互以用户确认稿（docs/过程总览-UI预览-v0.6.html）为准；旧证据待复查不得沿用（REQ-013）。',
        src: `process/workitems/${workItem?.workItemId ?? 'WI-001'}.json（stageEntry.${stage.stageId}）`,
      });
      continue;
    }

    // 代码/测试/验收识别（用户指令 2026-12-30）：S04/S05 产物按英文执行器 id 落盘（test-report-*/
    // acceptance-record-*），中文约定与英文 id 任一命中即出真实卡（草案/进行中/已确认按阶段状态）；
    // 未生成保持占位。S03 代码产物不落 artifacts/（隔离 worktree REQ-011）：无 stageEntry 但阶段已开始
    // 时按阶段状态如实展示（进行中/机器准出/已合并），不再误报「未生成」。
    // 新识别分支仅覆盖 S03/S04/S05（S01/S02 有专属分支，解析失败不得落入此处误标）。
    const located = stage.stageId === 'S04'
      ? (input.testArtifact ?? null)
      : stage.stageId === 'S05' ? (input.acceptanceArtifact ?? null) : null;
    const isLateStage = stage.stageId === 'S03' || stage.stageId === 'S04' || stage.stageId === 'S05';
    if (isLateStage && (located !== null || state !== 'not-started')) {
      const version = located?.version ?? '';
      const finished = state === 'confirmed' || state === 'baselined' || state === 'merged';
      const started = state === 'running' || state === 'review' || state === 'inputs-ready';
      const label = stage.stageId === 'S04' ? '测试记录' : '验收记录';
      const status = stage.stageId === 'S03'
        ? (started ? '进行中 · 编码/构建/自测（隔离 worktree）' : (state === 'merged' ? '已合并' : '机器准出通过 · 代码在隔离分支'))
        : state === 'not-started' ? `草案 · ${version || '—'}`
          : started ? `进行中 · ${version || '—'}`
            : state === 'merged' ? `已合并 · ${version}` : `已确认 · ${version}`;
      const statusKind: StageArtifactCard['statusKind'] = stage.stageId === 'S03'
        ? (started ? 'warn' : 'current')
        : (finished ? 'frozen' : 'warn');
      cards.push({
        stageId: stage.stageId, name: stage.name, purpose: stage.purpose,
        status, statusKind,
        brief: [
          `目标：${stage.purpose}`,
          stage.stageId === 'S03'
            ? '代码位置：隔离 worktree/分支（REQ-011）；artifacts/S03 不落盘'
            : located ? `产物：${label} ${version}（${located.path}）` : `产物：${label} 未生成（阶段 ${state}）`,
        ],
        itemsLabel: '',
        items: [],
        note: stage.stageId === 'S03'
          ? 'S03 摘要（门禁/准出/提交/返工）由 stageEntry 填充；无 stageEntry 时按阶段状态与代码位置如实展示（用户指令 2026-12-30）。'
          : stage.stageId === 'S04'
            ? '测试执行依据 BuildRunner 真实记录（REQ-003/013）；结果与 Run/Evidence 一致；代码或环境变化后旧证据标记待复查、不沿用。'
            : '四动作独立（REQ-014）：体验/接受/放弃/继续修改；合并不自动触发正式发布，发布须单独授权。',
        src: located?.path ?? `process/workitems/${workItem?.workItemId ?? '—'}.json (stageStates.${stage.stageId})`,
      });
      continue;
    }
    // 未生成阶段：「未生成」占位（不注入模型固定描述——空项目不显示固定文案；内容随生成填充，用户指令 2026-12-26）。
    cards.push({
      stageId: stage.stageId, name: stage.name, purpose: stage.purpose,
      status: '未生成 · 阶段未开始', statusKind: 'none',
      brief: [],
      itemsLabel: '',
      items: [],
      note: '进入本阶段并生成产物后，此处填充真实产物记录。',
      src: `待生成（artifacts/${stage.stageId}/）`,
    });
  }
  return cards;
}

// ================= 主入口 =================

export interface BuildOverviewInput {
  storage: StorageAdapter;
  workItems: WorkItem[];
  model: { stages: Array<{ stageId: string; name: string; purpose: string; inputs: string[]; outputs: string[]; exitCriteria: string[] }> };
  pendingHumanNodes: Array<{ stageId: string; node: string; description: string }>;
  traceLinks: TraceLink[];
  openOpinions: Array<{ opinionId: string; stageId?: string; artifactId?: string; severity: string; title?: string }>;
  stateVersion: number;
  nowLabel?: string;
}

/** 只读读取项目数据（供 buildOverview 使用；全部防御式，缺文件不报错——如实显示占位）。 */
async function readProjectData(storage: StorageAdapter, workItem: WorkItem | undefined) {
  const readTextSafe = async (rel: string): Promise<string | null> => {
    try { return await storage.readText(rel); } catch { return null; }
  };
  const listChanges = async (): Promise<Array<Record<string, unknown>>> => {
    const names = await storage.listDir('process/changes').catch(() => [] as string[]);
    const result: Array<Record<string, unknown>> = [];
    for (const name of names) {
      // 2026-12-30 用户报告（工程视图待办重复）：CR-NNN-approval/impact/execution/migration 等子记录文件
      // 不是主变更记录——进入 crFiles 会被渲染成重复的「CR-NNN（state=—）」与无 crId 的「CR-?」待办；只取主记录。
      if (!/^CR-\d{3}\.json$/.test(name)) continue;
      const loaded = await storage.readJson<Record<string, unknown>>(`process/changes/${name}`).catch(() => null);
      if (loaded?.data) result.push(loaded.data);
    }
    return result;
  };
  const listBaselinesRaw = async (): Promise<Array<Record<string, unknown>>> => {
    const names = await storage.listDir('process/baselines').catch(() => [] as string[]);
    const result: Array<Record<string, unknown>> = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const loaded = await storage.readJson<Record<string, unknown>>(`process/baselines/${name}`).catch(() => null);
      if (loaded?.data) result.push(loaded.data);
    }
    return result;
  };
  const runsByStage = async (): Promise<Array<{ stageId: string; runs: Array<Record<string, unknown>> }>> => {
    if (!workItem) return [];
    const result: Array<{ stageId: string; runs: Array<Record<string, unknown>> }> = [];
    for (const stageId of ['S01', 'S02', 'S03', 'S04', 'S05']) {
      const names = await storage.listDir(`process/stages/${workItem.workItemId}-${stageId}/runs`).catch(() => [] as string[]);
      const runs: Array<Record<string, unknown>> = [];
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const loaded = await storage.readJson<Record<string, unknown>>(`process/stages/${workItem.workItemId}-${stageId}/runs/${name}`).catch(() => null);
        if (loaded?.data) runs.push(loaded.data);
      }
      if (runs.length > 0) result.push({ stageId, runs });
    }
    return result;
  };
  // 产物文件定位（CR-005/REQ-037：JSON 为存储真源）。stageRefs 优先，否则扫描目录取最新版本（版本排序，同版本 JSON 优先）。
  // JSON 文档→blocks→MD 内存渲染（MD 解析规则复用既有解析器——等价性经迁移核验在案）；MD 为未迁移工程兜底。
  const readArtifact = async (rel: string): Promise<string | null> => {
    if (rel.endsWith('.json')) {
      const loaded = await storage.readJson<unknown>(rel).catch(() => null);
      if (!loaded || !isArtifactDocument(loaded.data)) return null;
      return renderDocumentMarkdown(loaded.data);
    }
    return readTextSafe(rel);
  };
  // 约定兼容（用户指令 2026-12-30）：中文约定与英文执行器 id 任一命中（S02 design-spec-* 等）。
  // scope=当前工作项 id：产物文件名含 -WI-xxx-，限定当前工作项避免跨工作项文档泄漏
  // （多工作项工程下根工程 S01 卡曾显示其他 WI 的冻结版本——用户报告「依然不一致」类根因之一）。
  const locateArtifact = async (dir: string, keywords: string[], refPath?: unknown, scope?: string): Promise<{ path: string; content: string } | null> => {
    if (typeof refPath === 'string' && refPath) {
      const content = await readArtifact(refPath);
      if (content !== null) return { path: refPath, content };
    }
    const names = await storage.listDir(dir).catch(() => [] as string[]);
    const candidates = names.filter(name => keywords.some(keyword => name.includes(keyword)) && (!scope || name.includes(scope)) && (name.endsWith('.md') || name.endsWith('.json')))
      .map(name => {
        const version = /-v(\d+)\.(\d+)\.(json|md)$/.exec(name);
        return version
          ? { name, major: Number.parseInt(version[1] as string, 10), minor: Number.parseInt(version[2] as string, 10), json: version[3] === 'json' }
          : { name, major: 0, minor: 0, json: name.endsWith('.json') };
      })
      .sort((a, b) => a.major - b.major || a.minor - b.minor || Number(b.json) - Number(a.json));
    const latest = candidates[candidates.length - 1];
    if (!latest) return null;
    const content = await readArtifact(`${dir}/${latest.name}`);
    return content !== null ? { path: `${dir}/${latest.name}`, content } : null;
  };

  const [meta, crFiles, baselineFiles, requirement, scenario, design, runs] = await Promise.all([
    storage.readJson<Record<string, unknown>>('sf.json').catch(() => null),
    listChanges(),
    listBaselinesRaw(),
    locateArtifact('artifacts/S01', ['需求卡', 'requirement-card'], (workItem?.stageRefs?.S01 as Record<string, unknown> | undefined)?.requirementCard, workItem?.workItemId),
    locateArtifact('artifacts/S01', ['验收场景', 'acceptance-scenario'], (workItem?.stageRefs?.S01 as Record<string, unknown> | undefined)?.acceptanceScenarios, workItem?.workItemId),
    locateArtifact('artifacts/S02', ['设计说明', 'design-spec'], (workItem?.stageRefs?.S02 as Record<string, unknown> | undefined)?.designSpec, workItem?.workItemId),
    runsByStage(),
  ]);
  // 测试/验收识别（用户指令 2026-12-30）：英文执行器 id 与中文约定双命中；同样限定当前工作项避免跨 WI 泄漏。
  const [testArtifact, acceptanceArtifact] = await Promise.all([
    locateArtifact('artifacts/S04', ['测试', 'test'], undefined, workItem?.workItemId),
    locateArtifact('artifacts/S05', ['验收', 'acceptance'], undefined, workItem?.workItemId),
  ]);

  const artifactFileReaders = new Map<string, string>();
  if (requirement) artifactFileReaders.set(requirement.path, requirement.content);
  if (scenario) artifactFileReaders.set(scenario.path, scenario.content);
  if (design) artifactFileReaders.set(design.path, design.content);

  return { meta, crFiles, baselineFiles, requirement, scenario, design, runs, artifactFileReaders, testArtifact, acceptanceArtifact };
}

/** 主入口：组装过程总览只读数据（五模块 + 顶栏 + 状态机横条）。 */
export async function buildOverview(input: BuildOverviewInput): Promise<OverviewData> {
  // 当前工作项选择（用户指令 2026-12-29：顶栏与阶段卡片对应）：声明清单优先，回退非 abandoned 最新 updatedAt。
  const overviewMeta = await input.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);
  const declaredIds = Array.isArray(overviewMeta?.data?.workItems) ? (overviewMeta.data.workItems as string[]) : undefined;
  const workItem = selectCurrentWorkItem(input.workItems, declaredIds);
  const data = await readProjectData(input.storage, workItem);

  const requirementEntries = data.requirement ? parseRequirementEntries(data.requirement.content) : [];
  const scenarioEntries = data.scenario ? parseScenarioEntries(data.scenario.content) : [];
  const designParsed = data.design ? parseDesignSpec(data.design.content) : null;

  // 待复查证据统计（runs/ + evidence/ + gate-*.json 中 pendingReview=true 的文件）。
  const evidenceStaleByStage: Array<{ stageId: string; count: number; files: string[] }> = [];
  for (const { stageId, runs } of data.runs) {
    const staleFiles = runs.filter(run => run.pendingReview === true).map(run => String(run.runId ?? ''));
    if (workItem) {
      const base = `process/stages/${workItem.workItemId}-${stageId}`;
      for (const dir of ['evidence', '']) {
        const names = await input.storage.listDir(dir ? `${base}/${dir}` : base).catch(() => [] as string[]);
        for (const name of names) {
          if (dir === '' ? !name.startsWith('gate-') || !name.endsWith('.json') : !name.endsWith('.json')) continue;
          const loaded = await input.storage.readJson<Record<string, unknown>>(`${base}${dir ? `/${dir}` : ''}/${name}`).catch(() => null);
          if (loaded?.data?.pendingReview === true) {
            const id = String(loaded.data.runId ?? loaded.data.evidenceId ?? loaded.data.stageId ?? name);
            if (!staleFiles.includes(id)) staleFiles.push(id);
          }
        }
      }
    }
    if (staleFiles.length > 0) evidenceStaleByStage.push({ stageId, count: staleFiles.length, files: staleFiles });
  }

  const graph = deriveGraphData({
    workItems: input.workItems,
    declaredIds,
    requirementEntries,
    scenarioEntries,
    designSections: designParsed?.designSections ?? [],
    rcItems: designParsed?.rcItems ?? [],
    codeModules: designParsed?.codeModules ?? [],
    crFiles: data.crFiles,
    baselineFiles: data.baselineFiles,
    runsByStage: data.runs,
    traceLinks: input.traceLinks,
    artifactFileReaders: data.artifactFileReaders,
    designSectionFile: data.design?.path ?? 'artifacts/S02/设计说明-WI-001（最新）',
  });

  // 布局（列内纵排，确定性）。
  const positions = layoutGraphNodes(graph.nodes.map(node => ({ id: node.id, type: node.type })), DEFAULT_GRAPH_COLUMNS);
  const viewBox = graphViewBox(positions, DEFAULT_GRAPH_COLUMNS);
  const nodes: TraceNode[] = graph.nodes.map(node => {
    const position = positions[node.id] ?? { x: 0, y: 0 };
    return { ...node, x: position.x, y: position.y };
  });

  const baselineModule = deriveBaselineModule(data.baselineFiles);
  const todos = deriveTodos({
    workItem,
    pendingHumanNodes: input.pendingHumanNodes,
    crFiles: data.crFiles,
    baselineFiles: data.baselineFiles,
    openOpinions: input.openOpinions,
    evidenceStaleByStage,
  });

  const artifacts = deriveStageArtifacts({
    workItem,
    model: input.model,
    requirementMd: data.requirement?.content ?? null,
    scenarioMd: data.scenario?.content ?? null,
    designMd: data.design?.content ?? null,
    designFileLabel: data.design?.path ?? 'artifacts/S02/设计说明（最新）',
    requirementFileLabel: data.requirement?.path ?? 'artifacts/S01/需求卡（最新）',
    scenarioFileLabel: data.scenario?.path ?? 'artifacts/S01/验收场景（最新）',
    designVersion: data.design ? versionFromPath(data.design.path) : undefined,
    testArtifact: data.testArtifact ? { path: data.testArtifact.path, version: versionFromPath(data.testArtifact.path) } : null,
    acceptanceArtifact: data.acceptanceArtifact ? { path: data.acceptanceArtifact.path, version: versionFromPath(data.acceptanceArtifact.path) } : null,
  });

  // 顶栏 chips。
  const chips: OverviewChip[] = [];
  if (workItem) {
    chips.push({ text: `state: ${workItem.state}`, kind: 'state' });
    const stageEntryRaw = (workItem as unknown as Record<string, unknown>).stageEntry as Record<string, unknown> | undefined;
    const s03 = stageEntryRaw?.S03 as Record<string, unknown> | undefined;
    const reworkInfo = (s03?.reworkPending2 ?? s03?.reworkPending) as Record<string, unknown> | undefined;
    if (reworkInfo?.startedAt && !reworkInfo.completedAt && workItem.state === 'building') {
      chips.push({ text: 'S03 返工进行中（CR-004 UI + CR-005 JSON 真源）', kind: 'warn' });
    }
    const s01Ref = workItem.stageRefs?.S01 as Record<string, unknown> | undefined;
    const s02Ref = workItem.stageRefs?.S02 as Record<string, unknown> | undefined;
    const s01VersionText = String(s01Ref?.version ?? '');
    const s02VersionText = String(s02Ref?.version ?? '');
    const s01Version = firstSegment(s01VersionText);
    const s02Version = firstSegment(s02VersionText);
    if (s01Version) {
      const label = versionFreezeLabel(s01VersionText);
      chips.push({ text: `需求卡 ${s01Version}${label ? ' · ' + label : ''}`, kind: label === '待确认' ? 'warn' : 'plain' });
    }
    if (s02Version) {
      const label = versionFreezeLabel(s02VersionText);
      chips.push({ text: `设计 ${s02Version}${label ? ' · ' + label : ''}`, kind: label === '待确认' ? 'warn' : 'plain' });
    }
    if (baselineModule.current !== '—') chips.push({ text: `基线 ${baselineModule.current}`, kind: 'plain' });
    const used = workItem.budgetUsed;
    const limit = workItem.budget?.rounds;
    if (used && limit) chips.push({ text: `round ${used.rounds} / ${limit}${used.rounds > limit ? '（override）' : ''}`, kind: used.rounds > limit ? 'warn' : 'plain' });
  }

  // 状态机横条。
  const stripNodes: StripNode[] = [];
  const currentIndex = workItem ? WORKITEM_STATE_ORDER.indexOf(workItem.state) : -1;
  const terminal = workItem ? (workItem.state === 'merged' || workItem.state === 'abandoned') : false;
  WORKITEM_STATE_ORDER.forEach((state, index) => {
    const stageId = ['S01', 'S02', 'S03', 'S04', 'S05'][index] ?? '';
    const stageState = workItem?.stageStates?.[stageId];
    let note: string | undefined;
    if (stageState === 'confirmed' || stageState === 'baselined' || stageState === 'merged') note = `${stageId} 冻结`;
    else if (stageState === 'running') note = `${stageId} 进行中`;
    else if (index > currentIndex || terminal) note = undefined;
    else if (stageState === 'not-started') note = `${stageId} 待进入`;
    stripNodes.push({
      state,
      label: state,
      status: terminal ? 'done' : index < currentIndex ? 'done' : index === currentIndex ? 'current' : 'pending',
      note,
    });
  });
  stripNodes.push({ state: 'merged/abandoned', label: 'merged / abandoned', status: terminal ? 'done' : 'pending', note: terminal ? workItem?.state : undefined });

  // 模块④ 当前阶段详情词条。
  const detailEntries: StageDetailEntry[] = [];
  if (workItem) {
    const stageEntryRaw = (workItem as unknown as Record<string, unknown>).stageEntry as Record<string, unknown> | undefined;
    const s03 = stageEntryRaw?.S03 as Record<string, unknown> | undefined;
    const rework = (s03?.reworkPending2 ?? s03?.reworkPending) as Record<string, unknown> | undefined;
    const exit = s03?.exit as Record<string, unknown> | undefined;
    detailEntries.push({
      label: '当前阶段', kind: 'warn',
      value: `${workItem.state} · ${String(workItem.stateNote ?? '').slice(0, 100)}`,
    });
    if (s03) {
      detailEntries.push({ label: '编码门禁', kind: 'ok', value: String(s03.gate ?? '—').slice(0, 100) });
      detailEntries.push(rework?.completedAt
        ? { label: '准出证据', kind: 'ok', value: `返工后重跑通过：${String(exit?.exitCheckResult ?? '—').slice(0, 70)}；旧证据保留 pendingReview 标记、不沿用` }
        : { label: '准出证据', kind: 'warn', value: `旧证据 4 件 pendingReview=true（${String(rework?.evidenceStatus ?? '绑定旧需求范围').slice(0, 80)}）` });
      detailEntries.push({ label: '代码位置', kind: 'plain', value: `commit ${String((exit?.commit ?? '—') as string).slice(0, 7)} @ ${String((s03.isolation as Record<string, unknown> | undefined)?.branch ?? '—')}` });
    }
    detailEntries.push({
      label: '预算', kind: 'info',
      value: `round ${workItem.budgetUsed?.rounds ?? 0} / ${workItem.budget?.rounds ?? '—'}${(workItem.budgetUsed?.rounds ?? 0) > (workItem.budget?.rounds ?? Infinity) ? '（Q6 override 持续有效；红线 REQ-017 保留）' : ''}`,
    });
    const environment = (workItem as unknown as Record<string, unknown>).environment as Record<string, unknown> | undefined;
    if (environment) {
      const summary = Object.entries(environment)
        .filter(([key]) => !['probedAt', 'probeRule'].includes(key))
        .map(([key, value]) => `${key.split('_')[0]}：${String((value as Record<string, unknown>)?.status ?? '—').split('（')[0]}`)
        .join(' · ');
      detailEntries.push({ label: '环境', kind: 'info', value: summary });
    }
  }

  return {
    stateVersion: input.stateVersion,
    initialized: data.meta !== null,
    project: data.meta?.data ?? null,
    workItemIds: input.workItems.map(item => item.workItemId),
    topbar: {
      title: workItem ? `过程总览 · ${workItem.workItemId}` : '过程总览',
      subtitle: workItem?.title ?? '（无工作项）',
      chips,
    },
    stageStrip: {
      current: workItem?.state ?? '—',
      summary: workItem ? `当前阶段：${workItem.state}——${String(workItem.stateNote ?? '').slice(0, 120)}；阶段迁移后此处自动更新` : '（无工作项）',
      nodes: stripNodes,
    },
    artifacts,
    baselines: {
      ...baselineModule,
      src: data.baselineFiles.length > 0
        ? `process/baselines/${data.baselineFiles.map(file => `${String(file.baselineId)}.json`).join(' · ')}`
        : 'process/baselines/（无基线文件）',
    },
    todos: { groups: todos },
    trace: {
      nodeTypes: TRACE_NODE_TYPES,
      nodes,
      edges: graph.edges,
      columns: DEFAULT_GRAPH_COLUMNS.map(column => ({ label: column.label, x: column.x })),
      viewBox,
      counts: { nodes: nodes.length, edges: graph.edges.length },
      source: '数据源：进程文件结构派生（产物表格/CR/基线/Run）∪ TraceService 既有链接（links.jsonl）；交互语义见 graph-interaction.ts（REQ-022 零依赖渲染）',
    },
    stageDetail: {
      state: workItem?.state ?? '—',
      stateLabel: workItem ? `${workItem.state} · ${String(workItem.stageRefs?.__current ?? '')}` : '—',
      entries: detailEntries,
      src: workItem ? `process/workitems/${workItem.workItemId}.json` : '（无工作项）',
    },
  };
}
