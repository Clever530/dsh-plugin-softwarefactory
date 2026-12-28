/**
 * CR-004 工作区路由测试（用户指令 2026-12-26 缺陷修复 2/3）：
 * GET /sf/workspace 的项目列表=全局登记表（主工程根），不合成「当前项目」派生条目；
 * 激活项目工作区时下拉仍可切换/跳转（登记表来源恒为主运行时）。
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorageAdapter } from '../../storage/file-storage.js';
import type { ProjectRecord } from '../../domain/project-registry.js';
import type { SfRuntime } from '../../runtime.js';
import { handleWorkspaceRoute } from './routes.js';
import { handleActionRoute } from './routes.js';

const tempRoots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'sf-workspace-route-'));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function project(projectId: string, rootPath: string): ProjectRecord {
  return { projectId, name: projectId, rootPath, createdAt: '2026-12-26T00:00:00.000Z', lastOpenedAt: '2026-12-26T00:00:00.000Z' };
}

/** 最小运行时夹具：引擎/变更空实现；登记表按入参；存储按 root（meta 先落盘 sf.json）。 */
async function fakeRuntime(root: string, projects: ProjectRecord[], meta?: Record<string, unknown>): Promise<SfRuntime> {
  const storage = new FileStorageAdapter(root);
  if (meta) await storage.writeJson('sf.json', meta);
  return {
    engine: { listWorkItems: () => [] },
    changes: { list: async () => [] },
    storage,
    projects: { list: async () => projects, listUnion: async () => projects },
  } as unknown as SfRuntime;
}

interface CapturedResponse {
  status: number;
  body: Record<string, unknown>;
}

function fakeResponse(): [Parameters<typeof handleWorkspaceRoute>[1], () => CapturedResponse] {
  const captured: CapturedResponse = { status: 0, body: {} };
  const res = {
    statusCode: 0,
    setHeader: (): void => undefined,
    end: (chunk: string): void => {
      captured.status = res.statusCode;
      captured.body = JSON.parse(String(chunk)) as Record<string, unknown>;
    },
  };
  return [res as unknown as Parameters<typeof handleWorkspaceRoute>[1], () => captured];
}

describe('handleWorkspaceRoute 项目列表（缺陷修复 2/3）', () => {
  it('主工程 sf.json 存在且登记表未覆盖当前项目：不再合成「当前项目」派生条目（仅登记表记录）', async () => {
    const root = makeRoot();
    const registry = [project('alpha', path.join(root, 'alpha'))];
    const runtime = await fakeRuntime(root, registry, { projectId: 'sf', name: '主工程', projectRoot: root });
    const [res, read] = fakeResponse();
    await handleWorkspaceRoute(runtime, res, runtime);
    const captured = read();
    expect(captured.status).toBe(200);
    const projects = captured.body.projects as Array<Record<string, unknown>>;
    expect(projects.map(item => item.projectId)).toEqual(['alpha']);
    expect(projects.some(item => item.derived === true || item.projectId === 'sf')).toBe(false);
  });

  it('登记表为空：projects 为空列表（无派生条目占位）', async () => {
    const root = makeRoot();
    const runtime = await fakeRuntime(root, [], { projectId: 'sf', name: '主工程', projectRoot: root });
    const [res, read] = fakeResponse();
    await handleWorkspaceRoute(runtime, res, runtime);
    const captured = read();
    expect(captured.status).toBe(200);
    expect(captured.body.projects).toEqual([]);
  });

  it('激活项目工作区（项目运行时自身登记表为空）：项目列表仍取主运行时全局登记表', async () => {
    const mainRoot = makeRoot();
    const projectRoot = makeRoot();
    const registry = [project('alpha', path.join(mainRoot, 'alpha')), project('beta', path.join(mainRoot, 'beta'))];
    const primary = await fakeRuntime(mainRoot, registry, { projectId: 'sf', name: '主工程', projectRoot: mainRoot });
    const projectRuntime = await fakeRuntime(projectRoot, [], { projectId: 'beta', name: 'beta', projectRoot: projectRoot });
    const [res, read] = fakeResponse();
    await handleWorkspaceRoute(projectRuntime, res, primary);
    const captured = read();
    expect(captured.status).toBe(200);
    const projects = captured.body.projects as Array<Record<string, unknown>>;
    expect(projects.map(item => item.projectId)).toEqual(['alpha', 'beta']);
    // 模块/阶段数据仍来自激活项目运行时（sf.json=beta），仅项目列表取全局登记表。
    expect(captured.body.initialized).toBe(true);
    expect((captured.body.project as Record<string, unknown>).projectId).toBe('beta');
  });

  it('未传主运行时：回退当前运行时的登记表（兼容调用）', async () => {
    const root = makeRoot();
    const runtime = await fakeRuntime(root, [project('gamma', path.join(root, 'gamma'))], { projectId: 'sf', name: '主工程', projectRoot: root });
    const [res, read] = fakeResponse();
    await handleWorkspaceRoute(runtime, res);
    const captured = read();
    expect(captured.status).toBe(200);
    expect((captured.body.projects as Array<Record<string, unknown>>).map(item => item.projectId)).toEqual(['gamma']);
  });
});

/** 动作路由最小夹具：artifacts/exportRecordMarkdown 记录调用方根标识。 */
function stubRuntime(tag: string, log: string[]): SfRuntime {
  return {
    engine: { listWorkItems: () => [], getWorkItem: () => undefined, recordHumanDecision: async () => undefined },
    changes: { list: async () => [] },
    storage: { appendAudit: async () => undefined },
    artifacts: { exportRecordMarkdown: async () => { log.push(tag); return { ok: true }; } },
    previews: { ackPreview: async () => undefined },
    eventBus: { emit: () => undefined },
    codeDir: undefined,
    projectRoot: `/${tag}`,
  } as unknown as SfRuntime;
}

describe('handleActionRoute 项目感知（2026-12-29 导出 MD internal 修复）', () => {
  it('export-markdown 按 body.ws 解析目标运行时（不错绑主根）', async () => {
    const log: string[] = [];
    const primary = stubRuntime('primary', log);
    const target = stubRuntime('target', log);
    const [res, read] = fakeResponse();
    await handleActionRoute(
      primary,
      { action: 'export-markdown', recordType: 'design', id: 'WI-001', version: 'v0.1', exporter: 'x', ws: 'E:/elsewhere' },
      res,
      { resolveWorkspaceRuntime: async () => target },
    );
    expect(read().status).toBe(200);
    expect(log).toEqual(['target']);
  });

  it('无 ws/projectId 时回退主运行时', async () => {
    const log: string[] = [];
    const primary = stubRuntime('primary', log);
    const [res, read] = fakeResponse();
    await handleActionRoute(
      primary,
      { action: 'export-markdown', recordType: 'design', id: 'WI-001', version: 'v0.1', exporter: 'x' },
      res,
      {},
    );
    expect(read().status).toBe(200);
    expect(log).toEqual(['primary']);
  });
});
