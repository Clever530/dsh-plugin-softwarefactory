/**
 * sf-adapters-dsh · 需求提出者工作区数据派生（CR-004/REQ-026~036，设计 §3.7；预览 v0.2）。
 * 只读路由 GET /sf/workspace：项目列表 + 六模块生命周期状态 + 显示顺序 + 资料权限矩阵 + 变更域。
 * 派生原则（设计 §3.7）：模块可用性由阶段状态与产物状态派生（stageStates/产物版本记录）；
 * 显示顺序 Client 侧纯计算——常态：当前步骤置顶 + 已完成步骤按流程序 + 变更模块恒显，未进行步骤隐藏；
 * 变更态：按 CR.domains 排序——变更涉及域置顶（域间按流程序），其余按原显示序。
 * 写操作（新建/选择项目、变更域设置）经 POST /sf/action 与 sf_* 工具族（REQ-016 单写者）。
 */
import type { StorageAdapter } from '../../core/storage-interface.js';
import type { WorkItem } from '../../core/types.js';
import type { ProjectRecord } from '../../domain/project-registry.js';
import { MATERIAL_STEP_LABELS, MATERIAL_WHITELIST, type MaterialStep } from '../../domain/material-policy.js';

export interface WorkspaceAction {
  id: string;
  label: string;
  enabled: boolean;
  /** 入口消失原因/提示（gone 状态说明）。 */
  note?: string;
  kind: 'generate' | 'view' | 'modify' | 'run' | 'accept' | 'change';
}

export interface WorkspaceModule {
  id: 'requirement' | 'design' | 'code' | 'test' | 'acceptance' | 'change';
  label: string;
  /** 未进行步骤隐藏（visible=false）；变更模块恒显。 */
  visible: boolean;
  /** 生命周期：ok=可用；gone=入口已使用/消失；none=未开始；pending=进行中。 */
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

/** 产物存在性（artifacts/<stage>/ 下有关键词文件即视为已生成）。 */
async function hasArtifact(storage: StorageAdapter, stage: string, keyword: string): Promise<boolean> {
  const names = await storage.listDir(`artifacts/${stage}`).catch(() => [] as string[]);
  return names.some(name => name.includes(keyword) && (name.endsWith('.json') || name.endsWith('.md')));
}

/** 阶段状态（workItem.stageStates；无工作项 not-started）。 */
function stageState(workItem: WorkItem | undefined, stageId: string): string {
  return workItem?.stageStates?.[stageId as keyof WorkItem['stageStates']] ?? 'not-started';
}

const STARTED_STATES = new Set(['running', 'confirmed', 'baselined', 'merged']);

/**
 * 六模块派生（设计 §3.7 生命周期）：
 * ① 需求：生成入口使用一次后消失（产物存在→gone）；查看可全部缩放；修改=生成后、设计开始前。
 * ② 设计：修改=设计生成后、代码生成开始前（代码开始→消失）。
 * ③ 代码：修改代码生成后始终可用（无失效条件）。
 * ④ 测试：修改窗口=代码生成后至验收前；执行=用例生成后；结果与 Run/Evidence 一致。
 * ⑤ 验收：S05 流程（体验/接受/放弃，四动作独立 REQ-014）。
 * ⑥ 变更：工作区新建对话实现变更（恒显）。
 */
export async function buildWorkspaceData(input: BuildWorkspaceInput): Promise<WorkspaceData> {
  const workItem = input.workItems[input.workItems.length - 1];
  const meta = await input.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);

  const s01State = stageState(workItem, 'S01');
  const s02State = stageState(workItem, 'S02');
  const s03State = stageState(workItem, 'S03');
  const s04State = stageState(workItem, 'S04');
  const s05State = stageState(workItem, 'S05');
  const designStarted = STARTED_STATES.has(s02State);
  const codeStarted = STARTED_STATES.has(s03State);
  const acceptanceDone = s05State === 'merged' || s05State === 'confirmed';

  const [reqGenerated, designGenerated, testCasesGenerated] = await Promise.all([
    hasArtifact(input.storage, 'S01', '需求卡'),
    hasArtifact(input.storage, 'S02', '设计说明'),
    hasArtifact(input.storage, 'S04', '测试'),
  ]);
  // 代码生成：S03 阶段确认/冻结（产物在代码目录而非 artifacts/——stageEntry.S03.exit 在 overview 侧消费）。
  const codeGenerated = s03State === 'confirmed' || s03State === 'baselined' || s03State === 'merged';
  const acceptanceStarted = s05State !== 'not-started';

  // 显示顺序基础（REQ-034）：当前步骤置顶、未进行隐藏——可见=阶段序 <= 当前序 或 已生成；变更恒显。
  const stageIndex: Record<string, number> = { S01: 0, S02: 1, S03: 2, S04: 3, S05: 4 };
  const currentStageRaw = (workItem?.stageRefs?.__current as string | undefined) ?? null;
  const currentStageKey = currentStageRaw && /^S0[1-5]$/.test(currentStageRaw) ? currentStageRaw : 'S01';
  const currentIdx = stageIndex[currentStageKey] ?? 0;
  const visibleByStage = (stageId: string): boolean => (stageIndex[stageId] ?? 99) <= currentIdx;

  const modules: WorkspaceModule[] = [];

  // ① 需求生成与审核。
  modules.push({
    id: 'requirement',
    label: MODULE_LABELS.requirement,
    visible: visibleByStage('S01') || reqGenerated,
    state: reqGenerated ? (designStarted ? 'gone' : 'ok') : (s01State === 'not-started' ? 'none' : 'pending'),
    actions: [
      { id: 'req-generate', label: '生成需求', kind: 'generate', enabled: !reqGenerated, note: reqGenerated ? '入口使用一次后消失（产物已生成）' : undefined },
      { id: 'req-view', label: '需求查看', kind: 'view', enabled: reqGenerated, note: reqGenerated ? undefined : '待需求生成（可全部缩放）' },
      { id: 'req-modify', label: '需求修改', kind: 'modify', enabled: reqGenerated && !designStarted, note: !reqGenerated ? '待需求生成' : designStarted ? '设计生成已开始——修改入口消失' : undefined },
    ],
    note: reqGenerated ? `需求卡已生成（${s01State === 'confirmed' || s01State === 'baselined' ? '已冻结' : '草案'}）` : '根据对话生成需求——入口使用一次后消失',
  });

  // ② 设计生成。
  modules.push({
    id: 'design',
    label: MODULE_LABELS.design,
    visible: visibleByStage('S02') || designGenerated,
    state: designGenerated ? (codeStarted ? 'gone' : 'ok') : (designStarted ? 'pending' : 'none'),
    actions: [
      { id: 'design-generate', label: '生成设计', kind: 'generate', enabled: !designGenerated && reqGenerated, note: designGenerated ? '入口使用一次后消失（产物已生成）' : !reqGenerated ? '待需求生成' : undefined },
      { id: 'design-view', label: '设计查看', kind: 'view', enabled: designGenerated, note: designGenerated ? undefined : '待设计生成（可全部缩放）' },
      { id: 'design-modify', label: '设计修改', kind: 'modify', enabled: designGenerated && !codeStarted, note: !designGenerated ? '待设计生成' : codeStarted ? '代码生成已开始——修改入口消失' : undefined },
    ],
    note: designGenerated ? `设计说明已生成（${s02State === 'confirmed' || s02State === 'baselined' ? '已冻结' : '草案'}）` : '根据初始对话（需求生成前）与需求生成设计',
  });

  // ③ 代码生成。
  modules.push({
    id: 'code',
    label: MODULE_LABELS.code,
    visible: visibleByStage('S03') || codeGenerated,
    state: codeGenerated ? 'ok' : (codeStarted ? 'pending' : 'none'),
    actions: [
      { id: 'code-generate', label: '生成代码', kind: 'generate', enabled: designGenerated && !codeGenerated, note: codeGenerated ? '代码已生成（修改始终可用）' : !designGenerated ? '待设计生成' : undefined },
      { id: 'code-view', label: '结果查看', kind: 'view', enabled: codeGenerated, note: codeGenerated ? undefined : '待代码生成' },
      { id: 'code-modify', label: '代码修改', kind: 'modify', enabled: codeGenerated, note: codeGenerated ? undefined : '代码生成后始终可用（无失效条件）——待代码生成' },
    ],
    note: codeGenerated ? '代码已生成——修改无失效条件' : '根据设计生成代码',
  });

  // ④ 测试生成。
  const testWindow = codeGenerated && !acceptanceDone;
  modules.push({
    id: 'test',
    label: MODULE_LABELS.test,
    visible: visibleByStage('S04') || testCasesGenerated,
    state: testCasesGenerated ? 'ok' : (s04State !== 'not-started' ? 'pending' : 'none'),
    actions: [
      { id: 'test-cases-generate', label: '生成测试用例', kind: 'generate', enabled: testWindow && !testCasesGenerated, note: testCasesGenerated ? '入口使用一次后消失（用例已生成）' : !testWindow ? '修改窗口=代码生成后至验收前' : undefined },
      { id: 'test-cases-view', label: '用例查看', kind: 'view', enabled: testCasesGenerated, note: testCasesGenerated ? undefined : '待用例生成' },
      { id: 'test-cases-modify', label: '用例修改', kind: 'modify', enabled: testWindow, note: testWindow ? undefined : '窗口=代码生成后至验收前' },
      { id: 'test-run', label: '进行测试', kind: 'run', enabled: testCasesGenerated, note: testCasesGenerated ? undefined : '用例生成后可用' },
      { id: 'test-results', label: '测试结果查看', kind: 'view', enabled: testCasesGenerated, note: '与 Run/Evidence 一致' },
    ],
    note: testCasesGenerated ? '测试用例已生成——执行窗口开放' : '根据需求和设计生成测试用例（默认不读代码；放大须用户确认——Q10）',
  });

  // ⑤ 验收确认。
  modules.push({
    id: 'acceptance',
    label: MODULE_LABELS.acceptance,
    visible: visibleByStage('S05') || acceptanceStarted,
    state: acceptanceDone ? 'gone' : (acceptanceStarted ? 'pending' : 'none'),
    actions: [
      { id: 'accept-preview', label: '体验', kind: 'accept', enabled: acceptanceStarted && !acceptanceDone, note: acceptanceDone ? '验收已完成' : !acceptanceStarted ? '待进入验收（S05）' : undefined },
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
      { id: 'change-new', label: '工作区新建对话实现变更', kind: 'change', enabled: true, note: '对应 CR 变更流程 §7' },
    ],
    note: input.changes.length > 0 ? `变更 ${input.changes.length} 项（CR 记录可追溯）` : '工作区新建对话实现变更——CR 记录可追溯',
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