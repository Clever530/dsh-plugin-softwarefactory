/**
 * sf-domain · ProjectRegistry（设计 §3.4/§3.7，CR-004/REQ-026）：项目登记与工作区管理。
 * 新建项目=工作区根下创建项目目录并初始化工程结构（sf.json/process/artifacts，复用既有初始化语义）→登记→
 * 客户端经 DSH 原生链路开启绑定该工作区的新对话（createDirectory→workspaces.create→startSession，§3.7）。
 * 项目选择=读登记表切换工作区与会话（客户端 DSH 原生；服务端更新 lastOpenedAt 并留审计）。
 * 登记表：process/projects.json（当前工程根；记录 {projectId,name,rootPath,createdAt,lastOpenedAt}）。
 * 只登记不越权：create 的 rootPath 必须位于当前工程根之下（设计「工作区根下创建项目目录」）。
 */
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

export interface CreateProjectResult {
  project: ProjectRecord;
  /** true=新建登记；false=名称命中既有项目（已关联，未重复创建）。 */
  created: boolean;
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
/** 工程骨架目录（create 与面板 init-project 共用；routes 层 import 复用）。 */
export const SKELETON_DIRS = [
  'process/workitems', 'process/changes', 'process/baselines', 'process/stages',
  'process/environment', 'process/artifacts',
  'artifacts/S01', 'artifacts/S02', 'artifacts/S03', 'artifacts/S04', 'artifacts/S05',
  'exports/history', 'dialogue', 'docs',
];

/** 文件系统禁止字符（Windows 目录名非法字符 + 控制字符）。 */
const FORBIDDEN_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/;
/** Windows 系统保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，不区分大小写）。 */
const RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

/**
 * 项目名 → projectId（2026-12-26 用户缺陷修复 3）：保持原有名称（含空格等合法字符），不再连字符化。
 * 仅校验目录名 / DSH 工作区起名要求：非空、不含禁止字符、非系统保留名、不以句点结尾；不满足时如实抛错
 * （不静默改写）。DSH 工作区按 path 幂等注册、标题取目录名（rename 仅要求「唯一且非空」），空格不违反宿主要求。
 */
export function projectSlug(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new ValidationError(['ProjectRegistry: 项目名不能为空']);
  if (FORBIDDEN_NAME_CHARS.test(trimmed)) {
    throw new ValidationError(['ProjectRegistry: 项目名不能包含 \\ / : * ? " < > | 或控制字符']);
  }
  if (trimmed.endsWith('.')) {
    throw new ValidationError(['ProjectRegistry: 项目名不能以句点结尾（文件系统会剥离尾随句点，导致名称与目录不一致）']);
  }
  if (RESERVED_NAME.test(trimmed)) {
    throw new ValidationError(['ProjectRegistry: 项目名不能使用系统保留名（CON/PRN/AUX/NUL/COM*/LPT*）']);
  }
  return trimmed;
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

  /**
   * 祖先注册表联合视图（缺陷①修复，conv:2026-12-27T12:35 用户 bug 报告+裁决「不开 CR 直接修」）：
   * 联合=当前根注册表 + 直接父根 process/projects.json（近者优先，按 projectId 去重）。
   * 背景：登记表按工程根存放，子项目工作区只见自身空注册表 → 已登记项目不可见（bug ①「进去之后无法看到项目」）；
   * 联合使「工作区可见项目」跨工作区一致（设计 §3.4 登记语义扩展，缺陷修复不另开 CR）。
   * 扫描限直接父根一层（设计 §3.7 项目创建于工作区根下一层；深层嵌套项目自其工作区会话不可见——如实记录限制，
   * 由工作区根会话的联合视图覆盖）；父根注册表缺失/损坏防御式跳过。
   * 父根经 fs 读取（storage rooted at 当前工程根，不可跨根）。
   */
  async listUnion(): Promise<ProjectRecord[]> {
    const seen = new Map<string, ProjectRecord>();
    const push = (records: ProjectRecord[]): void => {
      for (const record of records) if (!seen.has(record.projectId)) seen.set(record.projectId, record);
    };
    push(await this.list());
    if (!this.projectRoot) return [...seen.values()];
    const dir = path.dirname(path.resolve(this.projectRoot));
    try {
      const parsed = JSON.parse(readFileSync(path.join(dir, 'process', 'projects.json'), 'utf8')) as ProjectsFile;
      if (Array.isArray(parsed.projects)) push(parsed.projects);
    } catch { /* 父根注册表缺失/损坏：跳过（防御式降级） */ }
    return [...seen.values()];
  }

  /** 祖先根链（当前根+直接父根，一层）：工作区级重名检测用（缺陷①修复，用户裁决机制；同 listUnion 限一层）。 */
  private ancestorRoots(): string[] {
    if (!this.projectRoot) return [];
    const base = path.resolve(this.projectRoot);
    const parent = path.dirname(base);
    return parent === base ? [base] : [base, parent];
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
   * 同名关联（2026-12-26 用户缺陷修复 2）：名称命中既有项目 → 不重复创建，直接关联（select 语义）返回。
   */
  async create(input: { name: string; rootPath?: string; dialogRef?: string }): Promise<CreateProjectResult> {
    const name = input.name.trim();
    if (!name) throw new ValidationError(['ProjectRegistry.create: name required']);
    if (!this.projectRoot) throw new ValidationError(['ProjectRegistry.create: projectRoot unavailable']);
    const base = path.resolve(this.projectRoot);
    const projects = await this.listUnion();
    // 项目名合法性校验 + projectId（保持原名；非法名在此抛错——用户缺陷修复 3）。
    const requestedId = projectSlug(name);
    // 同名关联：名称（或 projectId）命中既有项目 → 不新建目录/登记，指向既有项目返回。
    // 缺陷①修复（用户裁决：「有重名项目→将插件指向该工作区所在文件夹」）：记录在当前注册表→select 语义；
    // 仅在祖先注册表→复制登记进当前注册表（指向）+lastOpenedAt；均不创建目录。
    const existing = projects.find(record => record.name === name || record.projectId === requestedId);
    if (existing) {
      const at = this.now();
      const current = await this.list();
      let record = current.find(item => item.projectId === existing.projectId);
      if (!record) {
        record = { ...existing, lastOpenedAt: at };
        await this.write([...current, record]);
        await this.audit(AUDIT_ACTIONS.projectSelect, existing.projectId, `仅祖先注册表 rootPath=${existing.rootPath}`, `复制登记进当前注册表（指向）rootPath=${record.rootPath}`, '缺陷①修复：工作区级重名关联指向（conv:2026-12-27T12:35 用户裁决）', input.dialogRef);
      } else {
        record.lastOpenedAt = at;
        await this.write(current);
        await this.audit(AUDIT_ACTIONS.projectSelect, existing.projectId, 'lastOpenedAt 更新', `lastOpenedAt=${record.lastOpenedAt}`, '同名关联（select 语义）', input.dialogRef);
      }
      this.eventBus.emit('project.selected', { projectId: existing.projectId }, record.lastOpenedAt);
      return { project: record, created: false };
    }
    // projectId 冲突 → 后缀消解（同名已在上方关联；此处仅防极端 projectId 碰撞；保持原名）。
    let projectId = requestedId;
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
    // 工作区级结构存在性检查（缺陷①修复，用户裁决：「检测文件结构，如果存在则不新建，不存在则新建文件结构」）：
    // ① 默认目标目录已有 sf.json → 结构存在 → 不新建：登记并指向（不触碰目录）；
    // ② 祖先根下 <requestedId> 已有 sf.json 且未登记 → 同上（指向既有文件夹，不嵌套创建）；
    // ③ 目录存在但 sf.json 缺失 → 落入下方创建流程（补结构，幂等不触碰既有文件）。
    const defaultTarget = path.join(base, projectId);
    if (existsSync(path.join(defaultTarget, 'sf.json'))) {
      const at = this.now();
      const record: ProjectRecord = { projectId, name, rootPath: defaultTarget, createdAt: at, lastOpenedAt: at };
      await this.write([...(await this.list()), record]);
      await this.audit(AUDIT_ACTIONS.projectCreate, projectId, '未登记（工作区同名目录结构已存在）', `登记并指向 rootPath=${defaultTarget}（不新建）`, '缺陷①修复：结构存在不新建（conv:2026-12-27T12:35 用户裁决）', input.dialogRef);
      this.eventBus.emit('project.created', { projectId, name }, at);
      return { project: record, created: false };
    }
    for (const root of this.ancestorRoots()) {
      const candidate = path.join(root, requestedId);
      if (path.resolve(candidate) === defaultTarget) continue;
      if (!existsSync(path.join(candidate, 'sf.json'))) continue;
      const at = this.now();
      const record: ProjectRecord = { projectId, name, rootPath: candidate, createdAt: at, lastOpenedAt: at };
      await this.write([...(await this.list()), record]);
      await this.audit(AUDIT_ACTIONS.projectCreate, projectId, '未登记（工作区祖先根同名目录结构已存在）', `登记并指向 rootPath=${candidate}（不新建）`, '缺陷①修复：工作区级重名检测指向（conv:2026-12-27T12:35 用户裁决）', input.dialogRef);
      this.eventBus.emit('project.created', { projectId, name }, at);
      return { project: record, created: false };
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
    return { project: record, created: true };
  }

  /**
   * 项目选择（服务端半）：更新 lastOpenedAt + 审计；工作区/会话切换由客户端 DSH 原生完成（设计 §3.7）。
   * 缺陷③修复（conv:2026-12-28T20:22 用户报告：联合视图条目无法选择/删除）：select 原只读当前根注册表 →
   * 仅存于祖先注册表的条目（联合视图可见）抛 unknown project。现：仅祖先注册表条目复制登记进当前注册表
   * （指向语义，同 create 同名关联先例）后可选；不触碰祖先注册表与磁盘数据。
   */
  async select(projectId: string, dialogRef?: string): Promise<ProjectRecord> {
    const projects = await this.list();
    let record = projects.find(item => item.projectId === projectId);
    if (record) {
      const before = record.lastOpenedAt;
      record.lastOpenedAt = this.now();
      await this.write(projects);
      await this.audit(AUDIT_ACTIONS.projectSelect, projectId, `lastOpenedAt=${before}`, `lastOpenedAt=${record.lastOpenedAt}`, '项目选择：客户端切换工作区与会话（设计 §3.7）', dialogRef);
      this.eventBus.emit('project.selected', { projectId }, record.lastOpenedAt);
      return record;
    }
    const union = await this.listUnion();
    const existing = union.find(item => item.projectId === projectId);
    if (!existing) throw new ValidationError([`ProjectRegistry.select: unknown project ${projectId}`]);
    record = { ...existing, lastOpenedAt: this.now() };
    await this.write([...projects, record]);
    await this.audit(AUDIT_ACTIONS.projectSelect, projectId, `仅祖先注册表 rootPath=${existing.rootPath}`, `复制登记进当前注册表（指向）rootPath=${record.rootPath}`, '缺陷③修复：联合视图条目选择=复制登记指向（同 create 同名关联语义；conv:2026-12-28T20:22 用户报告）', dialogRef);
    this.eventBus.emit('project.selected', { projectId }, record.lastOpenedAt);
    return record;
  }

  /**
   * 项目删除（仅注销登记）：从登记表移除记录 + 审计；磁盘文件保留。
   * 红线约束（REQ-017）：删除真实数据须显式授权——本方法只移除登记，不触碰项目目录；
   * 目录清理须用户在文件系统另行操作（客户端确认文案如实说明）。
   * 缺陷③修复（conv:2026-12-28T20:22 用户报告）：联合视图条目可能仅存于祖先注册表（或当前+祖先并存）——
   * 仅注销当前注册表会让祖先副本经联合视图重新浮现（「删除无效」观感）。注销范围=当前+直接父根注册表中
   * 该 projectId 的全部副本（仅注销登记，REQ-017；父根经 fs 直写，同 listUnion 父根读取路径，原子写 temp+rename）。
   */
  async remove(projectId: string, dialogRef?: string): Promise<void> {
    const projects = await this.list();
    const record = projects.find(item => item.projectId === projectId);
    if (record) {
      await this.write(projects.filter(item => item.projectId !== projectId));
      await this.audit(
        AUDIT_ACTIONS.projectRemove, projectId,
        `name=${record.name} rootPath=${record.rootPath}`, '已注销登记（当前注册表；磁盘文件保留）',
        '需求提出者工作区删除项目：仅移除登记记录，项目目录保留（REQ-017 红线：不删除真实数据）', dialogRef,
      );
    }
    const removedAncestor = await this.removeAncestorRecord(projectId, dialogRef);
    if (!record && !removedAncestor) throw new ValidationError([`ProjectRegistry.remove: unknown project ${projectId}`]);
    this.eventBus.emit('project.removed', { projectId }, this.now());
  }

  /**
   * 缺陷③修复辅助：注销直接父根注册表中的 projectId 副本（仅注销登记，磁盘保留，REQ-017）。
   * 父根经 fs 读写（storage rooted at 当前工程根，不可跨根——同 listUnion 约束）；缺失/损坏防御式降级返回 false。
   */
  private async removeAncestorRecord(projectId: string, dialogRef?: string): Promise<boolean> {
    if (!this.projectRoot) return false;
    const dir = path.dirname(path.resolve(this.projectRoot));
    const file = path.join(dir, 'process', 'projects.json');
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as ProjectsFile;
      if (!Array.isArray(parsed.projects)) return false;
      const target = parsed.projects.find(item => item.projectId === projectId);
      if (!target) return false;
      parsed.projects = parsed.projects.filter(item => item.projectId !== projectId);
      parsed.updatedAt = this.now();
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(parsed, null, 2), 'utf8');
      renameSync(tmp, file);
      await this.audit(
        AUDIT_ACTIONS.projectRemove, `${dir}/process/projects.json#${projectId}`,
        `name=${target.name} rootPath=${target.rootPath}`, '已注销登记（祖先注册表；磁盘文件保留）',
        '缺陷③修复：联合视图条目删除=注销所在注册表副本（仅登记，REQ-017；conv:2026-12-28T20:22 用户报告）', dialogRef,
      );
      return true;
    } catch {
      return false; // 父注册表缺失/损坏/不可写：防御式降级（同 listUnion），调用方按未登记路径处理
    }
  }
}
