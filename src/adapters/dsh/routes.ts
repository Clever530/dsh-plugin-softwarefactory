/**
 * sf-adapters-dsh · Host 路由（/sf 前缀，auth required——melete 已验证的本地 bundle 模式）：
 * GET /sf/state：会话投影（纯 JSON + stateVersion，供 Client 面板只读）；
 * GET /sf/overview：过程总览只读聚合（CR-003/REQ-021~025；设计 v1.1 §3.5 宿主只读路由——进程文件读取，写路径不变）；
 * POST /sf/action：用户动作（与 Agent 工具族共享同一领域服务——一操作两调用方，逻辑只实现一次）。
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { DshWebRequest, DshWebResponse, SfSessionAccess } from './context.js';
import type { SfRuntime } from '../../runtime.js';
import type { ProjectRecord } from '../../domain/project-registry.js';
import { projectSlug, SKELETON_DIRS } from '../../domain/project-registry.js';
import { scanOrphanArtifacts } from '../../domain/orphan-artifacts.js';
import { selectCurrentWorkItem } from '../../core/current-workitem.js';
import { buildOverview } from './overview.js';
import { buildWorkspaceData, deriveDomainsFromTargets, type WorkspaceChangeInfo } from './workspace.js';
import { handleDispatchStage } from './dispatch.js';
import { isArtifactDocument, renderDocumentMarkdown } from '../../domain/artifact-document.js';
import { AUDIT_ACTIONS } from '../../core/storage-interface.js';

let stateVersion = 0;

/** 事件驱动 stateVersion 递增（字段/语义变化 bump，practices §Performance）。 */
export function bumpStateVersion(runtime: SfRuntime): () => void {
  return runtime.eventBus.subscribe('*', () => {
    stateVersion += 1;
  });
}

export function currentStateVersion(): number {
  return stateVersion;
}

function json(res: DshWebResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

/** 系统文件管理器打开目录（Windows explorer / macOS open / Linux xdg-open；即发即弃不等待——explorer 成功亦返回非零）。 */
function openInFileManager(target: string): void {
  const platform = process.platform;
  const command = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(command, [target], { detached: true, stdio: 'ignore' });
    child.unref();
  } catch { /* 打开失败不阻断响应（审计已记；客户端提示代码目录路径） */ }
}

/** CR 状态容错读取：引擎写入 status；人工富记录可能以 state 记录状态（CR-005 在案，2026-12-26）。 */
function crStatusOf(cr: unknown): string {
  const record = (cr ?? {}) as Record<string, unknown>;
  if (typeof record.status === 'string' && record.status) return record.status;
  if (typeof record.state === 'string' && record.state) return record.state;
  return 'unknown';
}

/**
 * CR-007/REQ-039「其他建议」跳转预制提示词模板（设计 §3.9）：卡片上下文（工作项/阶段/节点/描述）
 * +「其他建议」框架文本——引导用户在对话中陈述建议；跳转后建议经澄清/决定流程（sf_dialogue）记录，
 * 不静默写入产物；是否采纳由用户本人裁决（人工节点决定人=用户本人，§2.4）。
 */
export function buildSuggestionPrompt(input: { workItemId?: string; stageId: string; node: string; description: string }): string {
  const wi = input.workItemId ? `工作项 ${input.workItemId} · ` : '';
  return [
    `【SF 待决策卡·其他建议】${wi}阶段 ${input.stageId} · 节点 ${input.node}`,
    `卡片描述：${input.description}`,
    '——',
    `您对该待决策项（阶段 ${input.stageId}、节点 ${input.node}）有其他建议。请在对话中陈述您的建议（可包含：替代方案/约束补充/风险提醒/验收条件调整）。`,
    '收到后 Agent 将经澄清清单（sf_dialogue）与决定流程记录，不会静默写入产物；是否采纳由您本人裁决（人工节点决定人=用户本人，§2.4）。',
  ].join('\n');
}

async function readBody(req: DshWebRequest, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as unknown as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
}

/** 未认证/非 owner peer 拒绝（melete requestRejection 模式）。 */
export function requestRejection(peer?: { principal?: { kind?: string } }): number {
  if (!peer) return 403;
  return peer.principal?.kind === 'owner' ? 0 : 403;
}

/** 待用户决定的人工节点聚合（state 投影与 overview 待办模块共用；onlyWorkItemId 限单工作项——多工作项工程下
 * 需求提出者视图的动作绑定当前工作项，全量聚合会重复展示同一组节点且确认动作错绑）。 */
async function collectPendingHumanNodes(runtime: SfRuntime, onlyWorkItemId?: string): Promise<Array<{ stageId: string; node: string; description: string; kind: 'confirm' }>> {
  const pendingHumanNodes: Array<{ stageId: string; node: string; description: string; kind: 'confirm' }> = [];
  for (const workItem of runtime.engine.listWorkItems()) {
    if (onlyWorkItemId && workItem.workItemId !== onlyWorkItemId) continue;
    for (const stage of runtime.model.stages) {
      // 防御：人工过程记录的工作项文件可能缺 stageStates/stageRefs（dogfooding 实测缺陷）；缺失按未确认处理，不抛错。
      const state = workItem.stageStates?.[stage.stageId];
      if (state === 'confirmed' || state === 'baselined' || state === 'merged') continue;
      for (const node of stage.humanNodes) {
        if (node.modes && !node.modes.includes('standard')) continue;
        const decisions = (workItem.stageRefs?.[stage.stageId]?.decisions as Array<Record<string, unknown>> | undefined) ?? [];
        const satisfied = decisions.some(decision => decision.decision === 'confirm' || decision.decision === 'confirm-with-conditions');
        if (!satisfied) {
          pendingHumanNodes.push({ stageId: stage.stageId, node: node.node, description: node.description, kind: 'confirm' });
        }
      }
    }
  }
  return pendingHumanNodes;
}

export async function handleStateRoute(runtime: SfRuntime, res: DshWebResponse): Promise<void> {
  const meta = await runtime.storage.readJson<Record<string, unknown>>('sf.json');
  const workItems = runtime.engine.listWorkItems();
  // 2026-12-29 用户报告：多工作项工程下面板「等我决定」重复展示同一组节点——限定到当前工作项；
  // 当前选择（用户指令 2026-12-29）：声明清单优先/非 abandoned 最新 updatedAt——目录序不再决定当前。
  const currentWorkItem = selectCurrentWorkItem(
    workItems,
    Array.isArray(meta?.data?.workItems) ? (meta.data.workItems as string[]) : undefined,
  );
  const pendingHumanNodes = await collectPendingHumanNodes(runtime, currentWorkItem?.workItemId);
  const gates: Array<{ stageId: string; passed: boolean; items: Array<{ id: string; status: string }> }> = [];
  const runs: Array<Record<string, unknown>> = [];
  for (const workItem of workItems) {
    for (const stage of runtime.model.stages) {
      const state = workItem.stageStates?.[stage.stageId];
      if (state === 'confirmed' || state === 'baselined' || state === 'merged') continue;
      const { runs: stageRuns } = await runtime.engine.stageRunsAndEvidence(workItem.workItemId, stage.stageId);
      for (const run of stageRuns) {
        runs.push({
          runId: run.runId, kind: run.kind, result: run.result,
          startedAt: run.startedAt, stageId: stage.stageId, workItemId: workItem.workItemId,
        });
      }
      const gateFiles = (await runtime.storage.listDir(`process/stages/${workItem.workItemId}-${stage.stageId}`))
        .filter(name => name.startsWith('gate-')).sort();
      const latestGate = gateFiles[gateFiles.length - 1];
      if (latestGate) {
        const loaded = await runtime.storage.readJson<{ gate?: { passed: boolean; items: Array<{ id: string; status: string }> } }>(`process/stages/${workItem.workItemId}-${stage.stageId}/${latestGate}`);
        if (loaded?.data.gate) {
          gates.push({ stageId: stage.stageId, passed: loaded.data.gate.passed, items: loaded.data.gate.items });
        }
      }
    }
  }
  const opinions = await runtime.reviews.listOpinions();
  const changes = await runtime.changes.list();
  const baselines = await runtime.cm.listBaselines();
  const releases = await runtime.cm.listReleases();
  const exportables = await runtime.artifacts.listExportables();
  const previewNames = await runtime.storage.listDir('process/previews');
  const previews: Array<Record<string, unknown>> = [];
  for (const name of previewNames) {
    if (!name.endsWith('.json')) continue;
    const loaded = await runtime.storage.readJson<Record<string, unknown>>(`process/previews/${name}`);
    if (loaded) previews.push(loaded.data);
  }
  const probe = await runtime.prober.probe().catch(() => null);
  json(res, 200, {
    stateVersion,
    initialized: meta !== null,
    project: meta?.data ?? null,
    workItems: workItems.map(workItem => ({
      workItemId: workItem.workItemId,
      title: workItem.title,
      state: workItem.state,
      currentStage: workItem.stageRefs.__current as string | undefined,
      stageStates: workItem.stageStates,
      riskLevel: workItem.riskLevel,
      budgetUsed: workItem.budgetUsed,
    })),
    pendingHumanNodes,
    gates,
    runs: runs.slice(-20),
    reviews: opinions.filter(opinion => opinion.status === 'open').map(opinion => ({
      opinionId: opinion.opinionId, stageId: opinion.stageId, artifactId: opinion.artifactId,
      severity: opinion.severity, status: opinion.status, title: opinion.content.slice(0, 60),
    })),
    changes: changes.map(cr => ({ crId: cr.crId, title: cr.title, riskLevel: cr.riskLevel, status: crStatusOf(cr) })),
    baselines: baselines.map(baseline => ({ baselineId: baseline.baselineId, createdAt: baseline.createdAt })),
    releases: releases.map(release => ({ releaseId: release.releaseId, tag: release.tag, notes: release.notes, releasedAt: release.releasedAt })),
    previews,
    exportables,
    gaps: probe?.gaps ?? ['环境探测未执行（state 路由不强制探测；见 sf_project status）'],
  });
}

/**
 * GET /sf/overview：过程总览只读聚合（CR-003 五模块数据路径，设计 v1.1 §3.5）。
 * 只读：进程文件读取 + TraceService 既有查询；无写副作用（REQ-016 写路径不变）。
 */
export async function handleOverviewRoute(runtime: SfRuntime, res: DshWebResponse): Promise<void> {
  try {
    const workItems = runtime.engine.listWorkItems();
    // 2026-12-30 用户报告（工程视图待办重复）：overview 待办模块与 state 投影共用人工节点聚合——
    // 同样限定当前工作项（全量聚合会按未确认工作项重复展示同一组节点；同 state 路由 2026-12-29 修复注释）。
    const meta = await runtime.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);
    const currentWorkItem = selectCurrentWorkItem(
      workItems,
      Array.isArray(meta?.data?.workItems) ? (meta.data.workItems as string[]) : undefined,
    );
    const pendingHumanNodes = await collectPendingHumanNodes(runtime, currentWorkItem?.workItemId);
    const traceLinks = await runtime.traces.query().catch(() => []);
    const opinions = await runtime.reviews.listOpinions().catch(() => []);
    const overview = await buildOverview({
      storage: runtime.storage,
      workItems,
      model: runtime.model,
      pendingHumanNodes: pendingHumanNodes.map(node => ({ stageId: node.stageId, node: node.node, description: node.description })),
      traceLinks,
      openOpinions: opinions
        .filter(opinion => opinion.status === 'open')
        .map(opinion => ({
          opinionId: opinion.opinionId, stageId: opinion.stageId, artifactId: opinion.artifactId,
          severity: opinion.severity, title: opinion.content.slice(0, 60),
        })),
      stateVersion,
    });
    json(res, 200, overview);
  } catch (err) {
    json(res, 500, { ok: false, error: 'internal', message: String(err) });
  }
}

/**
 * GET /sf/workspace：需求提出者工作区只读聚合（CR-004/REQ-026~036，设计 §3.7；预览 v0.2）。
 * 项目列表 + 六模块生命周期 + 显示顺序 + 资料权限矩阵 + 变更域。只读（REQ-016 写路径不变）。
 * 项目列表=注册表联合视图（当前根+直接父根注册表，近者优先去重；缺陷①修复 conv:2026-12-27T12:35，扫描限一层），跨工作区一致：
 * 子项目工作区亦可见祖先登记项目（修复「进去之后无法看到项目」）；无项目时为空列表。
 * @param runtime - 当前激活项目运行时（?project= 解析；模块/变更数据源）。
 * @param primary - 主工程运行时（登记表来源；缺省回退 runtime）。
 */
export async function handleWorkspaceRoute(runtime: SfRuntime, res: DshWebResponse, primary?: SfRuntime): Promise<void> {
  try {
    const workItems = runtime.engine.listWorkItems();
    const registryProjects = await (primary ?? runtime).projects.listUnion();
    const projects: ProjectRecord[] = [...registryProjects];
    // 变更域：显式设置优先；未设置时自动识别（deriveDomainsFromTargets——用户指令 2026-12-26：
    // 读取变更单自动识别变更域排序，无需人工勾选）。
    const changes: WorkspaceChangeInfo[] = (await runtime.changes.list()).map(cr => {
      const domains = cr.domains ?? deriveDomainsFromTargets(cr.targets);
      return {
        crId: cr.crId, title: cr.title, status: crStatusOf(cr), riskLevel: cr.riskLevel,
        ...(domains.length > 0 ? { domains } : {}),
      };
    });
    const data = await buildWorkspaceData({
      storage: runtime.storage, workItems, projects, changes, stateVersion,
    });
    json(res, 200, data);
  } catch (err) {
    json(res, 500, { ok: false, error: 'internal', message: String(err) });
  }
}

/** 文件名版本号提取（需求卡-WI-001-v1.5.json → v1.5）。 */
function versionFromFileName(name: string): string {
  const match = /-v(\d+\.\d+)/.exec(name);
  return match ? `v${match[1]}` : '';
}

/**
 * GET /sf/artifact?stage=S01|...|S05：查看视图内容源（CR-004/REQ-029/030「可全部缩放」）。
 * 返回该阶段全部产物文件（JSON 真源→MD 渲染；未迁移工程 MD 兜底——CR-005 读层同模式）。只读。
 */
export async function handleArtifactRoute(runtime: SfRuntime, url: URL, res: DshWebResponse): Promise<void> {
  try {
    const stage = url.searchParams.get('stage') ?? '';
    if (!/^S0[1-5]$/.test(stage)) {
      json(res, 400, { ok: false, error: 'validation', message: 'stage 须为 S01~S05' });
      return;
    }
    const names = (await runtime.storage.listDir(`artifacts/${stage}`).catch(() => [] as string[]))
      .filter(name => name.endsWith('.json') || name.endsWith('.md'))
      .sort();
    const files: Array<{ name: string; version: string; markdown: string }> = [];
    for (const name of names) {
      const rel = `artifacts/${stage}/${name}`;
      let markdown = '';
      if (name.endsWith('.json')) {
        const loaded = await runtime.storage.readJson<unknown>(rel).catch(() => null);
        markdown = loaded && isArtifactDocument(loaded.data)
          ? renderDocumentMarkdown(loaded.data as never)
          : JSON.stringify(loaded?.data ?? loaded ?? {}, null, 2);
      } else {
        markdown = (await runtime.storage.readText(rel).catch(() => null)) ?? '';
      }
      files.push({ name, version: versionFromFileName(name), markdown });
    }
    json(res, 200, { ok: true, stage, files });
  } catch (err) {
    json(res, 500, { ok: false, error: 'internal', message: String(err) });
  }
}

/** POST /sf/action 依赖注入面（host.ts 闭包接线；缺省动作不消费）。 */
export interface ActionRouteDeps {
  /** 会话读取（dispatch-stage 对话打包；缺失则降级——要素池+澄清+产物）。 */
  sessionAccess?: SfSessionAccess;
  /** 项目感知运行时解析（dispatch-stage projectId；与 GET ?project= 同语义）。 */
  resolveProjectRuntime?: (projectId: string) => Promise<SfRuntime | null>;
  /** 工作区感知运行时解析（POST body.ws；与 GET ?ws= 同语义）。 */
  resolveWorkspaceRuntime?: (ws: string) => Promise<SfRuntime>;
}

export async function handleActionRoute(
  runtime: SfRuntime,
  body: Record<string, unknown>,
  res: DshWebResponse,
  deps?: ActionRouteDeps,
): Promise<void> {
  const action = typeof body.action === 'string' ? body.action : '';
  try {
    // 项目感知（2026-12-29 用户 bug 报告：查看弹窗导出 MD 报 internal）：数据类动作按 ws/projectId 解析目标运行时，
    // 避免激活项目与主根不一致时错绑主工程根（export-markdown 在 132 根找不到 WI-001 产物抛 NotFound→500 internal）。
    // 登记类动作（create/select/delete-project）仍固定主运行时（登记表始终在主工程根）。
    const wsParam = typeof body.ws === 'string' && body.ws ? body.ws : '';
    const actionProjectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined;
    let target = runtime;
    if (wsParam && deps?.resolveWorkspaceRuntime) {
      target = await deps.resolveWorkspaceRuntime(wsParam);
    } else if (actionProjectId) {
      const resolved = deps?.resolveProjectRuntime
        ? await deps.resolveProjectRuntime(actionProjectId).catch(() => null)
        : null;
      if (!resolved) {
        json(res, 404, { ok: false, error: 'unknown-project', message: `未登记或不可用的项目：${actionProjectId}` });
        return;
      }
      target = resolved;
    }
    if (action === 'dispatch-stage') {
      // 阶段按钮派发（dogfooding 修复 2）：读当前会话对话→按按钮打包落盘 dialogue/→返回新会话播种 prompt。
      // 打包 spec（用户确认 2026-12-27）：S01 原文 JSON；S02/CR 归纳 MD（要素池+澄清+产物组装）；S03/S04/S05 只引用产物。
      // 目标运行时由顶部 ws/projectId 感知解析统一提供（2026-12-29）。
      const result = await handleDispatchStage(
        target,
        {
          stageId: typeof body.stageId === 'string' ? body.stageId : '',
          workItemId: typeof body.workItemId === 'string' ? body.workItemId : undefined,
          projectId: actionProjectId,
        },
        { sessionAccess: deps?.sessionAccess },
      );
      json(res, result.ok ? 200 : 400, result);
      return;
    }
    if (action === 'export-markdown') {
      const recordType = body.recordType as 'requirement' | 'design' | 'test-record' | 'acceptance' | undefined;
      const id = body.id as string | undefined;
      const version = body.version as string | undefined;
      const exporter = body.exporter as string | undefined;
      if (!recordType || !id || !version || !exporter) {
        json(res, 400, { ok: false, error: 'validation', message: 'export-markdown 需要 recordType/id/version/exporter' });
        return;
      }
      const record = await target.artifacts.exportRecordMarkdown({
        recordType, id, version, exporter,
        outputPath: body.outputPath as string | undefined,
        dialogRef: body.dialogRef as string | undefined,
      });
      json(res, 200, { ok: true, export: record });
      return;
    }
    if (action === 'feedback') {
      const previewId = body.previewId as string | undefined;
      const workItemId = body.workItemId as string | undefined;
      const text = body.text as string | undefined;
      const author = body.author as string | undefined;
      if (!previewId || !workItemId || !text || !author) {
        json(res, 400, { ok: false, error: 'validation', message: 'feedback 需要 previewId/workItemId/text/author' });
        return;
      }
      const workItem = target.engine.getWorkItem(workItemId);
      const result = await target.previews.addFeedback({
        previewId, workItemId, text, author,
        scenarioId: body.scenarioId as string | undefined,
        dialogRef: body.dialogRef as string | undefined,
        escalateToCr: Boolean(body.escalateToCr),
      });
      void workItem;
      json(res, 200, { ok: true, opinionId: result.opinion.opinionId, crId: result.crId });
      return;
    }
    if (action === 'ack-preview') {
      const previewId = body.previewId as string | undefined;
      const user = body.user as string | undefined;
      if (!previewId || !user) {
        json(res, 400, { ok: false, error: 'validation', message: 'ack-preview 需要 previewId/user' });
        return;
      }
      await target.previews.ackPreview(previewId, user, body.dialogRef as string | undefined);
      json(res, 200, { ok: true });
      return;
    }
    if (action === 'record-confirmation') {
      // 用户专属动作：面板按钮=用户本人确认；记录决定人+对话引用。
      const workItemId = body.workItemId as string | undefined;
      const stageId = body.stageId as string | undefined;
      const user = body.user as string | undefined;
      if (!workItemId || !stageId || !user) {
        json(res, 400, { ok: false, error: 'validation', message: 'record-confirmation 需要 workItemId/stageId/user' });
        return;
      }
      const decisionId = `DE-${workItemId}-${stageId}-panel-${Date.now().toString(36)}`;
      await target.engine.recordHumanDecision(workItemId, stageId, {
        decision: 'confirm',
        decisionId,
        decider: user,
        comment: '面板确认（需求提出者视图）',
        dialogRef: body.dialogRef as string | undefined ?? 'panel:requester-view',
      });
      json(res, 200, { ok: true, decisionId });
      return;
    }
    if (action === 'reject-decision') {
      // CR-007/REQ-039/SC-029：待决策卡「否决」——人工节点决定记录为 reject+理由必填（设计 §3.9）。
      // 否决≠删除数据（REQ-017）；决定记录+审计（review.decision）由 engine.recordHumanDecision 写入；
      // reject 语义：阶段回 running 等待返工；下游 decide 节点以 reject 记录为用户裁决输入。
      const workItemId = body.workItemId as string | undefined;
      const stageId = body.stageId as string | undefined;
      const user = body.user as string | undefined;
      const reason = typeof body.reason === 'string' ? (body.reason as string).trim() : '';
      if (!workItemId || !stageId || !user) {
        json(res, 400, { ok: false, error: 'validation', message: 'reject-decision 需要 workItemId/stageId/user' });
        return;
      }
      if (!reason) {
        json(res, 400, { ok: false, error: 'validation', message: 'reject-decision 需要非空否决理由（否决理由必填，设计 §3.9）' });
        return;
      }
      const decisionId = `DE-${workItemId}-${stageId}-panel-reject-${Date.now().toString(36)}`;
      await target.engine.recordHumanDecision(workItemId, stageId, {
        decision: 'reject',
        decisionId,
        decider: user,
        comment: `面板否决（需求提出者视图）——理由：${reason}`,
        dialogRef: body.dialogRef as string | undefined ?? 'panel:requester-view',
      });
      json(res, 200, { ok: true, decisionId, reason });
      return;
    }
    if (action === 'seed-suggestion') {
      // CR-007/REQ-039/SC-029：「其他建议」跳转——Host 生成预制提示词（卡片上下文+框架模板，设计 §3.9）+留审计；
      // Client 随后经 DSH 原生 uiWorkspace.startSession(wsId,{prompt,agentPreset}) 开启工作区对话
      // （REQ-015/016：插件不代理原生链路；跳转后建议在对话中经澄清/决定流程记录）。
      const stageId = body.stageId as string | undefined;
      const node = body.node as string | undefined;
      const description = body.description as string | undefined;
      const workItemId = body.workItemId as string | undefined;
      if (!stageId || !node || !description) {
        json(res, 400, { ok: false, error: 'validation', message: 'seed-suggestion 需要 stageId/node/description' });
        return;
      }
      const prompt = buildSuggestionPrompt({ workItemId, stageId, node, description });
      const ts = new Date().toISOString();
      await target.storage.appendAudit({
        ts, actor: 'sf-adapter', role: 'agent(dsh-adapter)',
        action: AUDIT_ACTIONS.suggestionJump, object: `${workItemId ?? '-'}/${stageId}:${node}`,
        before: '', after: 'prompt-seeded',
        reason: `其他建议跳转：卡片上下文（stage=${stageId}, node=${node}）+「其他建议」框架模板；Client 经 DSH 原生 startSession 跳转（设计 §3.9）`,
        dialogRef: (body.dialogRef as string | undefined) ?? 'panel:requester-view',
      });
      target.eventBus.emit('audit.appended', { action: AUDIT_ACTIONS.suggestionJump, object: `${stageId}:${node}` }, ts);
      json(res, 200, { ok: true, prompt });
      return;
    }
    if (action === 'create-project') {
      // 新建项目（REQ-026/SC-017）：服务端建目录骨架+初始化+登记；客户端随后 DSH 原生 workspaces.create+startSession。
      const name = body.name as string | undefined;
      if (!name) {
        json(res, 400, { ok: false, error: 'validation', message: 'create-project 需要 name' });
        return;
      }
      const { project, created } = await runtime.projects.create({ name, dialogRef: body.dialogRef as string | undefined });
      json(res, 200, { ok: true, project, created });
      return;
    }
    if (action === 'select-project') {
      // 项目选择（REQ-026）：服务端更新 lastOpenedAt+审计；客户端 DSH 原生切换工作区与会话。
      const projectId = body.projectId as string | undefined;
      if (!projectId) {
        json(res, 400, { ok: false, error: 'validation', message: 'select-project 需要 projectId' });
        return;
      }
      const project = await runtime.projects.select(projectId, body.dialogRef as string | undefined);
      json(res, 200, { ok: true, project });
      return;
    }
    if (action === 'init-project') {
      // 缺陷②修复（2026-12-29）：面板初始化入口——新机器/未初始化工作区首次使用不依赖对话与机器静态配置：
      // 指定绝对根创建 sf.json 骨架+审计；已存在幂等返回 existing。客户端随后 DSH 原生跳转工作区（同 create-project 链路）。
      const rootPath = typeof body.rootPath === 'string' ? body.rootPath.trim() : '';
      if (!rootPath || !path.isAbsolute(rootPath)) {
        json(res, 400, { ok: false, error: 'validation', message: 'init-project 需要绝对路径 rootPath' });
        return;
      }
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : path.basename(rootPath);
      let projectId: string;
      try {
        projectId = projectSlug(name);
      } catch (err) {
        json(res, 400, { ok: false, error: 'validation', message: String(err instanceof Error ? err.message : err) });
        return;
      }
      if (existsSync(path.join(rootPath, 'sf.json'))) {
        json(res, 200, { ok: true, existing: true, projectId, rootPath });
        return;
      }
      for (const dir of SKELETON_DIRS) mkdirSync(path.join(rootPath, dir.replace(/\//g, path.sep)), { recursive: true });
      const at = new Date().toISOString();
      writeFileSync(path.join(rootPath, 'sf.json'), JSON.stringify({
        schemaVersion: 1,
        projectId,
        name,
        processModel: 'waterfall-5',
        mode: 'standard',
        gatePolicy: 'machine-first',
        projectRoot: rootPath,
        locale: 'zh',
        budgetDefaults: {},
        riskDefaults: 'L2',
        workItems: [],
        createdAt: at,
        updatedAt: at,
      }, null, 2), 'utf8');
      appendFileSync(path.join(rootPath, 'process', 'audit.log'), `${JSON.stringify({
        ts: at,
        actor: 'sf-adapter',
        role: 'agent(dsh-adapter)',
        action: AUDIT_ACTIONS.projectInit,
        object: projectId,
        before: '',
        after: `rootPath=${rootPath}（面板初始化入口）`,
        reason: '缺陷②修复：面板初始化入口——新机器/未初始化工作区首次使用（不依赖对话与机器静态配置）',
        dialogRef: (body.dialogRef as string | undefined) ?? 'panel:init',
      })}\n`, 'utf8');
      json(res, 200, { ok: true, existing: false, projectId, rootPath });
      return;
    }
    if (action === 'index-artifacts') {
      // 缺陷①产品加固（2026-12-29）：未索引已有文档一键索引——createWorkItem 仅建立登记；
      // stageStates/state 保持默认（confirming/not-started），不伪造确认/基线态；后续阶段走正常过程。
      const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined;
      let target = runtime;
      if (projectId) {
        const resolved = deps?.resolveProjectRuntime
          ? await deps.resolveProjectRuntime(projectId).catch(() => null)
          : null;
        if (!resolved) {
          json(res, 404, { ok: false, error: 'unknown-project', message: `未登记或不可用的项目：${projectId}` });
          return;
        }
        target = resolved;
      }
      const indexed = new Set(target.engine.listWorkItems().map(workItem => workItem.workItemId));
      let orphans = await scanOrphanArtifacts(target.storage, indexed);
      const only = typeof body.workItemId === 'string' && body.workItemId ? body.workItemId : '';
      if (only) orphans = orphans.filter(orphan => orphan.workItemId === only);
      const dialogRef = (body.dialogRef as string | undefined) ?? 'panel:index-artifacts';
      const indexedIds: string[] = [];
      for (const orphan of orphans) {
        await target.engine.createWorkItem({
          workItemId: orphan.workItemId,
          title: `${orphan.workItemId} 既有产物索引（历史文档）`,
          goal: '一键索引 artifacts/ 既有产物（缺陷①产品加固）：仅建立工作项登记，不伪造确认/基线态；后续阶段走正常过程。',
          scope: orphan.stages.map(stage => `${stage.stage} ${stage.family}×${stage.files}（最新 ${stage.latestVersion}）`),
          scenarioIds: [],
          dialogRef,
        });
        indexedIds.push(orphan.workItemId);
      }
      json(res, 200, { ok: true, indexed: indexedIds });
      return;
    }
    if (action === 'delete-project') {
      // 项目删除（2026-12-26 用户缺陷修复：需求提出者视图补删除按钮）：仅注销登记，磁盘文件保留
      // （REQ-017 红线：不删除真实数据；登记表始终在主工程根，故本动作固定走主运行时）。
      const projectId = body.projectId as string | undefined;
      if (!projectId) {
        json(res, 400, { ok: false, error: 'validation', message: 'delete-project 需要 projectId' });
        return;
      }
      await runtime.projects.remove(projectId, body.dialogRef as string | undefined);
      json(res, 200, { ok: true, removed: projectId });
      return;
    }
    if (action === 'open-code-dir') {
      // 代码生成结果 → 跳转代码目录（用户指令 2026-12-26）：runtime.codeDir（S02 依赖门禁扫描目标，
      // 缺省探测 .worktrees/wi-001-s03/src）→ 项目根兜底；系统文件管理器打开（用户点击触发，留审计）。
      const codeDir = target.codeDir ?? target.projectRoot;
      if (!existsSync(codeDir)) {
        json(res, 500, { ok: false, error: 'code-dir-missing', message: `代码目录不存在：${codeDir}` });
        return;
      }
      openInFileManager(codeDir);
      await target.storage.appendAudit({
        ts: new Date().toISOString(), actor: 'sf-adapter', role: 'agent(dsh-adapter)',
        action: AUDIT_ACTIONS.openCodeDir, object: codeDir, before: '', after: codeDir,
        reason: '需求提出者工作区「代码生成结果」跳转代码目录（系统文件管理器）', dialogRef: '',
      });
      json(res, 200, { ok: true, codeDir });
      return;
    }
    json(res, 404, { ok: false, error: 'unknown-action', message: action });
  } catch (err) {
    json(res, 500, { ok: false, error: 'internal', message: String(err) });
  }
}

export async function handleRequest(
  runtimePromise: Promise<SfRuntime>,
  req: DshWebRequest,
  res: DshWebResponse,
  peer?: { principal?: { kind?: string } },
  resolveProjectRuntime?: (projectId: string) => Promise<SfRuntime | null>,
  sessionAccess?: SfSessionAccess,
  resolveWorkspaceRuntime?: (ws: string) => Promise<SfRuntime>,
): Promise<void> {
  const rejection = requestRejection(peer);
  if (rejection !== 0) {
    json(res, rejection, { ok: false, error: 'unauthorized' });
    return;
  }
  const url = new URL(req.url ?? '/', 'http://local');
  const path = url.pathname.replace(/^\/sf/, '') || '/';
  const method = req.method ?? 'GET';
  // 项目感知（2026-12-26 用户缺陷修复 3/4）：GET 路由支持 ?project=<projectId>——需求提出者视图/工程视图
  // 共用当前激活项目；未知或不可用项目如实 404（不静默回退主工程，避免「内容还是 SF 的」类错位）。
  let runtime = await runtimePromise;
  if (method === 'GET') {
    // 缺陷②/①修复（2026-12-29）：工作区感知优先——客户端经 ?ws= 携带当前工作区路径；
    // ws 下无 sf.json 亦按该根 runtime 派生（initialized=false → 面板初始化卡），不静默回退主工程错位。
    const wsParam = url.searchParams.get('ws') ?? '';
    const projectId = url.searchParams.get('project') ?? '';
    if (wsParam && resolveWorkspaceRuntime) {
      runtime = await resolveWorkspaceRuntime(wsParam);
    } else if (projectId) {
      const resolved = resolveProjectRuntime
        ? await resolveProjectRuntime(projectId).catch(() => null)
        : null;
      if (!resolved) {
        json(res, 404, { ok: false, error: 'unknown-project', message: `未登记或不可用的项目：${projectId}` });
        return;
      }
      runtime = resolved;
    }
  }
  if (method === 'GET' && path === '/state') {
    // DSH webserver 将 handler 抛错映射为 400（不透明）；显式 500+消息便于诊断（与 overview 路由同模式）。
    try {
      await handleStateRoute(runtime, res);
    } catch (err) {
      json(res, 500, { ok: false, error: 'internal', message: String(err) });
    }
    return;
  }
  if (method === 'GET' && path === '/overview') {
    await handleOverviewRoute(runtime, res);
    return;
  }
  if (method === 'GET' && path === '/workspace') {
    // 项目列表取自主运行时登记表（全局登记表）：激活项目工作区时下拉仍可切换/跳转（缺陷修复 3）。
    await handleWorkspaceRoute(runtime, res, await runtimePromise);
    return;
  }
  if (method === 'GET' && path === '/artifact') {
    await handleArtifactRoute(runtime, url, res);
    return;
  }
  if (method === 'POST' && path === '/action') {
    const body = await readBody(req);
    await handleActionRoute(runtime, body, res, { sessionAccess, resolveProjectRuntime, resolveWorkspaceRuntime });
    return;
  }
  json(res, 404, { ok: false, error: 'not-found', message: `${method} ${path}` });
}
