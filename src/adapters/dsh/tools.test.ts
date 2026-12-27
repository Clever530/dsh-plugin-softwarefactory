/**
 * DSH 适配层测试（§10.1 工具族；一操作两调用方：工具与路由共享领域服务）。
 * 使用真实 runtime（临时工程根）+ fake ctx 捕获工具注册。
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSfRuntime, type SfRuntime } from '../../runtime.js';
import type { DshToolDefinition, DshWebResponse } from './context.js';
import { buildTools } from './tools.js';
import { extractExecCwd, findSfJsonUpward } from './host.js';
import { handleActionRoute, handleStateRoute, requestRejection } from './routes.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-adapter-test-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

async function makeRuntime(): Promise<{ runtime: SfRuntime; root: string }> {
  const root = makeRoot();
  const runtime = await createSfRuntime({
    projectRoot: root,
    now: () => '2026-12-26T01:00:00.000Z',
    actor: 'test',
    role: 'agent(test)',
  });
  return { runtime, root };
}

function fakeResponse(): DshWebResponse & { statusCode: number; headers: Record<string, string>; body: string } {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(name: string, value: string) { this.headers[name.toLowerCase()] = value; },
    end(body?: string) { this.body = body ?? ''; },
  };
}

async function callTool(tools: DshToolDefinition[], name: string, args: Record<string, unknown>, exec?: unknown): Promise<Record<string, unknown>> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  return tool.execute(args, exec) as Promise<Record<string, unknown>>;
}

describe('工具族注册（§10.1）', () => {
  it('十一工具齐备且 schema 合法', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const names = tools.map(tool => tool.name).sort();
    expect(names).toEqual([
      'sf_artifact', 'sf_baseline', 'sf_change', 'sf_dialogue', 'sf_preview', 'sf_project',
      'sf_release', 'sf_review', 'sf_run', 'sf_stage', 'sf_workitem',
    ]);
    for (const tool of tools) {
      expect(tool.parameters.type).toBe('object');
      expect(typeof tool.description).toBe('string');
      expect(tool.output.render({}, {})).toBeTruthy();
    }
  });
});

describe('sf_project / sf_workitem', () => {
  it('status：未初始化 → initialized=false', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const result = await callTool(tools, 'sf_project', { action: 'status' });
    expect(result.ok).toBe(true);
    expect(result.initialized).toBe(false);
  });

  it('init：创建 sf.json + 审计；重复 init 拒绝', async () => {
    const { runtime, root } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const result = await callTool(tools, 'sf_project', { action: 'init', name: 'SF 测试项目', dialogRef: 'conv:1' });
    expect(result.ok).toBe(true);
    expect(existsSync(path.join(root, 'sf.json'))).toBe(true);
    const audit = await runtime.storage.readAudit();
    expect(audit.some(event => event.action === 'project.init')).toBe(true);
    const again = await callTool(tools, 'sf_project', { action: 'init', name: 'x' });
    expect(again.ok).toBe(false);
    expect(again.error).toBe('already-initialized');
  });

  it('create-project → delete-project：注销登记、磁盘文件保留（REQ-017 红线）、审计留痕', async () => {
    const { runtime, root } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const created = await callTool(tools, 'sf_project', { action: 'create-project', name: '删除项目', dialogRef: 'conv:1' });
    expect(created.ok).toBe(true);
    expect(existsSync(path.join(root, '删除项目', 'sf.json'))).toBe(true);
    const removed = await callTool(tools, 'sf_project', { action: 'delete-project', projectId: created.project.projectId, dialogRef: 'conv:1' });
    expect(removed.ok).toBe(true);
    expect(await runtime.projects.list()).toHaveLength(0);
    // 红线：注销登记不删除真实数据——项目目录保留。
    expect(existsSync(path.join(root, '删除项目', 'sf.json'))).toBe(true);
    const audit = await runtime.storage.readAudit();
    expect(audit.some(event => event.action === 'project.remove')).toBe(true);
  });

  it('workitem create/get/list；决定人缺失的 decide 被拒（用户专属动作）', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const created = await callTool(tools, 'sf_workitem', {
      action: 'create', title: 't', goal: 'g', scope: ['s'], scenarioIds: ['SC-001'], riskLevel: 'L2',
    });
    expect(created.ok).toBe(true);
    expect(runtime.engine.getWorkItem('WI-001')?.title).toBe('t');
    const listed = await callTool(tools, 'sf_workitem', { action: 'list' });
    expect((listed.workItems as unknown[]).length).toBe(1);
    const decided = await callTool(tools, 'sf_stage', {
      action: 'decide', workItemId: 'WI-001', stageId: 'S01', decision: 'confirm', decider: 'user',
    });
    expect(decided.ok).toBe(false);
    expect(String(decided.message)).toContain('dialogRef');
  });
});

describe('用户专属动作与授权硬校验', () => {
  it('sf_release.publish 缺 authorizationRef → 拒绝（REQ-014 正式发布单独授权）', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const result = await callTool(tools, 'sf_release', {
      action: 'publish', notes: 'n', includedVersions: ['a@v1.0'], releasedBy: 'user',
      snapshotFiles: [{ source: 'x' }],
    });
    expect(result.ok).toBe(false);
    expect(String(result.message)).toContain('authorizationRef');
  });

  it('sf_stage.exit 未达阶段 → 结构化错误（不崩溃）', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    await callTool(tools, 'sf_workitem', { action: 'create', title: 't', goal: 'g', scope: [], scenarioIds: [] });
    const result = await callTool(tools, 'sf_stage', { action: 'exit', workItemId: 'WI-001', stageId: 'S01' });
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
  });
});

describe('Host 路由（/sf）', () => {
  it('requestRejection：owner 放行，非 owner/匿名拒绝', () => {
    expect(requestRejection({ principal: { kind: 'owner' } })).toBe(0);
    expect(requestRejection({})).toBe(403);
    expect(requestRejection(undefined)).toBe(403);
  });

  it('GET /sf/state：投影 JSON（stateVersion/initialized/workItems/gaps）', async () => {
    const { runtime } = await makeRuntime();
    const res = fakeResponse();
    await handleStateRoute(runtime, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Record<string, unknown>;
    expect(typeof body.stateVersion).toBe('number');
    expect(body.initialized).toBe(false);
    expect(Array.isArray(body.workItems)).toBe(true);
    expect(Array.isArray(body.gaps)).toBe(true);
  });

  it('POST /sf/action refresh：stateVersion 递增（字段/语义变化 bump）', async () => {
    const { runtime } = await makeRuntime();
    const before = fakeResponse();
    await handleStateRoute(runtime, before);
    const beforeVersion = (JSON.parse(before.body) as { stateVersion: number }).stateVersion;
    const res = fakeResponse();
    await handleActionRoute(runtime, { action: 'refresh' }, res);
    const after = JSON.parse(res.body) as { ok: boolean; stateVersion: number };
    expect(after.ok).toBe(true);
    expect(after.stateVersion).toBe(beforeVersion + 1);
  });

  it('POST /sf/action 未知动作 → 404 结构化', async () => {
    const { runtime } = await makeRuntime();
    const res = fakeResponse();
    await handleActionRoute(runtime, { action: 'nope' }, res);
    expect(res.statusCode).toBe(404);
    expect((JSON.parse(res.body) as { error: string }).error).toBe('unknown-action');
  });

  it('record-confirmation：面板确认记录决定人（用户专属动作留痕）', async () => {
    const { runtime } = await makeRuntime();
    const { DialogueKit } = await import('../../executors/dialogue-kit.js');
    await new DialogueKit(runtime.storage).addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-2', kind: 'constraint', text: '约束', source: { dialogRef: 'conv:1' }, status: 'extracted' },
    ]);
    await callTool(buildTools(async () => runtime), 'sf_workitem', { action: 'create', title: 't', goal: 'g', scope: [], scenarioIds: [] });
    await runtime.engine.startStage('WI-001', 'S01');
    await runtime.engine.submitDraft('WI-001', 'S01', {});
    const res = fakeResponse();
    await handleActionRoute(runtime, {
      action: 'record-confirmation', workItemId: 'WI-001', stageId: 'S01', user: '需求方用户', dialogRef: 'conv:9',
    }, res);
    expect(res.statusCode).toBe(200);
    const workItem = runtime.engine.getWorkItem('WI-001');
    const decisions = workItem?.stageRefs.S01?.decisions as Array<Record<string, unknown>> | undefined;
    expect(decisions?.[0]?.decider).toBe('需求方用户');
  });

  it('reject-decision：面板否决记录决定=reject+理由必填（CR-007/REQ-039/SC-029）', async () => {
    const { runtime } = await makeRuntime();
    const { DialogueKit } = await import('../../executors/dialogue-kit.js');
    await new DialogueKit(runtime.storage).addElements('WI-001', [
      { elementId: 'EL-1', kind: 'goal', text: '目标', source: { dialogRef: 'conv:1' }, status: 'extracted' },
      { elementId: 'EL-2', kind: 'constraint', text: '约束', source: { dialogRef: 'conv:1' }, status: 'extracted' },
    ]);
    await callTool(buildTools(async () => runtime), 'sf_workitem', { action: 'create', title: 't', goal: 'g', scope: [], scenarioIds: [] });
    // reject 语义要求阶段 running（startStage 后不 submitDraft——submitDraft 转 review 仅容 confirm）。
    await runtime.engine.startStage('WI-001', 'S01');
    const ok = fakeResponse();
    await handleActionRoute(runtime, {
      action: 'reject-decision', workItemId: 'WI-001', stageId: 'S01', user: '需求方用户', reason: '验收条件不清，先补充',
    }, ok);
    expect(ok.statusCode).toBe(200);
    const workItem = runtime.engine.getWorkItem('WI-001');
    const decisions = workItem?.stageRefs.S01?.decisions as Array<Record<string, unknown>> | undefined;
    expect(decisions?.[0]?.decision).toBe('reject');
    expect(decisions?.[0]?.decider).toBe('需求方用户');
    expect(String(decisions?.[0]?.comment)).toContain('验收条件不清，先补充');
    // 阶段回 running 等待返工（设计 §3.9 reject 语义）。
    expect(workItem?.stageStates?.S01).toBe('running');
    // 各动作留审计（review.decision，设计 §3.9）。
    const audit = await runtime.storage.readAudit();
    expect(audit.some(e => e.action === 'review.decision' && String(e.reason ?? '').includes('decision=reject'))).toBe(true);
    // 空理由 → 400 阻止（否决理由必填）。
    const empty = fakeResponse();
    await handleActionRoute(runtime, { action: 'reject-decision', workItemId: 'WI-001', stageId: 'S01', user: '需求方用户', reason: '   ' }, empty);
    expect(empty.statusCode).toBe(400);
    // 缺 user → 400。
    const noUser = fakeResponse();
    await handleActionRoute(runtime, { action: 'reject-decision', workItemId: 'WI-001', stageId: 'S01', reason: 'x' }, noUser);
    expect(noUser.statusCode).toBe(400);
  });

  it('seed-suggestion：「其他建议」跳转预制提示词含卡片上下文+框架模板，留审计（CR-007/REQ-039）', async () => {
    const { runtime } = await makeRuntime();
    const res = fakeResponse();
    await handleActionRoute(runtime, {
      action: 'seed-suggestion', stageId: 'S01', node: 'confirm-requirements', description: '需求确认', workItemId: 'WI-001',
    }, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { ok: boolean; prompt: string };
    expect(body.ok).toBe(true);
    expect(body.prompt).toContain('S01');
    expect(body.prompt).toContain('confirm-requirements');
    expect(body.prompt).toContain('需求确认');
    expect(body.prompt).toContain('其他建议');
    // 跳转留审计（workspace.suggestion-jump，设计 §3.9）。
    const audit = await runtime.storage.readAudit();
    expect(audit.some(e => e.action === 'workspace.suggestion-jump')).toBe(true);
    // 缺字段 → 400。
    const bad = fakeResponse();
    await handleActionRoute(runtime, { action: 'seed-suggestion', stageId: 'S01' }, bad);
    expect(bad.statusCode).toBe(400);
  });

  it('人工记录形态工作项（缺 stageStates）→ state 路由 200 不抛错 + sf_project status 无损 JSON', async () => {
    // dogfooding 实测缺陷复现：手工维护的 WI-001.json 无 stageStates → collectPendingHumanNodes 曾抛错 →
    // DSH webserver 将 handler 抛错映射为 400（面板「状态读取失败：HTTP 400」）。修复后防御性读取。
    const root = makeRoot();
    writeFileSync(path.join(root, 'sf.json'), JSON.stringify({
      schemaVersion: 1, projectId: 'sf-x', name: 'x', processModel: 'waterfall-5', mode: 'standard',
      gatePolicy: 'machine-first', projectRoot: root, locale: 'zh', budgetDefaults: {}, riskDefaults: 'L2',
      workItems: [], createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
    }), 'utf8');
    mkdirSync(path.join(root, 'process', 'workitems'), { recursive: true });
    writeFileSync(path.join(root, 'process', 'workitems', 'WI-001.json'), JSON.stringify({
      workItemId: 'WI-001', title: 't', goal: 'g', scope: [], invariants: [], scenarioIds: [], riskLevel: 'L2',
      budget: { rounds: 8, minutes: 60, tokens: 200000 }, budgetUsed: { rounds: 0, minutes: 0, tokens: null },
      state: 'building', stageEntry: {}, stageRefs: { S01: {} }, createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z',
    }), 'utf8');
    const runtime = await createSfRuntime({ projectRoot: root, now: () => '2026-12-26T01:00:00.000Z' });
    const res = fakeResponse();
    await handleStateRoute(runtime, res);
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { workItems: Array<Record<string, unknown>> };
    expect(body.workItems).toHaveLength(1);
    // 工具返回值无损 JSON（harness 校验口径：toStrictEqual 不忽略 undefined；currentStage 缺失应为 null）。
    const result = await callTool(buildTools(async () => runtime), 'sf_project', { action: 'status' });
    expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
    const items = result.workItems as Array<Record<string, unknown>>;
    expect(items[0]?.currentStage).toBeNull();
  });
});

describe('sf_dialogue 无损 JSON 返回值（2026-12-27 缺陷修复）', () => {
  it('可选字段缺失 → 返回值无嵌套 undefined（harness snapshotJsonValue 校验口径）', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    // extract-elements：要素无 excerpt——曾使 source.excerpt=undefined 嵌套进返回值，整体被拒
    // （tool "sf_dialogue" returned invalid output: value is not lossless JSON / INVALID_TOOL_OUTPUT）。
    const extracted = await callTool(tools, 'sf_dialogue', {
      action: 'extract-elements', workItemId: 'WI-001',
      elements: [{ kind: 'goal', text: '开发计算器软件', dialogRef: 'conv:1' }],
    });
    expect(extracted.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(extracted))).toStrictEqual(extracted);
    const added = extracted.elements as Array<Record<string, unknown>>;
    const source = (added[0]?.source ?? {}) as Record<string, unknown>;
    expect('excerpt' in source).toBe(false);
    // add-clarifications：澄清无 elementId/options/recommendation。
    const clarified = await callTool(tools, 'sf_dialogue', {
      action: 'add-clarifications', workItemId: 'WI-001',
      clarifications: [{ question: '计算器面向什么平台？' }],
    });
    expect(clarified.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(clarified))).toStrictEqual(clarified);
    // answer-clarification：回答不带 dialogRef。
    const questionId = (clarified.clarifications as Array<Record<string, unknown>>)[0]?.questionId as string;
    const answered = await callTool(tools, 'sf_dialogue', {
      action: 'answer-clarification', workItemId: 'WI-001', questionId, answer: '基础计算器', decidedBy: 'user',
    });
    expect(answered.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(answered))).toStrictEqual(answered);
    // list：回读同样无损。
    const listed = await callTool(tools, 'sf_dialogue', { action: 'list', workItemId: 'WI-001' });
    expect(listed.ok).toBe(true);
    expect(JSON.parse(JSON.stringify(listed))).toStrictEqual(listed);
  });
});

describe('CR-006 会话感知工程根解析（设计 v1.4 §3.8 / REQ-038）', () => {
  it('extractExecCwd：cwd/session.cwd/header.cwd/sessionId 防御式提取', () => {
    expect(extractExecCwd({ cwd: 'E:\\work' })).toBe('E:\\work');
    expect(extractExecCwd({ session: { cwd: 'E:\\work2' } })).toBe('E:\\work2');
    expect(extractExecCwd({ session: { header: { cwd: 'E:\\work3' } } })).toBe('E:\\work3');
    expect(extractExecCwd({ sessionId: 's-1' }, id => (id === 's-1' ? 'E:\\work4' : undefined))).toBe('E:\\work4');
    expect(extractExecCwd({ sessionId: 'unknown' }, () => undefined)).toBeUndefined();
    expect(extractExecCwd(undefined)).toBeUndefined();
    expect(extractExecCwd('plain-string')).toBeUndefined();
    expect(extractExecCwd({})).toBeUndefined();
  });

  it('findSfJsonUpward：祖先命中/自身命中/深度限制未命中/不存在目录', () => {
    const root = makeRoot();
    mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
    writeFileSync(path.join(root, 'sf.json'), '{}', 'utf8');
    expect(findSfJsonUpward(path.join(root, 'sub', 'deep'))).toBe(path.resolve(root));
    expect(findSfJsonUpward(root)).toBe(path.resolve(root));
    // 深度限制内未命中（确定性：不受 TEMP/工作区上层结构影响——环境无关断言）
    const deep = path.join(root, 'x', 'y', 'z');
    mkdirSync(deep, { recursive: true });
    expect(findSfJsonUpward(deep, 2)).toBeUndefined();
    expect(findSfJsonUpward(path.join(root, 'nonexistent'))).toBeUndefined();
  });

  it('工具返回值标注 resolvedProjectRoot + exec 第二参透传 resolver', async () => {
    const { runtime, root } = await makeRuntime();
    const seen: unknown[] = [];
    const tools = buildTools(async (exec) => { seen.push(exec); return runtime; });
    const result = await callTool(tools, 'sf_workitem', { action: 'list' }, { cwd: 'E:\\somewhere' });
    expect(result.ok).toBe(true);
    expect(result.resolvedProjectRoot).toBe(root);
    expect(seen).toEqual([{ cwd: 'E:\\somewhere' }]);
    // 无损 JSON 不变量（v1.6 错误 A 修复不回退）：新增标注字段不破坏 snapshotJsonValue 口径。
    expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  });

  it('校验错误返回同样标注 resolvedProjectRoot', async () => {
    const { runtime, root } = await makeRuntime();
    const tools = buildTools(async () => runtime);
    const result = await callTool(tools, 'sf_workitem', { action: 'get' }); // 缺 workItemId → validation 错误返回
    expect(result.ok).toBe(false);
    expect(result.resolvedProjectRoot).toBe(root);
  });
});
