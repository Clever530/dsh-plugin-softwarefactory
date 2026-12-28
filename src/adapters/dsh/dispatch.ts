/**
 * sf-adapters-dsh · 阶段按钮派发（dispatch-stage，dogfooding 修复 2）：
 * 工作区「生成需求/生成设计/生成代码/测试/变更」按钮此前 navigate-only（只跳转会话不派发阶段任务）。
 * 本模块按用户打包 spec 把当前会话对话打包落盘 project 的 dialogue/ 下，并产出新会话播种指令（prompt）：
 *   S01 生成需求：原始会话（当前）对话**原文** → dialogue/transcript-<workItemId>.json；
 *   S02 生成设计：修改需求的会话（当前）**归纳总结** → dialogue/design-input-<workItemId>.md；
 *   S03 生成代码 / S04 测试 / S05 验收：不读对话——prompt 只引用需求/设计/测试产物；
 *   CR  变更：原始会话（当前）**归纳总结** → dialogue/change-input-<workItemId>.md。
 * 「归纳总结」（S02/CR）由要素池+澄清清单+相关产物组装（DialogueKit/sf_* 的 AI 产物），不新调 LLM——保可靠。
 * 会话读取（ctx.sessions）为最 risky 路径：sessions 服务缺失/无 cwd 匹配会话时**优雅降级**为
 * 要素池+澄清+产物打包，并在结果与落盘文件中如实标注 transcriptSource='degraded'（REQ-018 不伪造）。
 */
import type { ChangeRequest } from '../../core/types.js';
import type { SfRuntime } from '../../runtime.js';
import type { SfLiveSession, SfSessionAccess, SfTranscriptMessage } from './context.js';
import { DialogueKit, type ClarificationItem, type ElementPoolItem } from '../../executors/dialogue-kit.js';
import { AUDIT_ACTIONS } from '../../core/storage-interface.js';
import { selectCurrentWorkItem } from '../../core/current-workitem.js';

export const DISPATCH_STAGE_IDS = ['S01', 'S02', 'S03', 'S04', 'S05', 'CR'] as const;
export type DispatchStageId = (typeof DISPATCH_STAGE_IDS)[number];

export interface DispatchInput {
  stageId: string;
  workItemId?: string;
  projectId?: string;
}

export interface DispatchResult {
  ok: boolean;
  error?: string;
  message?: string;
  stageId?: DispatchStageId;
  workItemId?: string;
  /** 新会话播种指令（client 经 uiWorkspace.startSession(wsId,{prompt}) 写入草稿）。 */
  prompt?: string;
  /** 打包文件（工程根相对路径；S03/S04/S05 无打包文件——prompt 只引用产物）。 */
  packagePath?: string;
  /** 对话来源：sessions=cwd 匹配读到原文；degraded=降级（要素池+澄清+产物）；not-applicable=本阶段不读对话。 */
  transcriptSource?: 'sessions' | 'degraded' | 'not-applicable';
  /** 降级/局限如实列明（REQ-018）。 */
  degraded?: string[];
}

export interface DispatchDeps {
  sessionAccess?: SfSessionAccess;
  now?: () => string;
}

/** 打包/提示常量（上限防 transcript 膨胀；文件为真源，prompt 只引用+摘要）。 */
const MAX_TRANSCRIPT_MESSAGES = 1000;
const MAX_MESSAGE_CHARS = 20000;
const MAX_INLINE_ELEMENTS = 40;
const MAX_INLINE_ELEMENT_CHARS = 200;
const MAX_ARTIFACT_REFS_PER_STAGE = 20;

/** 各阶段读取的产物阶段（S03/S04/S05/CR 不读对话——只引用产物；S01 以对话存档为依据）。 */
const STAGE_ARTIFACT_STAGES: Record<DispatchStageId, string[]> = {
  S01: [],
  S02: ['S01'],
  S03: ['S01', 'S02'],
  S04: ['S01', 'S02'],
  S05: ['S01', 'S02', 'S04'],
  CR: ['S01', 'S02'],
};

/** 打包文件名（S01 原文 JSON；S02/CR 归纳 MD；S03/S04/S05 无）。 */
export function packagePathFor(stageId: DispatchStageId, workItemId: string): string | undefined {
  if (stageId === 'S01') return `dialogue/transcript-${workItemId}.json`;
  if (stageId === 'S02') return `dialogue/design-input-${workItemId}.md`;
  if (stageId === 'CR') return `dialogue/change-input-${workItemId}.md`;
  return undefined;
}

/** 目录同一性（win32 大小写不敏感；去尾分隔符）。 */
export function sameDirectory(a: string, b: string): boolean {
  const norm = (value: string): string => {
    const trimmed = value.replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
  };
  return norm(a) === norm(b);
}

/**
 * 项目会话挑选（协调者方案）：cwd === projectRoot 的 live 会话；排除 subagent/side/rewind（顶层会话才是
 * 「原始会话/当前会话」）；多个匹配时最近活动优先（事件数 seq 最大者，并列取 createdAt 最新）。
 * 无匹配 → null（调用方降级）。
 */
export function pickProjectSession(sessions: SfLiveSession[], projectRoot: string): SfLiveSession | null {
  const candidates = sessions.filter(session =>
    !session.origin
    && typeof session.cwd === 'string' && session.cwd.length > 0
    && sameDirectory(session.cwd, projectRoot));
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) =>
    (b.seq ?? 0) - (a.seq ?? 0) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return sorted[0] ?? null;
}

/** ContentBlock 数组 → 文本（仅 text 块；与 dsh-llm extractTextContent 同语义）。 */
export function extractBlockText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
      const text = (block as { text?: unknown }).text;
      if (typeof text === 'string') parts.push(text);
    }
  }
  return parts.join('\n');
}

/**
 * 会话消息 → 对话原文条目：user（仅 source.kind='user' 的直接人类输入；合成注入
 * instructions/catalog/notice/relay/recall 等不是对话原文）+ assistant（模型回复 text）。
 * tool/developer/system 不入对话原文。上限截断如实标注（truncated 由调用方置）。
 */
export function deriveTranscriptMessages(session: { deriveMessages?: unknown }): SfTranscriptMessage[] {
  if (typeof session.deriveMessages !== 'function') return [];
  try {
    const messages = (session.deriveMessages as () => unknown)();
    if (!Array.isArray(messages)) return [];
    const result: SfTranscriptMessage[] = [];
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      const record = message as { role?: unknown; content?: unknown; source?: { kind?: unknown } };
      if (record.role === 'user') {
        if (record.source !== undefined && record.source !== null
          && typeof record.source === 'object'
          && record.source.kind !== undefined && record.source.kind !== 'user') continue;
      } else if (record.role !== 'assistant') {
        continue;
      }
      const text = extractBlockText(record.content);
      if (text.trim().length === 0) continue;
      result.push({ role: record.role === 'user' ? 'user' : 'assistant', text: text.slice(0, MAX_MESSAGE_CHARS) });
      if (result.length >= MAX_TRANSCRIPT_MESSAGES) break;
    }
    return result;
  } catch {
    return [];
  }
}

/**
 * live Session 对象（DSH 结构面）→ SfLiveSession。防御式读取（字段缺失/类型不符按缺省）；
 * sessions 服务结构变化时降级为空消息而非抛错。
 */
export function describeLiveSession(raw: unknown): SfLiveSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const session = raw as {
    id?: unknown;
    header?: { cwd?: unknown; origin?: unknown; createdAt?: unknown };
    seq?: unknown;
    deriveMessages?: unknown;
  };
  const id = typeof session.id === 'string' ? session.id : '';
  if (!id) return null;
  const header = session.header ?? {};
  return {
    id,
    cwd: typeof header.cwd === 'string' ? header.cwd : undefined,
    origin: typeof header.origin === 'string' ? header.origin : undefined,
    createdAt: typeof header.createdAt === 'number' ? header.createdAt : undefined,
    seq: typeof session.seq === 'number' ? session.seq : undefined,
    messages: deriveTranscriptMessages(session),
  };
}

/** 产物引用收集（artifacts/<stage>/ 下 json/md 文件；排序；每阶段上限）。 */
async function collectArtifactRefs(storage: SfRuntime['storage'], stages: string[]): Promise<string[]> {
  const refs: string[] = [];
  for (const stage of stages) {
    const names = await storage.listDir(`artifacts/${stage}`).catch(() => [] as string[]);
    refs.push(...names
      .filter(name => name.endsWith('.json') || name.endsWith('.md'))
      .sort()
      .slice(0, MAX_ARTIFACT_REFS_PER_STAGE)
      .map(name => `artifacts/${stage}/${name}`));
  }
  return refs;
}

function truncateElementText(text: string): string {
  return text.length > MAX_INLINE_ELEMENT_CHARS ? `${text.slice(0, MAX_INLINE_ELEMENT_CHARS - 1)}…` : text;
}

/** 要素池内联摘要块（prompt 播种用；文件为真源；空池返回 ''）。 */
function elementSummaryBlock(elements: ElementPoolItem[]): string {
  if (elements.length === 0) return '';
  return ['要素摘要（真源见要素池文件）：', ...inlineElementLines(elements)].join('\n');
}

function inlineElementLines(elements: ElementPoolItem[]): string[] {
  return elements.slice(0, MAX_INLINE_ELEMENTS)
    .map(item => `- [${item.kind}] ${truncateElementText(item.text.replace(/\s+/g, ' ').trim())}`);
}

export interface TranscriptDocumentInput {
  stageId: DispatchStageId;
  workItemId: string;
  projectRoot: string;
  session: SfLiveSession | null;
  transcriptSource: 'sessions' | 'degraded';
  capturedAt: string;
  elements: ElementPoolItem[];
  clarifications: ClarificationItem[];
  truncated: boolean;
  degraded: string[];
}

/** S01 对话原文存档文档（JSON；要素池/澄清清单快照随附——对话工程落盘物同包传递）。 */
export function buildTranscriptDocument(input: TranscriptDocumentInput): Record<string, unknown> {
  const messages = input.session?.messages ?? [];
  return {
    kind: 'sf-dialogue-transcript',
    stageId: input.stageId,
    workItemId: input.workItemId,
    projectRoot: input.projectRoot,
    sessionId: input.session?.id ?? null,
    sessionCwd: input.session?.cwd ?? null,
    capturedAt: input.capturedAt,
    transcriptSource: input.transcriptSource,
    messageCount: messages.length,
    truncated: input.truncated,
    messages,
    elements: input.elements,
    clarifications: input.clarifications,
    degraded: input.degraded,
  };
}

export interface SummaryDocumentInput {
  stageId: 'S02' | 'CR';
  workItemId: string;
  capturedAt: string;
  elements: ElementPoolItem[];
  clarifications: ClarificationItem[];
  artifactRefs: string[];
  transcriptPath?: string;
  transcriptExists: boolean;
  changes: ChangeRequest[];
  degraded: string[];
}

/**
 * S02/CR 归纳总结文档（MD）。归纳来源=要素池+澄清清单+相关产物清单（本身是 AI 产物/sf_* 落盘物），
 * 不新调 LLM（协调者方案——保可靠）；文档头如实声明组装来源。
 */
export function buildSummaryDocument(input: SummaryDocumentInput): string {
  const lines: string[] = [];
  const title = input.stageId === 'S02' ? '设计输入归纳' : '变更输入归纳';
  lines.push(`# ${title}（${input.stageId}）——${input.workItemId}`);
  lines.push('');
  lines.push(`> 生成：dispatch-stage（${input.capturedAt}）。归纳总结由要素池 + 澄清清单 + 相关产物组装（AI 产物/sf_* 落盘物），未新调 LLM。`);
  if (input.degraded.length > 0) {
    lines.push(`> 降级/局限：${input.degraded.join('；')}`);
  }
  lines.push('');
  lines.push(`## 1. 要素池（dialogue/element-pool-${input.workItemId}.json）`);
  if (input.elements.length === 0) {
    lines.push('- （要素池为空——新会话应先经 sf_dialogue extract-elements 补齐对话要素）');
  } else {
    for (const item of input.elements) {
      const source = item.source?.dialogRef ? `（来源：${item.source.dialogRef}）` : '';
      lines.push(`- [${item.kind}] ${item.elementId}：${item.text}${source} 状态=${item.status}`);
    }
  }
  lines.push('');
  lines.push(`## 2. 澄清清单（dialogue/clarification-${input.workItemId}.json）`);
  if (input.clarifications.length === 0) {
    lines.push('- （无澄清记录）');
  } else {
    for (const item of input.clarifications) {
      const answer = item.status === 'answered' && item.answer ? ` 回答：${item.answer}（${item.decidedBy ?? '未记录'}）` : '';
      const recommendation = item.recommendation ? ` 建议：${item.recommendation}` : '';
      lines.push(`- [${item.status}] ${item.questionId}：${item.question}${answer}${recommendation}`);
    }
  }
  lines.push('');
  lines.push('## 3. 相关产物');
  if (input.artifactRefs.length === 0) {
    lines.push('- （暂无产物）');
  } else {
    for (const ref of input.artifactRefs) lines.push(`- ${ref}`);
  }
  lines.push('');
  lines.push('## 4. 对话存档');
  if (input.transcriptPath && input.transcriptExists) {
    lines.push(`- ${input.transcriptPath}（原始对话原文存档，如需逐字核对可读）`);
  } else if (input.transcriptPath) {
    lines.push(`- ${input.transcriptPath}（未生成——本工作项无对话原文存档）`);
  } else {
    lines.push('- （无）');
  }
  if (input.stageId === 'CR') {
    lines.push('');
    lines.push(`## 5. 既有变更单（CR）`);
    if (input.changes.length === 0) {
      lines.push('- （无既有 CR）');
    } else {
      for (const cr of input.changes) {
        const domains = cr.domains && cr.domains.length > 0 ? ` 变更域=${cr.domains.join(',')}` : '';
        lines.push(`- ${cr.crId}：${cr.title} 状态=${cr.status} 风险=${cr.riskLevel}${domains}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

export interface StagePromptInput {
  stageId: DispatchStageId;
  workItemId: string;
  packagePath?: string;
  artifactRefs: string[];
  elements: ElementPoolItem[];
  transcriptSource: 'sessions' | 'degraded' | 'not-applicable';
  degraded: string[];
}

const DISCIPLINE_FOOTER = [
  '过程纪律（软件工厂五阶段 S01→S05）：',
  '- 人工节点决定（confirm-requirements/design-confirm/test-review/acceptance-decision）必须由用户作出，如实记录决定人与对话引用；',
  '- 构建/测试必须真实执行，禁止伪造证据（REQ-003/013）；缺环境如实标记未验证并列明缺口（REQ-018）；',
  '- 过程数据以文件为准（process/、artifacts/、dialogue/），不依赖长会话记忆。',
].join('\n');

/**
 * 新会话播种指令（client 经 uiWorkspace.startSession(wsId,{prompt,agentPreset}) 写入草稿，用户确认后发送）。
 * S01 引用对话存档；S02/CR 引用归纳文档+产物；S03/S04/S05 不读对话——只引用产物。
 */
export function buildStagePrompt(input: StagePromptInput): string {
  const wi = input.workItemId;
  const elementBlock = elementSummaryBlock(input.elements);
  const degradedBlock = input.degraded.length > 0
    ? `注意（降级/局限，如实对待）：${input.degraded.join('；')}`
    : '';
  const artifactList = input.artifactRefs.length > 0
    ? input.artifactRefs.map(ref => `- ${ref}`).join('\n')
    : '（暂无产物）';
  /** 可选块拼装：非空才入列（前后各留一空行分隔）。 */
  const optional = (block: string): string[] => (block ? ['', block] : []);

  const blocks: string[] = [];
  if (input.stageId === 'S01') {
    const basis = input.packagePath
      ? `对话存档 ${input.packagePath}（原始对话原文${input.transcriptSource === 'degraded' ? '——降级：未读到会话原文，以要素池/澄清为准' : ' + 要素池/澄清清单快照'}）`
      : '对话要素（经要素池/澄清清单）';
    blocks.push(
      `执行 S01 需求生成（阶段分支会话，工作项 ${wi}）。`,
      '',
      `依据：${basis}；要素池 dialogue/element-pool-${wi}.json；澄清清单 dialogue/clarification-${wi}.json。`,
      ...optional(elementBlock), ...optional(degradedBlock),
      '',
      '要求：',
      `1. 先查 SF 工程状态（sf_project status）与工作项 ${wi}；`,
      '2. 核对要素齐套：缺目标/边界要素或存在未决澄清时，如实列缺口，先经 sf_dialogue 补齐要素/澄清（或请用户裁决）再生成；',
      '3. 按 S01 执行器规则生成需求卡与验收场景（artifacts/S01/），经人工节点 confirm-requirements 交用户确认；',
      '4. 本会话为需求阶段分支：不得开始编码或软件开发。',
      '',
      DISCIPLINE_FOOTER,
    );
  } else if (input.stageId === 'S02') {
    blocks.push(
      `执行 S02 设计生成（阶段分支会话，工作项 ${wi}）。`,
      '',
      input.packagePath
        ? `依据：归纳总结文档 ${input.packagePath}（由修改需求的会话归纳：要素池+澄清清单+相关产物组装）。`
        : '依据：需求产物。',
      `相关产物：\n${artifactList}`,
      ...optional(elementBlock), ...optional(degradedBlock),
      '',
      '要求：',
      '1. 读取归纳文档与需求卡（sf_artifact 或文件读取），核对要素与澄清已闭环；',
      '2. 按 S02 执行器规则生成设计说明（artifacts/S02/），含回归检查单（覆盖验收场景）与范围外排除清单（REQ-010）；',
      '3. 经人工节点 design-confirm 交用户确认冻结；',
      '4. 本会话为设计阶段分支：不得开始编码或软件开发。',
      '',
      DISCIPLINE_FOOTER,
    );
  } else if (input.stageId === 'S03') {
    blocks.push(
      `执行 S03 代码生成（阶段分支会话，工作项 ${wi}）。本会话不读对话——只用设计产物。`,
      '',
      `依据（设计说明为准出冻结版本）：\n${artifactList}`,
      ...optional(degradedBlock),
      '',
      '要求：',
      '1. 读取设计说明与需求卡/验收场景（sf_artifact 或文件读取）；',
      '2. 按 S03 执行器规则实现代码；构建/测试经 BuildRunner 真实执行（npm.cmd run build/test）；',
      `3. Run/Evidence 证据落 process/stages/${wi}-S03/，不伪造（REQ-003/013）；`,
      '4. 完成后经 S03 门禁准出，交人工节点复核。',
      '',
      DISCIPLINE_FOOTER,
    );
  } else if (input.stageId === 'S04') {
    blocks.push(
      `执行 S04 测试（阶段分支会话，工作项 ${wi}）。本会话不读对话——只用需求+设计产物。`,
      '',
      `依据：\n${artifactList}`,
      ...optional(degradedBlock),
      '',
      '要求：',
      '1. 读取需求卡与设计说明，按 S04 执行器规则生成测试用例（artifacts/S04/）并执行；',
      '2. 场景判定诚实：无环境/未执行标 unverified 并列明缺口（REQ-018），不得放宽验收条件（REQ-012）；',
      `3. Run/Evidence 证据落 process/stages/${wi}-S04/；`,
      '4. 经人工节点 test-review 交用户复核。',
      '',
      DISCIPLINE_FOOTER,
    );
  } else if (input.stageId === 'S05') {
    blocks.push(
      `执行 S05 验收（阶段分支会话，工作项 ${wi}）。`,
      '',
      `依据：\n${artifactList}`,
      ...optional(degradedBlock),
      '',
      '要求：',
      '1. 按 S05 执行器规则组织验收：体验/接受/放弃/继续修改为四个独立动作（REQ-014），合并不自动发布；',
      '2. 验收决定由用户作出（acceptance-decision 人工节点），如实记录决定人；',
      '3. 正式发布须单独授权。',
      '',
      DISCIPLINE_FOOTER,
    );
  } else {
    // CR
    blocks.push(
      `执行变更流程（CR 分支会话，工作项 ${wi}）。`,
      '',
      input.packagePath
        ? `依据：归纳总结文档 ${input.packagePath}（由原始会话归纳：要素池+澄清清单+相关产物+既有 CR 列表组装）。`
        : '依据：既有 CR 与产物。',
      `相关产物：\n${artifactList}`,
      ...optional(elementBlock), ...optional(degradedBlock),
      '',
      '要求：',
      '1. 先查既有 CR（sf_change list）避免重复立项；',
      '2. 与用户澄清变更内容后创建 CR（sf_change create；变更域自动识别排序 REQ-035）；',
      '3. 按 §7 流程推进：影响分析→按风险分级审批（L3/L4 升级人工）→执行（下游证据标待复查）→验证关闭；',
      '4. 不跳过审批分级；触及验收场景/目标边界的体验版变更升级 CR（REQ-020）。',
      '',
      DISCIPLINE_FOOTER,
    );
  }
  return blocks.join('\n');
}

/**
 * dispatch-stage 主流程（Host POST /sf/action 消费）：校验 → 解析工作项 → 按阶段打包落盘 dialogue/ →
 * 产出播种 prompt。会话读取经 deps.sessionAccess（host.ts 接线 ctx.sessions）；不可得/无匹配 → 降级。
 */
export async function handleDispatchStage(
  runtime: SfRuntime,
  input: DispatchInput,
  deps?: DispatchDeps,
): Promise<DispatchResult> {
  const stageId = (typeof input.stageId === 'string' ? input.stageId.trim().toUpperCase() : '') as DispatchStageId;
  if (!DISPATCH_STAGE_IDS.includes(stageId)) {
    return { ok: false, error: 'validation', message: `stageId 须为 ${DISPATCH_STAGE_IDS.join('/')}` };
  }
  const now = deps?.now ?? (() => new Date().toISOString());
  const capturedAt = now();

  // 工作项解析：显式指定 > 当前工作项（声明清单优先/非 abandoned 最新 updatedAt——用户指令 2026-12-29）> 无（如实占位）。
  const workItems = runtime.engine.listWorkItems();
  const explicit = typeof input.workItemId === 'string' ? input.workItemId.trim() : '';
  const workItemId = explicit || selectCurrentWorkItem(workItems)?.workItemId || 'no-workitem';

  const kit = new DialogueKit(runtime.storage);
  const [elements, clarifications] = await Promise.all([
    kit.listElements(workItemId).catch(() => [] as ElementPoolItem[]),
    kit.listClarifications(workItemId).catch(() => [] as ClarificationItem[]),
  ]);
  const artifactRefs = await collectArtifactRefs(runtime.storage, STAGE_ARTIFACT_STAGES[stageId]);
  const degraded: string[] = [];

  // ---- 对话读取（仅 S01/S02/CR 读对话；S03/S04/S05 不读） ----
  let session: SfLiveSession | null = null;
  let transcriptSource: DispatchResult['transcriptSource'] = 'not-applicable';
  let truncated = false;
  if (stageId === 'S01' || stageId === 'S02' || stageId === 'CR') {
    let sessions: SfLiveSession[] = [];
    try {
      sessions = deps?.sessionAccess?.listLiveSessions() ?? [];
    } catch (err) {
      degraded.push(`sessions 服务读取失败：${String(err)}`);
    }
    session = pickProjectSession(sessions, runtime.projectRoot);
    if (session) {
      transcriptSource = 'sessions';
      if (session.messages.length >= MAX_TRANSCRIPT_MESSAGES) {
        truncated = true;
        degraded.push(`对话消息数达上限 ${MAX_TRANSCRIPT_MESSAGES}，已截断（真源为会话日志）`);
      }
    } else {
      transcriptSource = 'degraded';
      degraded.push('未读到项目会话对话（sessions 服务不可用，或无 cwd 匹配项目根的顶层 live 会话）——降级为要素池+澄清+产物打包');
    }
    if (workItems.length === 0 && !explicit) {
      degraded.push('无工作项——打包文件以占位 id no-workitem 落盘；新会话应先创建/确认工作项');
    }
  }

  // ---- 打包落盘 ----
  let packagePath: string | undefined;
  if (stageId === 'S01') {
    const rel = `dialogue/transcript-${workItemId}.json`;
    packagePath = rel;
    const document = buildTranscriptDocument({
      stageId, workItemId, projectRoot: runtime.projectRoot, session,
      transcriptSource: transcriptSource === 'sessions' ? 'sessions' : 'degraded',
      capturedAt, elements, clarifications, truncated, degraded,
    });
    await runtime.storage.writeJson(rel, document);
  } else if (stageId === 'S02' || stageId === 'CR') {
    const rel = stageId === 'S02'
      ? `dialogue/design-input-${workItemId}.md`
      : `dialogue/change-input-${workItemId}.md`;
    packagePath = rel;
    const exists = await runtime.storage.exists(rel).catch(() => false);
    // 归纳文档引用对话存档（若此前 S01 已落盘）——逐字核对入口。
    const transcriptRef = `dialogue/transcript-${workItemId}.json`;
    let changes: ChangeRequest[] = [];
    if (stageId === 'CR') {
      changes = await runtime.changes.list().catch(() => [] as ChangeRequest[]);
    }
    const summary = buildSummaryDocument({
      stageId, workItemId, capturedAt, elements, clarifications,
      artifactRefs, transcriptPath: transcriptRef, transcriptExists: exists, changes, degraded,
    });
    await runtime.storage.writeText(rel, summary);
  }

  // ---- 审计（dispatch-stage 留痕；REQ-016 单写者：面板动作与工具族共享领域服务，打包为适配层派生） ----
  await runtime.storage.appendAudit({
    ts: capturedAt,
    actor: 'sf-adapter', role: 'agent(dsh-adapter)',
    action: AUDIT_ACTIONS.stageDispatch,
    object: `${stageId}:${workItemId}`,
    before: '', after: packagePath ?? '(prompt-only)',
    reason: '需求提出者工作区阶段按钮派发（dispatch-stage）', dialogRef: '',
  }).catch(() => undefined);

  const prompt = buildStagePrompt({
    stageId, workItemId, packagePath, artifactRefs, elements,
    transcriptSource: transcriptSource ?? 'not-applicable',
    degraded,
  });
  return {
    ok: true, stageId, workItemId, prompt,
    ...(packagePath ? { packagePath } : {}),
    transcriptSource: transcriptSource ?? 'not-applicable',
    ...(degraded.length > 0 ? { degraded } : {}),
  };
}
