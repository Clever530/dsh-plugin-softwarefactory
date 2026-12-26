/**
 * sf-adapters-dsh · Host 路由（/sf 前缀，auth required——melete 已验证的本地 bundle 模式）：
 * GET /sf/state：会话投影（纯 JSON + stateVersion，供 Client 面板只读）；
 * GET /sf/overview：过程总览只读聚合（CR-003/REQ-021~025；设计 v1.1 §3.5 宿主只读路由——进程文件读取，写路径不变）；
 * POST /sf/action：用户动作（与 Agent 工具族共享同一领域服务——一操作两调用方，逻辑只实现一次）。
 */
import type { DshWebRequest, DshWebResponse } from './context.js';
import type { SfRuntime } from '../../runtime.js';
import { buildOverview } from './overview.js';
import { buildWorkspaceData, type WorkspaceChangeInfo } from './workspace.js';
import { isArtifactDocument, renderDocumentMarkdown } from '../../domain/artifact-document.js';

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

/** 待用户决定的人工节点聚合（state 投影与 overview 待办模块共用）。 */
async function collectPendingHumanNodes(runtime: SfRuntime): Promise<Array<{ stageId: string; node: string; description: string; kind: 'confirm' }>> {
  const pendingHumanNodes: Array<{ stageId: string; node: string; description: string; kind: 'confirm' }> = [];
  for (const workItem of runtime.engine.listWorkItems()) {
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
  const pendingHumanNodes = await collectPendingHumanNodes(runtime);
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
    changes: changes.map(cr => ({ crId: cr.crId, title: cr.title, riskLevel: cr.riskLevel, status: cr.status })),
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
    const pendingHumanNodes = await collectPendingHumanNodes(runtime);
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
 */
export async function handleWorkspaceRoute(runtime: SfRuntime, res: DshWebResponse): Promise<void> {
  try {
    const workItems = runtime.engine.listWorkItems();
    const registryProjects = await runtime.projects.list();
    // 当前项目派生记录（登记表缺当前项目时补入——只读派生，不落盘）。
    const meta = await runtime.storage.readJson<Record<string, unknown>>('sf.json').catch(() => null);
    const projects = [...registryProjects];
    if (meta?.data) {
      const currentId = String(meta.data.projectId ?? 'current');
      const covered = projects.some(project => project.projectId === currentId || project.rootPath === runtime.projectRoot);
      if (!covered) {
        projects.unshift({
          projectId: currentId,
          name: String(meta.data.name ?? '当前项目'),
          rootPath: runtime.projectRoot,
          createdAt: String(meta.data.createdAt ?? ''),
          lastOpenedAt: String(meta.data.updatedAt ?? ''),
        });
      }
    }
    const changes: WorkspaceChangeInfo[] = (await runtime.changes.list()).map(cr => ({
      crId: cr.crId, title: cr.title, status: cr.status, riskLevel: cr.riskLevel,
      ...(cr.domains !== undefined ? { domains: cr.domains } : {}),
    }));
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

export async function handleActionRoute(runtime: SfRuntime, body: Record<string, unknown>, res: DshWebResponse): Promise<void> {
  const action = typeof body.action === 'string' ? body.action : '';
  try {
    if (action === 'refresh') {
      stateVersion += 1;
      json(res, 200, { ok: true, stateVersion });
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
      const record = await runtime.artifacts.exportRecordMarkdown({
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
      const workItem = runtime.engine.getWorkItem(workItemId);
      const result = await runtime.previews.addFeedback({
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
      await runtime.previews.ackPreview(previewId, user, body.dialogRef as string | undefined);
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
      await runtime.engine.recordHumanDecision(workItemId, stageId, {
        decision: 'confirm',
        decisionId,
        decider: user,
        comment: '面板确认（需求提出者视图）',
        dialogRef: body.dialogRef as string | undefined ?? 'panel:requester-view',
      });
      json(res, 200, { ok: true, decisionId });
      return;
    }
    if (action === 'create-project') {
      // 新建项目（REQ-026/SC-017）：服务端建目录骨架+初始化+登记；客户端随后 DSH 原生 workspaces.create+startSession。
      const name = body.name as string | undefined;
      if (!name) {
        json(res, 400, { ok: false, error: 'validation', message: 'create-project 需要 name' });
        return;
      }
      const project = await runtime.projects.create({ name, dialogRef: body.dialogRef as string | undefined });
      json(res, 200, { ok: true, project });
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
    if (action === 'set-cr-domains') {
      // 变更域设置（REQ-035）：工作区变更域勾选 → CR.domains → 模块重排序。
      const crId = body.crId as string | undefined;
      const domains = Array.isArray(body.domains) ? (body.domains as unknown[]).map(String) : undefined;
      if (!crId || !domains) {
        json(res, 400, { ok: false, error: 'validation', message: 'set-cr-domains 需要 crId/domains' });
        return;
      }
      const cr = await runtime.changes.setDomains(crId, domains, body.dialogRef as string | undefined);
      json(res, 200, { ok: true, crId: cr.crId, domains: cr.domains });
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
): Promise<void> {
  const rejection = requestRejection(peer);
  if (rejection !== 0) {
    json(res, rejection, { ok: false, error: 'unauthorized' });
    return;
  }
  const runtime = await runtimePromise;
  const url = new URL(req.url ?? '/', 'http://local');
  const path = url.pathname.replace(/^\/sf/, '') || '/';
  const method = req.method ?? 'GET';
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
    await handleWorkspaceRoute(runtime, res);
    return;
  }
  if (method === 'GET' && path === '/artifact') {
    await handleArtifactRoute(runtime, url, res);
    return;
  }
  if (method === 'POST' && path === '/action') {
    const body = await readBody(req);
    await handleActionRoute(runtime, body, res);
    return;
  }
  json(res, 404, { ok: false, error: 'not-found', message: `${method} ${path}` });
}
