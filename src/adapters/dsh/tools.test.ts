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

async function callTool(tools: DshToolDefinition[], name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = tools.find(candidate => candidate.name === name);
  if (!tool) throw new Error(`tool not registered: ${name}`);
  return tool.execute(args) as Promise<Record<string, unknown>>;
}

describe('工具族注册（§10.1）', () => {
  it('十工具齐备且 schema 合法', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(Promise.resolve(runtime));
    const names = tools.map(tool => tool.name).sort();
    expect(names).toEqual([
      'sf_artifact', 'sf_baseline', 'sf_change', 'sf_preview', 'sf_project',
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
    const tools = buildTools(Promise.resolve(runtime));
    const result = await callTool(tools, 'sf_project', { action: 'status' });
    expect(result.ok).toBe(true);
    expect(result.initialized).toBe(false);
  });

  it('init：创建 sf.json + 审计；重复 init 拒绝', async () => {
    const { runtime, root } = await makeRuntime();
    const tools = buildTools(Promise.resolve(runtime));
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
    const tools = buildTools(Promise.resolve(runtime));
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
    const tools = buildTools(Promise.resolve(runtime));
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
    const tools = buildTools(Promise.resolve(runtime));
    const result = await callTool(tools, 'sf_release', {
      action: 'publish', notes: 'n', includedVersions: ['a@v1.0'], releasedBy: 'user',
      snapshotFiles: [{ source: 'x' }],
    });
    expect(result.ok).toBe(false);
    expect(String(result.message)).toContain('authorizationRef');
  });

  it('sf_stage.exit 未达阶段 → 结构化错误（不崩溃）', async () => {
    const { runtime } = await makeRuntime();
    const tools = buildTools(Promise.resolve(runtime));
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
    await callTool(buildTools(Promise.resolve(runtime)), 'sf_workitem', { action: 'create', title: 't', goal: 'g', scope: [], scenarioIds: [] });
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
    const result = await callTool(buildTools(Promise.resolve(runtime)), 'sf_project', { action: 'status' });
    expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
    const items = result.workItems as Array<Record<string, unknown>>;
    expect(items[0]?.currentStage).toBeNull();
  });
});
