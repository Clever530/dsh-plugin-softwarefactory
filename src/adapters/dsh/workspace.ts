/**
 * sf-adapters-dsh · 需求提出者工作区数据派生（CR-004/REQ-026~036，设计 §3.7；预览 v0.2）。
 * 只读路由 GET /sf/workspace：项目列表 + 六模块生命周期状态 + 显示顺序 + 资料权限矩阵 + 变更域。
 * 派生原则（设计 §3.7）：模块可用性由阶段状态与产物状态派生（stageStates/产物版本记录）；
 * 入口可见性（用户指令 2026-12-26）：按钮有效期=enabled 派生窗口，有效期外 Client 不渲染该按钮
 * （消失而非禁用提示）；gone 模块态不再展示「入口已消失」提示。
 * 显示顺序 Client 侧纯计算——常态：当前步骤置顶 + 已完成步骤按流程序 + 变更模块恒显，未进行步骤隐藏；
 * 变更态：按 CR.domains 自动排序（未显式设置 domains 的 CR 经 deriveDomainsFromTargets 自动识别），
 * 变更涉及域置顶（域间按流程序），其余按原显示序。
 * 写操作（新建/选择项目）经 POST /sf/action 与 sf_* 工具族（REQ-016 单写者）。
 */
import type { StorageAdapter } from '../../core/storage-interface.js';
import type { WorkItem } from '../../core/types.js';
import type { ProjectRecord } from '../../domain/project-registry.js';
import { MATERIAL_STEP_LABELS, MATERIAL_WHITELIST, type MaterialStep } from '../../domain/material-policy.js';
import { scanOrphanArtifacts, type OrphanSummary } from '../../domain/orphan-artifacts.js';
import { selectCurrentWorkItem } from '../../core/current-workitem.js';

export interface WorkspaceAction {
  id: string;
  label: string;
  /** 有效期窗口内=true；窗口外 Client 不渲染该按钮（消失，非禁用提示——用户指令 2026-12-26）。 */
  enabled: boolean;
  /** 可见按钮的提示文本（title）。 */
  note?: string;
  kind: 'generate' | 'view' | 'modify' | 'run' | 'accept' | 'change';
}

export interface WorkspaceModule {
  id: 'requirement' | 'design' | 'code' | 'test' | 'acceptance' | 'change';
  label: string;
  /** 未进行步骤隐藏（visible=false）；变更模块恒显。 */
  visible: boolean;
  /** 生命周期：ok=可用；gone=有效期已过（入口不展示、无提示）；none=未开始；pending=进行中。 */
  state: 'ok' | 'gone' | 'none' | 'pending';
  actions: WorkspaceAction[];
  note?: string;
}

export interface WorkspaceChangeInfo {
  crId: string;
  title: string;
  status: string;
  riskLevel: string;
  domains?: string[];
}

export interface WorkspaceData {
  stateVersion: number;
  initialized: boolean;
  /** 当前项目（sf.json 派生；未初始化 null）。 */
  project: { projectId: string | null; name: string | null; rootPath: string } | null;
  /** 项目列表（登记表 + 当前项目去重；选择栏数据源）。 */
  projects: ProjectRecord[];
  /** 未索引已有文档（缺陷①产品加固）：artifacts 有 WI 文档但 process/workitems 无登记的摘要；空=无孤儿。 */
  unindexed: OrphanSummary[];
  currentStage: string | null;
  /** 模块显示顺序（服务端派生；Client 按此渲染）。 */
  order: Array<WorkspaceModule['id']>;
  modules: WorkspaceModule[];
  /** 资料权限矩阵（REQ-036 卡片数据）。 */
  materialMatrix: Array<{ step: MaterialStep; label: string; whitelist: string[] }>;
  changes: WorkspaceChangeInfo[];
  /** 生效变更域（active CR 的 domains 并集——变更态排序依据）。 */
  activeDomains: string[];
}

export interface BuildWorkspaceInput {
  storage: StorageAdapter;
  workItems: WorkItem[];
  projects: ProjectRecord[];
  changes: WorkspaceChangeInfo[];
  stateVersion: number;
}

const MODULE_ORDER: Array<WorkspaceModule['id']> = ['requirement', 'design', 'code', 'test', 'acceptance', 'change'];
const MODULE_LABELS: Record<WorkspaceModule['id'], string> = {
  requirement: '需求生成与审核',
  design: '设计生成',
  code: '代码生成',
  test: '测试生成',
  acceptance: '验收确认',
  change: '变更',
};
/** 模块 ↔ 阶段映射（变更模块恒显，无阶段）。 */
const MODULE_STAGE: Partial<Record<WorkspaceModule['id'], string>> = {
  requirement: 'S01',
  design: 'S02',
  code: 'S03',
  test: 'S04',
  acceptance: 'S05',
};
/** 变更域 ↔ 模块映射（REQ-035 变更态排序）。 */
const DOMAIN_MODULE: Record<string, WorkspaceModule['id']> = {
  requirement: 'requirement',
  design: 'design',
  code: 'code',
  test: 'test',
  acceptance: 'acceptance',
};

/** 产物存在性（artifacts/<stage>/ 下有关键词文件即视为已生成）。
 * 约定兼容（用户指令 2026-12-30「依然不一致」）：S02/S03 执行器按英文 id 落盘（design-spec-* /
 * requirement-card-* 等），S01 按中文约定（需求卡-*）——中文约定与英文执行器 id 任一命中即视为已生成，
 * 保证面板与对话状态一致（执行器 id 统一为另一立项，见设计说明 §5 排除清单）。 */
async function hasArtifact(storage: StorageAdapter, stage: string, keywords: string[]): Promise<boolean> {
  const names = await storage.listDir(`artifacts/${stage}`).catch(() => [] as string[]);
  return names.some(name => keywords.some(keyword => name.includes(keyword)) && (name.endsWith('.json') || name.endsWith('.md')));
}

/** 阶段状态（workItem.stageStates；无工作项 not-started）。 */
function stageState(workItem: WorkItem | undefined, stageId: string): string {
  return workItem?.stageStates?.[stageId as keyof WorkItem['stageStates']] ?? 'not-started';
}

const STARTED_STATES = new Set(['running', 'confirmed', 'baselined', 'merged']);

/**
 * 六模块派生（设计 §3.7 生命周期；有效期窗口=enabled，窗口外按钮消失——用户指令 2026-12-26；
 * 出现/修改规则改由生成态驱动——用户指令 2026-12-29）：
 * ① 需求：查看=生成后；需求修改=需求已生成且设计未生成；生成需求=未生成时。
 * ② 设计：设计修改=设计已生成且代码未生成；生成设计=需求已生成且设计未生成；卡片可见=上一步（需求）已生成或本步已生成。
 * ③ 代码：代码修改=代码已生成且测试未生成；生成代码=设计已生成且代码未生成；卡片可见=上一步（设计）已生成或本步已生成。
 * ④ 测试：用例修改=测试已生成且验收未完成；生成=代码已生成且用例未生成（窗口至验收前）；卡片可见=上一步（代码）已生成或本步已生成。
 * ⑤ 验收：卡片可见=上一步（测试）已生成或验收已开始；体验/接受/放弃/继续修改=验收已开始且未完成（四动作独立 REQ-014）。
 * ⑥ 变更：工作区新建对话实现变更（恒显；跳转项目工作区新对话）。
 */
export async function buildWorkspaceData(input: BuildWorkspaceInput): Promise<WorkspaceData> {
  const meta = await input.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);
  // 当前工作项选择（用户指令 2026-12-29）：声明清单优先/非 abandoned 最新 updatedAt——视图与阶段对应。
  const currentWorkItem = selectCurrentWorkItem(
    input.workItems,
    Array.isArray(meta?.data?.workItems) ? (meta.data.workItems as string[]) : undefined,
  ) ?? input.workItems[input.workItems.length - 1];

  const s01State = stageState(currentWorkItem, 'S01');
  const s02State = stageState(currentWorkItem, 'S02');
  const s03State = stageState(currentWorkItem, 'S03');
  const s04State = stageState(currentWorkItem, 'S04');
  const s05State = stageState(currentWorkItem, 'S05');
  const designStarted = STARTED_STATES.has(s02State);
  const codeStarted = STARTED_STATES.has(s03State);
  const acceptanceDone = s05State === 'merged' || s05State === 'confirmed';

  const [reqGenerated, designGenerated, testCasesGenerated] = await Promise.all([
    hasArtifact(input.storage, 'S01', ['需求卡', 'requirement-card']),
    hasArtifact(input.storage, 'S02', ['设计说明', 'design-spec']),
    hasArtifact(input.storage, 'S04', ['测试', 'test']),
  ]);
  // 缺陷①产品加固：孤儿文档扫描（只读）——面板对「有文档无工作项」如实展示+一键索引入口。
  const unindexed = await scanOrphanArtifacts(
    input.storage,
    new Set(input.workItems.map(workItem => workItem.workItemId)),
  );
  // 代码生成：S03 阶段确认/冻结（产物在代码目录而非 artifacts/——stageEntry.S03.exit 在 overview 侧消费）。
  const codeGenerated = s03State === 'confirmed' || s03State === 'baselined' || s03State === 'merged';
  const acceptanceStarted = s05State !== 'not-started';

  // 显示顺序基础（REQ-034）：当前步骤置顶、未进行隐藏——可见=阶段序 <= 当前序 或 已生成；变更恒显。
  const stageIndex: Record<string, number> = { S01: 0, S02: 1, S03: 2, S04: 3, S05: 4 };
  const currentStageRaw = (currentWorkItem?.stageRefs?.__current as string | undefined) ?? null;
  const currentStageKey = currentStageRaw && /^S0[1-5]$/.test(currentStageRaw) ? currentStageRaw : 'S01';
  const currentIdx = stageIndex[currentStageKey] ?? 0;
  const visibleByStage = (stageId: string): boolean => (stageIndex[stageId] ?? 99) <= currentIdx;

  const modules: WorkspaceModule[] = [];

  // ① 需求生成与审核（用户规则 2026-12-29：修改=本步已生成且下一步未生成）。
  modules.push({
    id: 'requirement',
    label: MODULE_LABELS.requirement,
    visible: visibleByStage('S01') || reqGenerated,
    state: reqGenerated ? (designGenerated ? 'gone' : 'ok') : (s01State === 'not-started' ? 'none' : 'pending'),
    actions: [
      { id: 'req-generate', label: '生成需求', kind: 'generate', enabled: !reqGenerated },
      { id: 'req-view', label: '需求查看', kind: 'view', enabled: reqGenerated, note: '可全部缩放' },
      { id: 'req-modify', label: '需求修改', kind: 'modify', enabled: reqGenerated && !designGenerated },
    ],
    note: reqGenerated ? `需求卡已生成（${s01State === 'confirmed' || s01State === 'baselined' ? '已冻结' : '草案'}）` : '根据对话生成需求',
  });

  // ② 设计生成（卡片可见=上一步已生成或本步已生成；修改=本步已生成且代码未生成）。
  modules.push({
    id: 'design',
    label: MODULE_LABELS.design,
    visible: visibleByStage('S02') || designGenerated || reqGenerated,
    state: designGenerated ? (codeGenerated ? 'gone' : 'ok') : (designStarted ? 'pending' : 'none'),
    actions: [
      { id: 'design-generate', label: '生成设计', kind: 'generate', enabled: !designGenerated && reqGenerated },
      { id: 'design-view', label: '设计查看', kind: 'view', enabled: designGenerated, note: '可全部缩放' },
      { id: 'design-modify', label: '设计修改', kind: 'modify', enabled: designGenerated && !codeGenerated },
    ],
    note: designGenerated ? `设计说明已生成（${s02State === 'confirmed' || s02State === 'baselined' ? '已冻结' : '草案'}）` : '根据初始对话（需求生成前）与需求生成设计',
  });

  // ③ 代码生成（卡片可见=上一步已生成或本步已生成；修改=本步已生成且测试未生成——用户规则 2026-12-29 取代「无失效条件」）。
  modules.push({
    id: 'code',
    label: MODULE_LABELS.code,
    visible: visibleByStage('S03') || codeGenerated || designGenerated,
    state: codeGenerated ? 'ok' : (codeStarted ? 'pending' : 'none'),
    actions: [
      { id: 'code-generate', label: '生成代码', kind: 'generate', enabled: designGenerated && !codeGenerated },
      { id: 'code-view', label: '代码生成结果', kind: 'view', enabled: codeGenerated, note: '跳转代码目录' },
      { id: 'code-modify', label: '代码修改', kind: 'modify', enabled: codeGenerated && !testCasesGenerated, note: '代码生成后出现，测试生成后消失（用户规则 2026-12-29）' },
    ],
    note: codeGenerated ? '代码已生成' : '根据设计生成代码',
  });

  // ④ 测试生成（卡片可见=上一步已生成或本步已生成；修改=本步已生成且验收未完成——用户规则 2026-12-29）。
  const testWindow = codeGenerated && !acceptanceDone;
  modules.push({
    id: 'test',
    label: MODULE_LABELS.test,
    visible: visibleByStage('S04') || testCasesGenerated || codeGenerated,
    state: testCasesGenerated ? 'ok' : (s04State !== 'not-started' ? 'pending' : 'none'),
    actions: [
      { id: 'test-cases-generate', label: '生成测试用例', kind: 'generate', enabled: testWindow && !testCasesGenerated },
      { id: 'test-cases-view', label: '用例查看', kind: 'view', enabled: testCasesGenerated },
      { id: 'test-cases-modify', label: '用例修改', kind: 'modify', enabled: testCasesGenerated && !acceptanceDone, note: '测试生成后出现，验收完成后消失' },
      { id: 'test-run', label: '进行测试', kind: 'run', enabled: testCasesGenerated },
      { id: 'test-results', label: '测试结果查看', kind: 'view', enabled: testCasesGenerated, note: '与 Run/Evidence 一致' },
    ],
    note: testCasesGenerated ? '测试用例已生成——执行窗口开放' : '根据需求和设计生成测试用例（默认不读代码；放大须用户确认——Q10）',
  });

  // ⑤ 验收确认（卡片可见=上一步已生成或验收已开始）。
  modules.push({
    id: 'acceptance',
    label: MODULE_LABELS.acceptance,
    visible: visibleByStage('S05') || acceptanceStarted || testCasesGenerated,
    state: acceptanceDone ? 'gone' : (acceptanceStarted ? 'pending' : 'none'),
    actions: [
      { id: 'accept-preview', label: '体验', kind: 'accept', enabled: acceptanceStarted && !acceptanceDone },
      { id: 'accept-accept', label: '接受', kind: 'accept', enabled: acceptanceStarted && !acceptanceDone, note: '四动作独立（REQ-014）——合并不自动发布' },
      { id: 'accept-abandon', label: '放弃', kind: 'accept', enabled: acceptanceStarted && !acceptanceDone, note: '放弃不影响原版本（REQ-014）' },
      { id: 'accept-continue', label: '继续修改', kind: 'accept', enabled: acceptanceStarted && !acceptanceDone, note: '四动作独立（REQ-014）' },
    ],
    note: acceptanceDone ? '验收已完成' : '对应 S05 验收流程（体验/接受/放弃/继续修改，四动作独立）',
  });

  // ⑥ 变更（恒显）。
  modules.push({
    id: 'change',
    label: MODULE_LABELS.change,
    visible: true,
    state: input.changes.length > 0 ? 'ok' : 'none',
    actions: [
      { id: 'change-new', label: '工作区新建对话实现变更', kind: 'change', enabled: true, note: '跳转项目工作区并开启新对话——CR 变更流程 §7' },
    ],
    note: input.changes.length > 0 ? `变更 ${input.changes.length} 项（CR 记录可追溯；变更域自动识别排序）` : '工作区新建对话实现变更——CR 记录可追溯',
  });

  // 显示顺序（REQ-034/REQ-035）。
  const currentModule = (Object.keys(MODULE_STAGE) as Array<WorkspaceModule['id']>)
    .find(id => MODULE_STAGE[id] === currentStageKey);
  const activeDomains = computeActiveDomains(input.changes);
  const order = computeDisplayOrder(modules, currentModule, activeDomains);

  const materialMatrix = (Object.keys(MATERIAL_WHITELIST) as MaterialStep[]).map(step => ({
    step,
    label: MATERIAL_STEP_LABELS[step],
    whitelist: ['initial-chat', ...(MATERIAL_WHITELIST[step] as readonly string[])],
  }));

  return {
    stateVersion: input.stateVersion,
    initialized: meta !== null,
    project: meta?.data
      ? {
        projectId: (meta.data.projectId as string | undefined) ?? null,
        name: (meta.data.name as string | undefined) ?? null,
        rootPath: (meta.data.projectRoot as string | undefined) ?? '',
      }
      : null,
    projects: input.projects,
    unindexed,
    currentStage: currentStageRaw,
    order,
    modules,
    materialMatrix,
    changes: input.changes,
    activeDomains,
  };
}

/** 生效变更域（active CR 的 domains 并集——变更态排序依据；closed/rejected/cancelled 不参与）。 */
export function computeActiveDomains(changes: Array<{ status: string; domains?: string[] }>): string[] {
  const active = new Set<string>();
  for (const change of changes) {
    const isActive = change.status !== 'closed' && change.status !== 'rejected' && change.status !== 'cancelled';
    if (isActive && change.domains) for (const domain of change.domains) active.add(domain);
  }
  return [...active];
}

/** 阶段 → 变更域（type=stage 目标映射）。 */
const STAGE_DOMAIN: Record<number, string> = { 1: 'requirement', 2: 'design', 3: 'code', 4: 'test', 5: 'acceptance' };
/** 产物家族前缀 → 变更域（自动识别映射；数组顺序即匹配优先级——验收场景先于验收）。 */
const TARGET_DOMAIN_PATTERNS: Array<[RegExp, string]> = [
  [/^需求卡/, 'requirement'],
  [/^验收场景/, 'requirement'],
  [/^设计说明/, 'design'],
  [/^测试/, 'test'],
  [/^验收/, 'acceptance'],
];
/** 变更域流程序（并集去重输出序）。 */
const DOMAIN_FLOW: string[] = ['requirement', 'design', 'code', 'test', 'acceptance'];

/**
 * 变更域自动识别（用户指令 2026-12-26：读取变更单后自动识别变更域并排序，无需人工勾选）：
 * CR 未显式设置 domains 时的派生依据——targets 中产物目标按家族前缀映射（需求卡/验收场景→requirement、
 * 设计说明→design、测试*→test、验收*→acceptance）；代码目标（type=code）→code；
 * 阶段目标（type=stage + S0X）→对应域。多目标取并集，按流程序输出去重排序；
 * 无法识别 → 空数组（排序回退常态）。显式 domains 始终优先（调用方在读取层保证）。
 */
export function deriveDomainsFromTargets(targets: unknown): string[] {
  const found = new Set<string>();
  const list = Array.isArray(targets) ? targets : [];
  for (const target of list) {
    let type = '';
    let id = '';
    if (typeof target === 'string') id = target;
    else if (target !== null && typeof target === 'object') {
      const record = target as Record<string, unknown>;
      if (typeof record.type === 'string') type = record.type;
      if (typeof record.id === 'string') id = record.id;
    }
    if (type === 'code') { found.add('code'); continue; }
    if (type === 'stage') {
      const match = /^S0([1-5])$/.exec(id);
      const domain = match ? STAGE_DOMAIN[Number(match[1])] : undefined;
      if (domain) found.add(domain);
      continue;
    }
    let matched = false;
    for (const [pattern, domain] of TARGET_DOMAIN_PATTERNS) {
      if (pattern.test(id)) { found.add(domain); matched = true; break; }
    }
    if (!matched && /^src([\\/]|$)/.test(id)) found.add('code');
  }
  return DOMAIN_FLOW.filter(domain => found.has(domain));
}

/**
 * 显示顺序（设计 §3.7 REQ-034/REQ-035）：
 * 常态：当前步骤置顶 + 已完成步骤按流程序 + 变更模块（⑥）恒显（最后），未进行步骤隐藏。
 * 变更态：变更涉及域置顶（域间按流程序），其余按原显示序。
 */
export function computeDisplayOrder(
  modules: WorkspaceModule[],
  currentModule: WorkspaceModule['id'] | undefined,
  activeDomains: string[],
): Array<WorkspaceModule['id']> {
  const visible = modules.filter(module => module.visible).map(module => module.id);
  const base: Array<WorkspaceModule['id']> = visible.filter(id => id !== 'change');
  // 常态序：已完成（非 none/pending 之外的可见模块）按流程序；当前置顶。
  const flow = MODULE_ORDER.filter(id => id !== 'change' && base.includes(id));
  const normal: WorkspaceModule['id'][] = [];
  if (currentModule && base.includes(currentModule)) {
    normal.push(currentModule);
    for (const id of flow) if (id !== currentModule) normal.push(id);
  } else {
    for (const id of flow) normal.push(id);
  }
  // 变更态：涉及域模块置顶（域间按流程序），其余按常态序。
  const domainModules = activeDomains
    .map(domain => DOMAIN_MODULE[domain])
    .filter((id): id is WorkspaceModule['id'] => !!id && base.includes(id));
  const ordered: WorkspaceModule['id'][] = [];
  if (domainModules.length > 0) {
    const byFlow = MODULE_ORDER.filter(id => id !== 'change' && domainModules.includes(id));
    ordered.push(...byFlow);
    for (const id of normal) if (!byFlow.includes(id)) ordered.push(id);
  } else {
    ordered.push(...normal);
  }
  // 变更模块恒显最后。
  if (visible.includes('change')) ordered.push('change');
  // 隐藏模块不入列（未进行步骤隐藏——visible=false 已由 modules 过滤）。
  return ordered;
}
