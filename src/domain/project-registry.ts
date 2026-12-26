/**
 * sf-domain · ProjectRegistry（设计 §3.4/§3.7，CR-004/REQ-026）：项目登记与工作区管理。
 * 新建项目=工作区根下创建项目目录并初始化工程结构（sf.json/process/artifacts，复用既有初始化语义）→登记→
 * 客户端经 DSH 原生链路开启绑定该工作区的新对话（createDirectory→workspaces.create→startSession，§3.7）。
 * 项目选择=读登记表切换工作区与会话（客户端 DSH 原生；服务端更新 lastOpenedAt 并留审计）。
 * 登记表：process/projects.json（当前工程根；记录 {projectId,name,rootPath,createdAt,lastOpenedAt}）。
 * 只登记不越权：create 的 rootPath 必须位于当前工程根之下（设计「工作区根下创建项目目录」）。
 */
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import type { StorageAdapter } from '../core/storage-interface.js';
import { AUDIT_ACTIONS } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import { ValidationError } from '../core/errors.js';

export interface ProjectRecord {
  projectId: string;
  name: string;
  rootPath: string;
  createdAt: string;
  lastOpenedAt: string;
}

interface ProjectsFile {
  projects: ProjectRecord[];
  updatedAt: string;
}

export interface ProjectRegistryOptions {
  /** 当前工程根（新项目默认创建于其下；缺省由 storage 推断不可用时 create 须显式 rootPath）。 */
  projectRoot?: string;
  actor?: string;
  role?: string;
  now?: () => string;
}

const PROJECT_FILE = 'process/projects.json';
const SKELETON_DIRS = [
  'process/workitems', 'process/changes', 'process/baselines', 'process/stages',
  'process/environment', 'process/artifacts',
  'artifacts/S01', 'artifacts/S02', 'artifacts/S03', 'artifacts/S04', 'artifacts/S05',
  'exports/history', 'dialogue', 'docs',
];

/** 项目名 → projectId slug（非字母数字 → '-'；中文保留；冲突调用方加后缀）。 */
export function projectSlug(name: string): string {
  const slug = name.trim().replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-+|-+$/g, '');
  return slug || 'project';
}

export class ProjectRegistry {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly projectRoot: string | undefined;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: ProjectRegistryOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.projectRoot = options?.projectRoot;
    this.actor = options?.actor ?? 'sf-project-registry';
    this.role = options?.role ?? 'agent(project-registry)';
    this.now = options?.now ?? (() => new Date().toISOString());
  }

  async list(): Promise<ProjectRecord[]> {
    const loaded = await this.storage.readJson<ProjectsFile>(PROJECT_FILE).catch(() => null);
    return loaded?.data?.projects ?? [];
  }

  async get(projectId: string): Promise<ProjectRecord | null> {
    const projects = await this.list();
    return projects.find(record => record.projectId === projectId) ?? null;
  }

  private async write(projects: ProjectRecord[]): Promise<void> {
    const file: ProjectsFile = { projects, updatedAt: this.now() };
    await this.storage.writeJson(PROJECT_FILE, file);
  }

  private async audit(action: string, object: string, before: string, after: string, reason: string, dialogRef?: string): Promise<void> {
    await this.storage.appendAudit({
      ts: this.now(), actor: this.actor, role: this.role, action, object,
      before, after, reason, dialogRef: dialogRef ?? '',
    });
  }

  /**
   * 新建项目：工作区根下创建项目目录 + 初始化工程结构（sf.json/process/artifacts 骨架）+ 登记 + 审计。
   * rootPath 缺省=当前工程根/<name>；必须位于当前工程根之下（越界拒绝——REQ-016 写路径不变）。
   */
  async create(input: { name: string; rootPath?: string; dialogRef?: string }): Promise<ProjectRecord> {
    const name = input.name.trim();
    if (!name) throw new ValidationError(['ProjectRegistry.create: name required']);
    if (!this.projectRoot) throw new ValidationError(['ProjectRegistry.create: projectRoot unavailable']);
    const base = path.resolve(this.projectRoot);
    const projects = await this.list();
    // projectId 冲突 → 后缀消解（仅查 projectId——2026-12-26 缺陷修复：原循环条件含 rootPath===requested，
    // 同名项目默认 rootPath 相同 → 条件恒真 → 死循环挂起 vitest）。
    let projectId = projectSlug(name);
    if (projects.some(record => record.projectId === projectId)) {
      let suffix = 2;
      while (projects.some(record => record.projectId === `${projectId}-${suffix}`)) suffix += 1;
      projectId = `${projectId}-${suffix}`;
    }
    // rootPath 跟随最终 projectId（默认=工作区根/<projectId>）；显式 rootPath 冲突直接拒绝。
    const requested = input.rootPath ? path.resolve(input.rootPath) : path.join(base, projectId);
    const relative = path.relative(base, requested);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ValidationError(['ProjectRegistry.create: rootPath must be under the current project root (design §3.7「工作区根下创建项目目录」)']);
    }
    if (projects.some(record => record.rootPath === requested)) {
      throw new ValidationError([`ProjectRegistry.create: rootPath already registered: ${requested}`]);
    }
    // 目录骨架（相对当前工程根的路径写入——storage  rooted at projectRoot）。
    const relRoot = relative === '' ? '.' : relative.replace(/\\/g, '/');
    const resolveRel = (rel: string): string => (relRoot === '.' ? rel : `${relRoot}/${rel}`);
    for (const dir of SKELETON_DIRS) {
      mkdirSync(path.join(base, resolveRel(dir)), { recursive: true });
    }
    const at = this.now();
    const sfJsonPath = resolveRel('sf.json');
    const existingSf = await this.storage.readJson<Record<string, unknown>>(sfJsonPath).catch(() => null);
    if (!existingSf) {
      await this.storage.writeJson(sfJsonPath, {
        schemaVersion: 1,
        projectId,
        name,
        processModel: 'waterfall-5',
        mode: 'standard',
        gatePolicy: 'machine-first',
        projectRoot: requested,
        locale: 'zh',
        budgetDefaults: {},
        riskDefaults: 'L2',
        workItems: [],
        createdAt: at,
        updatedAt: at,
      });
    }
    const record: ProjectRecord = { projectId, name, rootPath: requested, createdAt: at, lastOpenedAt: at };
    projects.push(record);
    await this.write(projects);
    await this.audit(AUDIT_ACTIONS.projectCreate, projectId, '未登记', `name=${name} rootPath=${requested}`, '工作区根下创建项目目录并初始化工程结构（设计 §3.7）', input.dialogRef);
    this.eventBus.emit('project.created', { projectId, name }, at);
    return record;
  }

  /** 项目选择（服务端半）：更新 lastOpenedAt + 审计；工作区/会话切换由客户端 DSH 原生完成。 */
  async select(projectId: string, dialogRef?: string): Promise<ProjectRecord> {
    const projects = await this.list();
    const record = projects.find(item => item.projectId === projectId);
    if (!record) throw new ValidationError([`ProjectRegistry.select: unknown project ${projectId}`]);
    const before = record.lastOpenedAt;
    record.lastOpenedAt = this.now();
    await this.write(projects);
    await this.audit(AUDIT_ACTIONS.projectSelect, projectId, `lastOpenedAt=${before}`, `lastOpenedAt=${record.lastOpenedAt}`, '项目选择：客户端切换工作区与会话（设计 §3.7）', dialogRef);
    this.eventBus.emit('project.selected', { projectId }, record.lastOpenedAt);
    return record;
  }
}