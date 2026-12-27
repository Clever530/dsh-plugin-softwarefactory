/**
 * sf-adapters-dsh · sf_* 工具族（大纲 §10.1：十工具；返回带 revision 乐观锁；写操作自动审计 §8.6）。
 * 工具只编排领域服务（一操作两调用方：工具与面板共享服务方法，逻辑只实现一次）。
 * 用户专属动作（确认/验收决定/发布授权）须携带 dialogRef（对话确认引用）——工具不代替用户裁决。
 */
import type {
  DshToolDefinition, TextContentBlock,
} from './context.js';
import type { SfRuntime } from '../../runtime.js';
import type { JsonValue } from '../../core/types.js';
import { SfError } from '../../core/errors.js';
import { AUDIT_ACTIONS } from '../../core/storage-interface.js';
import { PreviewChangeEscalationError } from '../../domain/preview-runtime.js';
import { DialogueKit, type ElementPoolItem } from '../../executors/dialogue-kit.js';

/** sf_review 工具参数（精确类型；避免 string|string[] 污染）。 */
interface ReviewToolArgs {
  action: string;
  workItemId?: string;
  stageId?: string;
  artifactId?: string;
  baseVersion?: string;
  author?: string;
  role?: string;
  type?: 'suggestion' | 'defect' | 'question' | 'preview-feedback';
  severity?: 'L0' | 'L1' | 'L2' | 'L3' | 'L4';
  location?: string;
  content?: string;
  expected?: string;
  opinionId?: string;
  status?: 'adopted' | 'partially-adopted' | 'rejected' | 'resolved';
  resolution?: string;
  resolvedBy?: string;
  version?: string;
  decision?: 'confirm' | 'reject' | 'confirm-with-conditions';
  decider?: string;
  comment?: string;
  conditions?: string[];
  fromVersion?: string;
  toVersion?: string;
  path?: 'A' | 'B';
  opinionIds?: string[];
  diffSummary?: string;
  testEvidenceIds?: string[];
  dialogRef?: string;
}

/** sf_baseline 工具参数。 */
interface BaselineToolArgs {
  action: string;
  baselineId?: string;
  basis?: string;
  artifactVersions?: string[];
  createdBy?: string;
  note?: string;
  a?: string;
  b?: string;
  dialogRef?: string;
}

type ToolResult = Record<string, unknown> & { ok: boolean };

function text(value: unknown): TextContentBlock[] {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

function schema(properties: Record<string, unknown>, required: string[], description?: string): Record<string, unknown> {
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
    ...(description ? { description } : {}),
  };
}

const OBJECT_SCHEMA: Record<string, unknown> = { type: 'object', additionalProperties: true };

async function withRevision(runtime: SfRuntime, path: string, result: ToolResult): Promise<ToolResult> {
  try {
    result.revision = await runtime.storage.readRevision(path);
  } catch {
    result.revision = null;
  }
  return result;
}

/**
 * 深度剥离工具返回值中的 undefined（对象属性/数组元素）。
 * DSH 宿主对工具返回值做无损 JSON 校验（snapshotJsonValue/walkJsonValue）：嵌套 undefined 会触发
 * ToolOutputError "value is not lossless JSON"（INVALID_TOOL_OUTPUT）整个返回值被拒——即便副作用
 * （落盘）已成功（2026-12-27 缺陷修复：sf_dialogue extract-elements 的 source.excerpt 嵌套 undefined）。
 * 可选字段因此整体省略而非置 undefined。
 */
function stripUndefinedDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(entry => stripUndefinedDeep(entry)).filter(entry => entry !== undefined);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      out[key] = stripUndefinedDeep(entry);
    }
    return out;
  }
  return value;
}

/**
 * 工具返回值统一 guard：按调用解析 runtime（CR-006 会话感知，resolveRuntime 由 host 注入）→ 执行
 * → 无损剥离（stripUndefinedDeep，v1.6 缺陷修复不变量不回退）→ 如实标注 resolvedProjectRoot
 * （设计 v1.4 §3.8：实际解析到的工程根可排查；附加字段，无损 JSON 口径不变）。
 */
async function guard(resolveRuntime: Promise<SfRuntime>, fn: (runtime: SfRuntime) => Promise<ToolResult>): Promise<ToolResult> {
  let runtime: SfRuntime | undefined;
  try {
    runtime = await resolveRuntime;
    const result = stripUndefinedDeep(await fn(runtime)) as ToolResult;
    result.resolvedProjectRoot = runtime.projectRoot;
    return result;
  } catch (err) {
    const label = runtime ? { resolvedProjectRoot: runtime.projectRoot } : {};
    if (err instanceof PreviewChangeEscalationError) {
      return { ...label, ok: false, escalated: true, crId: err.crId, error: err.code, message: err.message };
    }
    if (err instanceof SfError) {
      return { ...label, ok: false, error: err.code, message: err.message };
    }
    return { ...label, ok: false, error: 'internal', message: String(err) };
  }
}

export function buildTools(resolveRuntime: (exec: unknown) => Promise<SfRuntime>): DshToolDefinition[] {
  const tools: DshToolDefinition[] = [];

  // ---------- sf_project ----------
  tools.push({
    name: 'sf_project',
    description: 'SF 项目：初始化（sf.json）、状态总览、工程数据可迁移导出（默认排除私聊/凭据/敏感日志）、项目登记（CR-004/REQ-026：列表/新建/选择/删除——新建=工作区根下建目录+初始化+登记，选择=更新 lastOpenedAt，删除=仅注销登记保留磁盘文件；工作区/会话切换由 Client DSH 原生链路完成）。',
    parameters: schema({
      action: { type: 'string', enum: ['init', 'status', 'export', 'list-projects', 'create-project', 'select-project', 'delete-project'], description: 'init=初始化项目元信息；status=项目与工作项总览；export=可迁移导出；list-projects=项目登记列表；create-project=新建项目（工作区根下）；select-project=项目选择；delete-project=注销项目登记（磁盘文件保留）' },
      name: { type: 'string', description: 'init：项目名称；create-project：新项目名' },
      processModel: { type: 'string', description: 'init：过程模型 id（默认 waterfall-5）' },
      mode: { type: 'string', enum: ['exploration', 'standard', 'rigorous'], description: 'init：生产模式' },
      targetDir: { type: 'string', description: 'export：导出目录（缺省=临时目录 sf-export-<ts>）' },
      projectId: { type: 'string', description: 'select-project/delete-project：项目 id' },
      dialogRef: { type: 'string', description: '对话来源引用（审计）' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as { action: string; name?: string; processModel?: string; mode?: string; targetDir?: string; projectId?: string; dialogRef?: string };
      if (input.action === 'list-projects') {
        const projects = await runtime.projects.list();
        return { ok: true, projects };
      }
      if (input.action === 'create-project') {
        if (!input.name) return { ok: false, error: 'validation', message: 'create-project 需要 name' };
        try {
          const { project, created } = await runtime.projects.create({ name: input.name, dialogRef: input.dialogRef });
          return {
            ok: true, project, created,
            next: created
              ? 'Client 经 DSH 原生链路 workspaces.create({path})+startSession 开启绑定工作区的新对话（目录骨架已建）'
              : '同名项目已存在——已关联既有项目（未重复创建）；Client 跳转至该项目工作区',
          };
        } catch (err) {
          return { ok: false, error: 'validation', message: String(err instanceof Error ? err.message : err) };
        }
      }
      if (input.action === 'select-project') {
        if (!input.projectId) return { ok: false, error: 'validation', message: 'select-project 需要 projectId' };
        try {
          const project = await runtime.projects.select(input.projectId, input.dialogRef);
          return { ok: true, project, next: 'Client 经 DSH 原生链路切换工作区与会话' };
        } catch (err) {
          return { ok: false, error: 'validation', message: String(err instanceof Error ? err.message : err) };
        }
      }
      if (input.action === 'delete-project') {
        if (!input.projectId) return { ok: false, error: 'validation', message: 'delete-project 需要 projectId' };
        try {
          await runtime.projects.remove(input.projectId, input.dialogRef);
          return { ok: true, removed: input.projectId, note: '仅注销登记记录；磁盘项目文件保留（REQ-017 红线：不删除真实数据）' };
        } catch (err) {
          return { ok: false, error: 'validation', message: String(err instanceof Error ? err.message : err) };
        }
      }
      if (input.action === 'init') {
        const existing = await runtime.storage.readJson<Record<string, unknown>>('sf.json');
        if (existing) {
          return { ok: false, error: 'already-initialized', message: 'sf.json 已存在；修改配置请经用户裁决（§8.3 只增不改）' };
        }
        if (!input.name) return { ok: false, error: 'validation', message: 'init 需要 name' };
        const at = new Date().toISOString();
        const meta = {
          schemaVersion: 1,
          projectId: 'sf',
          name: input.name,
          processModel: input.processModel ?? runtime.model.modelId,
          mode: input.mode ?? 'standard',
          gatePolicy: 'machine-first',
          projectRoot: runtime.projectRoot,
          locale: 'zh',
          budgetDefaults: { rounds: 8, minutes: 60, tokens: 200000 },
          riskDefaults: 'L2',
          designBaseline: 'docs/软件设计大纲.md（V0.3）',
          workItems: [],
          createdAt: at,
          updatedAt: at,
        };
        await runtime.storage.writeJson('sf.json', meta);
        await runtime.storage.appendAudit({
          ts: at, actor: 'sf-adapter', role: 'agent(dsh-adapter)', action: AUDIT_ACTIONS.projectInit,
          object: 'sf.json', before: '', after: `project=${input.name} model=${meta.processModel}`, reason: '项目初始化', dialogRef: input.dialogRef ?? '',
        });
        return withRevision(runtime, 'sf.json', { ok: true, project: meta });
      }
      if (input.action === 'status') {
        const meta = await runtime.storage.readJson<Record<string, unknown>>('sf.json');
        const workItems = runtime.engine.listWorkItems();
        return {
          ok: true,
          initialized: meta !== null,
          project: meta?.data ?? null,
          // 工具返回值须经 harness 无损 JSON 校验：undefined 值改为 null（缺失阶段引用如实标 null）。
          workItems: workItems.map(wi => ({ workItemId: wi.workItemId, title: wi.title, state: wi.state, currentStage: (wi.stageRefs?.__current as string | undefined) ?? null })),
          gaps: [],
        };
      }
      if (input.action === 'export') {
        const target = await runtime.storage.exportProject({ excludePrivateChat: true, excludeCredentials: true, excludeSensitiveLogs: true });
        await runtime.storage.appendAudit({
          ts: new Date().toISOString(), actor: 'sf-adapter', role: 'agent(dsh-adapter)', action: 'project.export',
          object: 'project', before: '', after: target, reason: '工程数据可迁移导出（默认排除私聊/凭据/敏感日志，§3.5）', dialogRef: input.dialogRef ?? '',
        });
        void input.targetDir;
        return { ok: true, targetDir: target };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  // ---------- sf_workitem ----------
  tools.push({
    name: 'sf_workitem',
    description: '工作项：创建（生产单元，§4.2）、查询、列表、放弃（不影响原版本，REQ-014）。状态推进由阶段门禁驱动。',
    parameters: schema({
      action: { type: 'string', enum: ['create', 'get', 'list', 'abandon'] },
      workItemId: { type: 'string' },
      title: { type: 'string' },
      goal: { type: 'string' },
      scope: { type: 'array', items: { type: 'string' } },
      invariants: { type: 'array', items: { type: 'string' } },
      scenarioIds: { type: 'array', items: { type: 'string' } },
      riskLevel: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
      reason: { type: 'string', description: 'abandon：原因（审计）' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, never> & {
        action: string; workItemId?: string; title?: string; goal?: string; scope?: string[];
        invariants?: string[]; scenarioIds?: string[]; riskLevel?: 'L0' | 'L1' | 'L2' | 'L3' | 'L4'; reason?: string; dialogRef?: string;
      };
      if (input.action === 'create') {
        if (!input.title || !input.goal) return { ok: false, error: 'validation', message: 'create 需要 title/goal' };
        const workItem = await runtime.engine.createWorkItem({
          title: input.title,
          goal: input.goal,
          scope: input.scope ?? [],
          invariants: input.invariants ?? [],
          scenarioIds: input.scenarioIds ?? [],
          riskLevel: input.riskLevel ?? 'L2',
          dialogRef: input.dialogRef,
        });
        return withRevision(runtime, `process/workitems/${workItem.workItemId}.json`, { ok: true, workItem });
      }
      if (input.action === 'get') {
        if (!input.workItemId) return { ok: false, error: 'validation', message: 'get 需要 workItemId' };
        const workItem = runtime.engine.getWorkItem(input.workItemId);
        return workItem ? { ok: true, workItem } : { ok: false, error: 'not-found', message: input.workItemId };
      }
      if (input.action === 'list') {
        return { ok: true, workItems: runtime.engine.listWorkItems() };
      }
      if (input.action === 'abandon') {
        if (!input.workItemId || !input.reason) return { ok: false, error: 'validation', message: 'abandon 需要 workItemId/reason' };
        const workItem = await runtime.engine.abandonWorkItem(input.workItemId, input.reason, { dialogRef: input.dialogRef });
        return withRevision(runtime, `process/workitems/${input.workItemId}.json`, { ok: true, workItem });
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  // ---------- sf_stage ----------
  tools.push({
    name: 'sf_stage',
    description: '阶段执行：start（收集输入+组装任务；缺口如实列明）、draft（草稿提交+后处理）、decide（人工节点决定，须对话确认引用）、exit（机器准出）、skip（跳过，关键节点禁止）、redo（重做，旧版保留）、human-mode（人工接管）。',
    parameters: schema({
      action: { type: 'string', enum: ['start', 'draft', 'decide', 'exit', 'skip', 'redo', 'human-mode'] },
      workItemId: { type: 'string' },
      stageId: { type: 'string', description: 'S01~S05' },
      draft: { type: 'object', description: 'draft：阶段草稿（结构见执行器）' },
      decision: { type: 'string', enum: ['confirm', 'reject', 'confirm-with-conditions'], description: 'decide' },
      decider: { type: 'string', description: 'decide：决定人（用户裁决须如实记录）' },
      node: { type: 'string', description: 'decide：人工节点 id（如 confirm-requirements）' },
      comment: { type: 'string' },
      conditions: { type: 'array', items: { type: 'string' } },
      buildVersion: { type: 'string', description: 'exit：证据绑定的构建版本' },
      reason: { type: 'string', description: 'skip/redo/human-mode：原因' },
      enabled: { type: 'boolean', description: 'human-mode：true=接管 false=交回' },
      dialogRef: { type: 'string', description: '对话确认引用（decide 必填——用户专属动作）' },
    }, ['action', 'workItemId', 'stageId']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as {
        action: string; workItemId: string; stageId: string; draft?: Record<string, JsonValue>;
        decision?: 'confirm' | 'reject' | 'confirm-with-conditions'; decider?: string; node?: string;
        comment?: string; conditions?: string[]; buildVersion?: string; reason?: string;
        enabled?: boolean; dialogRef?: string;
      };
      const wiPath = `process/workitems/${input.workItemId}.json`;
      if (input.action === 'start') {
        const result = await runtime.engine.startStage(input.workItemId, input.stageId, { dialogRef: input.dialogRef });
        return withRevision(runtime, wiPath, { ok: true, ...result });
      }
      if (input.action === 'draft') {
        if (!input.draft) return { ok: false, error: 'validation', message: 'draft 需要 draft 对象' };
        const result = await runtime.engine.submitDraft(input.workItemId, input.stageId, input.draft, { dialogRef: input.dialogRef });
        return withRevision(runtime, wiPath, { ok: true, postProcess: result });
      }
      if (input.action === 'decide') {
        // 用户专属动作：decider 与 dialogRef 必填（工具记录用户裁决，不代替用户决定）。
        if (!input.decision || !input.decider || !input.dialogRef) {
          return { ok: false, error: 'validation', message: 'decide 需要 decision/decider/dialogRef（用户裁决如实记录，§6.3）' };
        }
        const decisionId = `DE-${input.workItemId}-${input.stageId}-${Date.now().toString(36)}`;
        const workItem = await runtime.engine.recordHumanDecision(input.workItemId, input.stageId, {
          decision: input.decision,
          decisionId,
          node: input.node,
          decider: input.decider,
          comment: input.comment,
          conditions: input.conditions,
          dialogRef: input.dialogRef,
        });
        return withRevision(runtime, wiPath, { ok: true, decisionId, workItem });
      }
      if (input.action === 'exit') {
        const result = await runtime.engine.exitStage(input.workItemId, input.stageId, { dialogRef: input.dialogRef, buildVersion: input.buildVersion });
        return withRevision(runtime, wiPath, { ok: true, gate: result.gate, state: result.workItem.state });
      }
      if (input.action === 'skip') {
        if (!input.reason) return { ok: false, error: 'validation', message: 'skip 需要 reason（§4.4 记录跳过原因）' };
        const workItem = await runtime.engine.skipStage(input.workItemId, input.stageId, input.reason, { dialogRef: input.dialogRef });
        return withRevision(runtime, wiPath, { ok: true, workItem });
      }
      if (input.action === 'redo') {
        if (!input.reason) return { ok: false, error: 'validation', message: 'redo 需要 reason' };
        const workItem = await runtime.engine.redoStage(input.workItemId, input.stageId, input.reason, { dialogRef: input.dialogRef });
        return withRevision(runtime, wiPath, { ok: true, workItem });
      }
      if (input.action === 'human-mode') {
        const workItem = await runtime.engine.setHumanMode(input.workItemId, input.stageId, input.enabled ?? true, { dialogRef: input.dialogRef });
        return withRevision(runtime, wiPath, { ok: true, workItem });
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  // ---------- sf_artifact ----------
  tools.push({
    name: 'sf_artifact',
    description: '产物：版本登记（编号/版本规则 §8.3）、读取、JSON→MD 导出（REQ-019 按需选择，导出留审计）、可导出清单。',
    parameters: schema({
      action: { type: 'string', enum: ['version', 'read', 'export-markdown', 'list-exportables'] },
      artifactId: { type: 'string' },
      stageId: { type: 'string' },
      workItemId: { type: 'string' },
      content: { type: 'string' },
      kind: { type: 'string', enum: ['draft', 'confirm', 'minor', 'major'] },
      author: { type: 'string' },
      version: { type: 'string', description: 'read/export：版本（read 可用 latest）' },
      recordType: { type: 'string', enum: ['requirement', 'design', 'test-record', 'acceptance'], description: 'export-markdown' },
      id: { type: 'string', description: 'export-markdown：记录 id（产物 id 或工作项 id）' },
      outputPath: { type: 'string' },
      exporter: { type: 'string' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, string | undefined> & { action: string };
      if (input.action === 'version') {
        if (!input.artifactId || !input.stageId || !input.workItemId || !input.content || !input.kind) {
          return { ok: false, error: 'validation', message: 'version 需要 artifactId/stageId/workItemId/content/kind' };
        }
        const version = await runtime.artifacts.createVersion({
          artifactId: input.artifactId,
          stageId: input.stageId,
          workItemId: input.workItemId,
          content: input.content,
          kind: input.kind as 'draft' | 'confirm' | 'minor' | 'major',
          author: input.author ?? 'agent(dsh-adapter)',
          dialogRef: input.dialogRef,
        });
        return { ok: true, artifact: version };
      }
      if (input.action === 'read') {
        if (!input.artifactId) return { ok: false, error: 'validation', message: 'read 需要 artifactId' };
        const version = input.version ?? 'latest';
        const content = version === 'latest'
          ? await (async () => {
            const latest = await runtime.artifacts.latestVersion(input.artifactId as string);
            return latest === null ? null : runtime.artifacts.readVersion(input.artifactId as string, latest);
          })()
          : await runtime.artifacts.readVersion(input.artifactId, version);
        return content === null ? { ok: false, error: 'not-found', message: `${input.artifactId}@${version}` } : { ok: true, version: version === 'latest' ? await runtime.artifacts.latestVersion(input.artifactId) : version, content };
      }
      if (input.action === 'export-markdown') {
        // REQ-019：用户按需选择导出；工具调用须携带对话引用（用户发起的证据）。
        if (!input.recordType || !input.id || !input.version || !input.exporter || !input.dialogRef) {
          return { ok: false, error: 'validation', message: 'export-markdown 需要 recordType/id/version/exporter/dialogRef（用户按需选择，REQ-019）' };
        }
        const record = await runtime.artifacts.exportRecordMarkdown({
          recordType: input.recordType as 'requirement' | 'design' | 'test-record' | 'acceptance',
          id: input.id,
          version: input.version,
          exporter: input.exporter,
          outputPath: input.outputPath,
          dialogRef: input.dialogRef,
        });
        return { ok: true, export: record };
      }
      if (input.action === 'list-exportables') {
        return { ok: true, exportables: await runtime.artifacts.listExportables() };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  // ---------- sf_review / sf_change / sf_baseline / sf_release / sf_run / sf_preview ----------
  tools.push({
    name: 'sf_review',
    description: '评审：意见登记/处置、决定记录、修订记录（路径 B 自动重跑受影响测试 §6.2）、列表。',
    parameters: schema({
      action: { type: 'string', enum: ['opinion-add', 'opinion-resolve', 'decision', 'revision', 'list'] },
      workItemId: { type: 'string' },
      stageId: { type: 'string' },
      artifactId: { type: 'string' },
      baseVersion: { type: 'string' },
      author: { type: 'string' },
      role: { type: 'string' },
      type: { type: 'string', enum: ['suggestion', 'defect', 'question', 'preview-feedback'] },
      severity: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
      location: { type: 'string' },
      content: { type: 'string' },
      expected: { type: 'string' },
      opinionId: { type: 'string' },
      status: { type: 'string', enum: ['adopted', 'partially-adopted', 'rejected', 'resolved'] },
      resolution: { type: 'string' },
      resolvedBy: { type: 'string' },
      version: { type: 'string' },
      decision: { type: 'string', enum: ['confirm', 'reject', 'confirm-with-conditions'] },
      decider: { type: 'string' },
      comment: { type: 'string' },
      conditions: { type: 'array', items: { type: 'string' } },
      fromVersion: { type: 'string' },
      toVersion: { type: 'string' },
      path: { type: 'string', enum: ['A', 'B'] },
      opinionIds: { type: 'array', items: { type: 'string' } },
      diffSummary: { type: 'string' },
      testEvidenceIds: { type: 'array', items: { type: 'string' } },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as ReviewToolArgs;
      if (input.action === 'opinion-add') {
        if (!input.workItemId || !input.stageId || !input.artifactId || !input.content || !input.author) {
          return { ok: false, error: 'validation', message: 'opinion-add 需要 workItemId/stageId/artifactId/content/author' };
        }
        const opinion = await runtime.reviews.addOpinion({
          workItemId: input.workItemId,
          stageId: input.stageId,
          artifactId: input.artifactId,
          baseVersion: input.baseVersion ?? '',
          author: input.author,
          role: input.role ?? 'user(需求方)',
          type: (input.type as 'suggestion' | 'defect' | 'question' | 'preview-feedback') ?? 'suggestion',
          severity: (input.severity as 'L0' | 'L1' | 'L2' | 'L3' | 'L4') ?? 'L2',
          location: input.location,
          content: input.content,
          expected: input.expected,
          dialogRef: input.dialogRef,
        });
        return { ok: true, opinion };
      }
      if (input.action === 'opinion-resolve') {
        if (!input.opinionId || !input.status || !input.resolution || !input.resolvedBy) {
          return { ok: false, error: 'validation', message: 'opinion-resolve 需要 opinionId/status/resolution/resolvedBy' };
        }
        const opinion = await runtime.reviews.resolveOpinion(input.opinionId, {
          status: input.status as 'adopted' | 'partially-adopted' | 'rejected' | 'resolved',
          resolution: input.resolution,
          resolvedBy: input.resolvedBy,
          dialogRef: input.dialogRef,
        });
        return { ok: true, opinion };
      }
      if (input.action === 'decision') {
        if (!input.stageId || !input.artifactId || !input.version || !input.decision || !input.decider || !input.dialogRef) {
          return { ok: false, error: 'validation', message: 'decision 需要 stageId/artifactId/version/decision/decider/dialogRef' };
        }
        const decision = await runtime.reviews.recordDecision({
          stageId: input.stageId,
          artifactId: input.artifactId,
          version: input.version,
          decision: input.decision as 'confirm' | 'reject' | 'confirm-with-conditions',
          decider: input.decider,
          comment: input.comment,
          conditions: input.conditions as string[] | undefined,
          dialogRef: input.dialogRef,
        });
        return { ok: true, decision };
      }
      if (input.action === 'revision') {
        if (!input.artifactId || !input.fromVersion || !input.toVersion || !input.path || !input.author) {
          return { ok: false, error: 'validation', message: 'revision 需要 artifactId/fromVersion/toVersion/path/author' };
        }
        const revision = await runtime.reviews.recordRevision({
          artifactId: input.artifactId,
          fromVersion: input.fromVersion,
          toVersion: input.toVersion,
          path: input.path as 'A' | 'B',
          opinionIds: (input.opinionIds as string[] | undefined) ?? [],
          diffSummary: input.diffSummary ?? '',
          testEvidenceIds: (input.testEvidenceIds as string[] | undefined) ?? [],
          author: input.author,
        }, input.path === 'B' ? async () => [] : undefined);
        return { ok: true, revision };
      }
      if (input.action === 'list') {
        const opinions = await runtime.reviews.listOpinions(input.workItemId ? { workItemId: input.workItemId } : undefined);
        return { ok: true, opinions, closureIssues: await runtime.reviews.closureCheck() };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  tools.push({
    name: 'sf_change',
    description: '变更 CR：创建/状态推进/影响分析/审批（按风险分级 §7.5）/执行（下游标待复查 §7.6）/验证关闭/变更域设置（CR-004/REQ-035）。',
    parameters: schema({
      action: { type: 'string', enum: ['create', 'transition', 'analyze', 'approve', 'execute', 'verify', 'get', 'list', 'set-domains'] },
      crId: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      requester: { type: 'string' },
      targets: { type: 'array', items: { type: 'string' } },
      reason: { type: 'string' },
      riskLevel: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
      domains: { type: 'array', items: { type: 'string' }, description: 'create/set-domains：变更域（requirement/design/code/test/acceptance——REQ-035 排序依据）' },
      domainsNote: { type: 'string', description: 'create：变更域说明' },
      to: { type: 'string', description: 'transition：目标状态（§7.2）' },
      impact: { type: 'object', description: 'analyze：影响分析数据' },
      approver: { type: 'string' },
      conclusion: { type: 'string', enum: ['approved', 'rejected', 'escalated'] },
      conditions: { type: 'array', items: { type: 'string' } },
      basis: { type: 'string' },
      plan: { type: 'object', description: 'execute：执行计划（newVersions/downstreamStages/executedBy）' },
      verificationRef: { type: 'string' },
      verifier: { type: 'string' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, unknown> & { action: string; crId?: string };
      if (input.action === 'create') {
        if (!input.title || !input.requester || !input.reason || !input.riskLevel) {
          return { ok: false, error: 'validation', message: 'create 需要 title/requester/reason/riskLevel' };
        }
        const cr = await runtime.changes.create({
          title: input.title as string,
          description: (input.description as string) ?? '',
          requester: input.requester as string,
          targets: (input.targets as string[] | undefined) ?? [],
          reason: input.reason as string,
          riskLevel: input.riskLevel as 'L0' | 'L1' | 'L2' | 'L3' | 'L4',
          dialogRef: input.dialogRef as string | undefined,
          ...(Array.isArray(input.domains) ? { domains: (input.domains as unknown[]).map(String) } : {}),
          ...(typeof input.domainsNote === 'string' ? { domainsNote: input.domainsNote } : {}),
        });
        return { ok: true, cr };
      }
      if (input.action === 'set-domains') {
        if (!input.crId || !Array.isArray(input.domains)) {
          return { ok: false, error: 'validation', message: 'set-domains 需要 crId/domains' };
        }
        try {
          const cr = await runtime.changes.setDomains(input.crId, (input.domains as unknown[]).map(String), input.dialogRef as string | undefined);
          return { ok: true, cr };
        } catch (err) {
          return { ok: false, error: 'validation', message: String(err instanceof Error ? err.message : err) };
        }
      }
      if (input.action === 'transition') {
        if (!input.crId || !input.to) return { ok: false, error: 'validation', message: 'transition 需要 crId/to' };
        const cr = await runtime.changes.transition(input.crId, input.to as never, input.reason as string | undefined, input.dialogRef as string | undefined);
        return { ok: true, cr };
      }
      if (input.action === 'analyze') {
        if (!input.crId || !input.impact) return { ok: false, error: 'validation', message: 'analyze 需要 crId/impact' };
        const impact = input.impact as Record<string, never>;
        const record = await runtime.changes.analyze(input.crId, {
          artifactImpacts: impact.artifactImpacts ?? [],
          stageImpacts: impact.stageImpacts ?? [],
          requirementImpacts: impact.requirementImpacts ?? [],
          testImpacts: impact.testImpacts ?? [],
          conflicts: impact.conflicts ?? [],
          rollbackStrategy: impact.rollbackStrategy,
          driftAlerts: impact.driftAlerts ?? [],
        }, input.dialogRef as string | undefined);
        return { ok: true, impact: record };
      }
      if (input.action === 'approve') {
        if (!input.crId || !input.approver || !input.conclusion || !input.basis) {
          return { ok: false, error: 'validation', message: 'approve 需要 crId/approver/conclusion/basis' };
        }
        const result = await runtime.changes.approve(input.crId, {
          approver: input.approver as string,
          conclusion: input.conclusion as 'approved' | 'rejected' | 'escalated',
          conditions: input.conditions as string[] | undefined,
          basis: input.basis as string,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, ...result };
      }
      if (input.action === 'execute') {
        if (!input.crId || !input.plan) return { ok: false, error: 'validation', message: 'execute 需要 crId/plan' };
        const plan = input.plan as { newVersions?: string[]; downstreamStages?: Array<{ workItemId: string; stageId: string }>; executedBy?: string };
        const execution = await runtime.changes.execute(input.crId, {
          newVersions: plan.newVersions ?? [],
          downstreamStages: plan.downstreamStages ?? [],
          executedBy: plan.executedBy ?? 'agent(dsh-adapter)',
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, execution };
      }
      if (input.action === 'verify') {
        if (!input.crId || !input.verificationRef || !input.verifier) {
          return { ok: false, error: 'validation', message: 'verify 需要 crId/verificationRef/verifier' };
        }
        const cr = await runtime.changes.verify(input.crId, {
          verificationRef: input.verificationRef as string,
          verifier: input.verifier as string,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, cr };
      }
      if (input.action === 'get') {
        if (!input.crId) return { ok: false, error: 'validation', message: 'get 需要 crId' };
        const cr = await runtime.changes.get(input.crId);
        return cr ? { ok: true, cr } : { ok: false, error: 'not-found', message: input.crId };
      }
      if (input.action === 'list') {
        return { ok: true, changes: await runtime.changes.list() };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  tools.push({
    name: 'sf_baseline',
    description: '基线：创建（关联产物全部已确认且无未决致命意见，§8.4；不可原地修改）、列表、两基线差异。',
    parameters: schema({
      action: { type: 'string', enum: ['create', 'list', 'compare'] },
      baselineId: { type: 'string' },
      basis: { type: 'string', description: 'create：确认记录引用' },
      artifactVersions: { type: 'array', items: { type: 'string' }, description: 'create：纳入清单（artifactId@version）' },
      createdBy: { type: 'string' },
      note: { type: 'string' },
      a: { type: 'string', description: 'compare：基线 id' },
      b: { type: 'string' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as BaselineToolArgs;
      if (input.action === 'create') {
        if (!input.basis || !input.artifactVersions || !input.createdBy) {
          return { ok: false, error: 'validation', message: 'create 需要 basis/artifactVersions/createdBy' };
        }
        const baseline = await runtime.cm.createBaseline({
          baselineId: input.baselineId,
          basis: input.basis,
          artifactVersions: input.artifactVersions as string[],
          createdBy: input.createdBy,
          note: input.note,
          dialogRef: input.dialogRef,
        });
        return { ok: true, baseline };
      }
      if (input.action === 'list') {
        return { ok: true, baselines: await runtime.cm.listBaselines() };
      }
      if (input.action === 'compare') {
        if (!input.a || !input.b) return { ok: false, error: 'validation', message: 'compare 需要 a/b' };
        return { ok: true, diff: await runtime.cm.compare(input.a, input.b) };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  tools.push({
    name: 'sf_release',
    description: '发布（发布库 §8.2）：手动发布（RL-<NNN> 不可变快照；须单独授权记录 REQ-014——合并不自动触发发布）、列表。',
    parameters: schema({
      action: { type: 'string', enum: ['publish', 'list'] },
      tag: { type: 'string', description: 'publish：可选语义标签 v<major>.<minor>.<patch>' },
      notes: { type: 'string' },
      includedVersions: { type: 'array', items: { type: 'string' } },
      releasedBy: { type: 'string' },
      authorizationRef: { type: 'string', description: 'publish：单独授权记录引用（必填，REQ-014）' },
      baselineId: { type: 'string' },
      snapshotFiles: { type: 'array', items: { type: 'object' }, description: 'publish：快照源文件（source/name）' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, unknown> & { action: string };
      if (input.action === 'publish') {
        if (!input.notes || !input.includedVersions || !input.releasedBy || !input.authorizationRef || !input.snapshotFiles) {
          return { ok: false, error: 'validation', message: 'publish 需要 notes/includedVersions/releasedBy/authorizationRef/snapshotFiles（REQ-014 单独授权）' };
        }
        const release = await runtime.cm.publishRelease({
          tag: input.tag as string | undefined,
          notes: input.notes as string,
          includedVersions: input.includedVersions as string[],
          releasedBy: input.releasedBy as string,
          authorizationRef: input.authorizationRef as string,
          baselineId: input.baselineId as string | undefined,
          snapshotFiles: input.snapshotFiles as Array<{ source: string; name?: string }>,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, release };
      }
      if (input.action === 'list') {
        return { ok: true, releases: await runtime.cm.listReleases() };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  tools.push({
    name: 'sf_run',
    description: '执行与证据（§9.1/§9.3）：Run 记录、Evidence 记录（绑定场景/构建版本/环境）、列表、旧证据标待复查（REQ-013）。',
    parameters: schema({
      action: { type: 'string', enum: ['record-run', 'record-evidence', 'list', 'mark-stale'] },
      workItemId: { type: 'string' },
      stageId: { type: 'string' },
      run: { type: 'object', description: 'record-run：Run 对象（runId/kind/executor/inputVersion/environment/result/reportRef）' },
      evidence: { type: 'object', description: 'record-evidence：Evidence 对象' },
      reason: { type: 'string', description: 'mark-stale：原因（代码或环境变化）' },
      dialogRef: { type: 'string' },
    }, ['action', 'workItemId', 'stageId']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, Record<string, unknown> & string> & {
        action: string; workItemId: string; stageId: string; reason?: string;
      };
      if (input.action === 'record-run') {
        if (!input.run?.runId || !input.run?.kind || !input.run?.result) {
          return { ok: false, error: 'validation', message: 'record-run 需要 run.runId/kind/result' };
        }
        await runtime.engine.recordRun(input.workItemId, input.stageId, input.run as never);
        return { ok: true, runId: input.run.runId };
      }
      if (input.action === 'record-evidence') {
        if (!input.evidence?.evidenceId || !input.evidence?.runId) {
          return { ok: false, error: 'validation', message: 'record-evidence 需要 evidence.evidenceId/runId' };
        }
        await runtime.engine.recordEvidence(input.workItemId, input.stageId, input.evidence as never);
        return { ok: true, evidenceId: input.evidence.evidenceId };
      }
      if (input.action === 'list') {
        const { runs, evidence } = await runtime.engine.stageRunsAndEvidence(input.workItemId, input.stageId);
        return { ok: true, runs, evidence };
      }
      if (input.action === 'mark-stale') {
        if (!input.reason) return { ok: false, error: 'validation', message: 'mark-stale 需要 reason' };
        const marked = await runtime.engine.markEvidenceStale(input.workItemId, input.stageId, input.reason);
        return { ok: true, marked };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  tools.push({
    name: 'sf_preview',
    description: '体验版（PreviewRuntime）：创建（入口/有效期/已知限制/新旧对比）、变更（PreviewChange REQ-020；触及场景/边界升级 CR）、知悉、反馈回流、接受/继续修改/放弃（四动作独立 REQ-014）。',
    parameters: schema({
      action: { type: 'string', enum: ['create', 'change', 'ack', 'feedback', 'accept', 'continue', 'abandon', 'get', 'list'] },
      previewId: { type: 'string' },
      workItemId: { type: 'string' },
      buildId: { type: 'string' },
      entry: { type: 'string' },
      validUntil: { type: 'string' },
      knownLimits: { type: 'array', items: { type: 'string' } },
      compareWith: { type: 'string' },
      toBuild: { type: 'string', description: 'change：新构建标识' },
      trigger: { type: 'string', enum: ['feedback', 'cr', 'dev-fix', 'manual'], description: 'change：触发源' },
      diffSummary: { type: 'string' },
      operator: { type: 'string' },
      touchesScenarioOrBoundary: { type: 'boolean', description: 'change：是否触及验收场景/目标边界（REQ-020 升级规则）' },
      affectsScenarioIds: { type: 'array', items: { type: 'string' } },
      text: { type: 'string', description: 'feedback：反馈内容' },
      scenarioId: { type: 'string' },
      escalateToCr: { type: 'boolean' },
      integrationRegressionRunId: { type: 'string', description: 'accept：集成回归 Run（REQ-016）' },
      reason: { type: 'string' },
      user: { type: 'string', description: 'ack：知悉人' },
      dialogRef: { type: 'string' },
    }, ['action']),
    output: { schema: OBJECT_SCHEMA, render: (_args, value) => text(value) },
    execute: (args, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const input = args as Record<string, unknown> & { action: string };
      if (input.action === 'create') {
        if (!input.workItemId || !input.buildId || !input.entry || !input.validUntil) {
          return { ok: false, error: 'validation', message: 'create 需要 workItemId/buildId/entry/validUntil' };
        }
        const preview = await runtime.previews.createPreview({
          workItemId: input.workItemId as string,
          buildId: input.buildId as string,
          entry: input.entry as string,
          validUntil: input.validUntil as string,
          knownLimits: (input.knownLimits as string[] | undefined) ?? [],
          compareWith: input.compareWith as string | undefined,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, preview };
      }
      if (input.action === 'change') {
        if (!input.previewId || !input.toBuild || !input.trigger || !input.diffSummary || !input.operator) {
          return { ok: false, error: 'validation', message: 'change 需要 previewId/toBuild/trigger/diffSummary/operator' };
        }
        const result = await runtime.previews.changePreview({
          previewId: input.previewId as string,
          toBuild: input.toBuild as string,
          trigger: input.trigger as 'feedback' | 'cr' | 'dev-fix' | 'manual',
          diffSummary: input.diffSummary as string,
          operator: input.operator as string,
          touchesScenarioOrBoundary: Boolean(input.touchesScenarioOrBoundary),
          affectsScenarioIds: input.affectsScenarioIds as string[] | undefined,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, ...(result as object) };
      }
      if (input.action === 'ack') {
        if (!input.previewId || !input.user) return { ok: false, error: 'validation', message: 'ack 需要 previewId/user' };
        const preview = await runtime.previews.ackPreview(input.previewId as string, input.user as string, input.dialogRef as string | undefined);
        return { ok: true, preview };
      }
      if (input.action === 'feedback') {
        if (!input.previewId || !input.workItemId || !input.text || !input.author) {
          return { ok: false, error: 'validation', message: 'feedback 需要 previewId/workItemId/text/author' };
        }
        const result = await runtime.previews.addFeedback({
          previewId: input.previewId as string,
          workItemId: input.workItemId as string,
          text: input.text as string,
          scenarioId: input.scenarioId as string | undefined,
          author: input.author as string,
          dialogRef: input.dialogRef as string | undefined,
          escalateToCr: Boolean(input.escalateToCr),
        });
        return { ok: true, ...result };
      }
      if (input.action === 'accept') {
        if (!input.workItemId || !input.previewId || !input.operator || !input.integrationRegressionRunId) {
          return { ok: false, error: 'validation', message: 'accept 需要 workItemId/previewId/operator/integrationRegressionRunId（REQ-016）' };
        }
        const result = await runtime.previews.accept({
          workItemId: input.workItemId as string,
          previewId: input.previewId as string,
          operator: input.operator as string,
          integrationRegressionRunId: input.integrationRegressionRunId as string,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, merged: result };
      }
      if (input.action === 'continue') {
        if (!input.workItemId || !input.reason || !input.operator) {
          return { ok: false, error: 'validation', message: 'continue 需要 workItemId/reason/operator' };
        }
        const result = await runtime.previews.continueModify({
          workItemId: input.workItemId as string,
          previewId: (input.previewId as string) ?? '',
          reason: input.reason as string,
          operator: input.operator as string,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, continued: result };
      }
      if (input.action === 'abandon') {
        if (!input.previewId || !input.operator || !input.reason) {
          return { ok: false, error: 'validation', message: 'abandon 需要 previewId/operator/reason' };
        }
        const preview = await runtime.previews.abandon({
          previewId: input.previewId as string,
          operator: input.operator as string,
          reason: input.reason as string,
          dialogRef: input.dialogRef as string | undefined,
        });
        return { ok: true, preview };
      }
      if (input.action === 'get') {
        if (!input.previewId) return { ok: false, error: 'validation', message: 'get 需要 previewId' };
        const preview = await runtime.previews.getPreview(input.previewId as string);
        return preview ? { ok: true, preview } : { ok: false, error: 'not-found', message: input.previewId };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${input.action}` };
    }),
  });

  // ---------- sf_dialogue（对话工程 · DialogueKit 工具侧暴露，大纲 §5.3） ----------
  // 补齐要素抽取（DialogueKit.addElements）此前仅测试调用、生产无工具暴露的缺口：
  // 需求/设计对话中 Agent 把对话要素抽取进要素池、维护澄清清单并落盘（dialogue/），
  // 是 S01/S02 生成的前置依赖（S01 collectInputs 读要素池，空池报缺口阻断准出）。
  tools.push({
    name: 'sf_dialogue',
    description: 'SF 对话工程（DialogueKit，大纲 §5.3）：把对话要素抽取进要素池、维护澄清清单、读取要素池/澄清清单。需求/设计对话中 Agent 用它把对话要素与澄清落盘（S01/S02 生成的前置）；数据落盘 dialogue/element-pool-<workItemId>.json 与 dialogue/clarification-<workItemId>.json。要素 kind ∈ goal/constraint/invariant/decision/default/scenario/env/other；每条要素应带对话来源引用（dialogRef）以追溯最上游。',
    parameters: schema({
      action: { type: 'string', enum: ['extract-elements', 'add-clarifications', 'answer-clarification', 'list'], description: 'extract-elements=抽取要素入池；add-clarifications=添加澄清问题；answer-clarification=记录用户对澄清的回答；list=读取要素池+澄清清单' },
      workItemId: { type: 'string', description: '工作项 ID（所有动作必填）' },
      elements: { type: 'array', description: 'extract-elements：要素数组 [{kind, text, dialogRef?, excerpt?}]', items: OBJECT_SCHEMA },
      clarifications: { type: 'array', description: 'add-clarifications：澄清数组 [{question, elementId?, options?, recommendation?}]', items: OBJECT_SCHEMA },
      questionId: { type: 'string', description: 'answer-clarification：澄清问题 ID（Q-...）' },
      answer: { type: 'string', description: 'answer-clarification：用户回答内容' },
      decidedBy: { type: 'string', description: 'answer-clarification：决定人（用户本人，不得代决）' },
      dialogRef: { type: 'string', description: '对话来源引用（追溯最上游）' },
    }, ['action'], 'sf_dialogue 参数'),
    output: { schema: OBJECT_SCHEMA, render: (_args: unknown, value: unknown) => text(value) },
    execute: (input: unknown, exec) => guard(resolveRuntime(exec), async (runtime) => {
      const kit = new DialogueKit(runtime.storage);
      const args = (input ?? {}) as Record<string, unknown>;
      const workItemId = args.workItemId as string | undefined;
      const action = String(args.action ?? '');
      if (!workItemId) return { ok: false, error: 'validation', message: 'workItemId 必填' };
      if (action === 'list') {
        const elements = await kit.listElements(workItemId);
        const clarifications = await kit.listClarifications(workItemId);
        return { ok: true, workItemId, elements, clarifications };
      }
      if (action === 'extract-elements') {
        const items = (args.elements as Array<Record<string, unknown>> | undefined) ?? [];
        if (items.length === 0) return { ok: false, error: 'validation', message: 'extract-elements 需要非空 elements 数组' };
        const added = await kit.addElements(workItemId, items.map((item) => ({
          elementId: (item.elementId as string | undefined) ?? '',
          kind: (item.kind as ElementPoolItem['kind'] | undefined) ?? 'other',
          text: String(item.text ?? ''),
          source: { dialogRef: String(item.dialogRef ?? args.dialogRef ?? ''), excerpt: item.excerpt as string | undefined },
          status: 'extracted' as const,
        })));
        return { ok: true, workItemId, added: added.length, elements: added };
      }
      if (action === 'add-clarifications') {
        const items = (args.clarifications as Array<Record<string, unknown>> | undefined) ?? [];
        if (items.length === 0) return { ok: false, error: 'validation', message: 'add-clarifications 需要非空 clarifications 数组' };
        const added = await kit.addClarifications(workItemId, items.map((item) => ({
          question: String(item.question ?? ''),
          elementId: item.elementId as string | undefined,
          options: item.options as string[] | undefined,
          recommendation: item.recommendation as string | undefined,
        })));
        return { ok: true, workItemId, added: added.length, clarifications: added };
      }
      if (action === 'answer-clarification') {
        const questionId = args.questionId as string | undefined;
        const answer = args.answer as string | undefined;
        if (!questionId || !answer) return { ok: false, error: 'validation', message: 'answer-clarification 需要 questionId 与 answer' };
        const updated = await kit.answerClarification(workItemId, questionId, {
          answer,
          decidedBy: String(args.decidedBy ?? 'user（需求方）'),
          dialogRef: args.dialogRef as string | undefined,
        });
        return { ok: true, workItemId, clarification: updated };
      }
      return { ok: false, error: 'validation', message: `unknown action: ${action}` };
    }),
  });

  return tools;
}
