/**
 * sf-domain · CmService（设计 §3.4/§8：配置项登记 §8.1、双库 git 映射 §8.2/ADR-06、
 * 基线 §8.4（不可原地修改）、发布 §8.2/§8.3（RL-<NNN> 不可变快照，只增不改；正式发布单独授权 REQ-014））。
 * API（§10.2）：registerCI/bumpVersion/createBaseline/compare/publishRelease/listReleases。
 */
import type { Baseline, Release } from '../core/types.js';
import { AUDIT_ACTIONS, type StorageAdapter } from '../core/storage-interface.js';
import { EventBus } from '../core/events.js';
import type { GitService } from '../core/ports.js';
import { NotFoundError, ValidationError } from '../core/errors.js';

export interface ConfigItem {
  ciId: string;
  name: string;
  type: 'document' | 'code-module' | 'test-suite' | 'build-script' | 'template';
  stageId?: string;
  workItemId?: string;
  owner: string;
  currentVersion: string;
  baselineVersion?: string;
  updatedAt: string;
}

export interface CmServiceOptions {
  actor?: string;
  role?: string;
  now?: () => string;
  /** 基线 git tag 锚定（§8.2；E1 已解除——GitHub Desktop 内置 git 可用时注入）。 */
  git?: GitService;
  gitCwd?: string;
  /** 版本确认状态查询（基线创建条件：关联产物全部已确认）。 */
  isVersionConfirmed?: (artifactId: string, version: string) => Promise<boolean>;
  /** 未决致命/严重意见查询（基线创建条件）。 */
  hasOpenFatalOpinions?: (artifactId: string) => Promise<boolean>;
}

function versionKey(version: string): number[] {
  const match = /v?(\d+)\.(\d+)/.exec(version);
  if (!match) return [];
  return [Number.parseInt(match[1] as string, 10), Number.parseInt(match[2] as string, 10)];
}

function versionGreater(a: string, b: string): boolean {
  const ka = versionKey(a);
  const kb = versionKey(b);
  if (ka.length < 2 || kb.length < 2) return false;
  if ((ka[0] ?? 0) !== (kb[0] ?? 0)) return (ka[0] ?? 0) > (kb[0] ?? 0);
  return (ka[1] ?? 0) > (kb[1] ?? 0);
}

export class CmService {
  private readonly storage: StorageAdapter;
  private readonly eventBus: EventBus;
  private readonly actor: string;
  private readonly role: string;
  private readonly now: () => string;
  private readonly git: GitService | undefined;
  private readonly gitCwd: string;
  private readonly isVersionConfirmed: CmServiceOptions['isVersionConfirmed'];
  private readonly hasOpenFatalOpinions: CmServiceOptions['hasOpenFatalOpinions'];

  constructor(storage: StorageAdapter, eventBus: EventBus, options?: CmServiceOptions) {
    this.storage = storage;
    this.eventBus = eventBus;
    this.actor = options?.actor ?? 'sf-cm-service';
    this.role = options?.role ?? 'agent(cm-service)';
    this.now = options?.now ?? (() => new Date().toISOString());
    this.git = options?.git;
    this.gitCwd = options?.gitCwd ?? '.';
    this.isVersionConfirmed = options?.isVersionConfirmed;
    this.hasOpenFatalOpinions = options?.hasOpenFatalOpinions;
  }

  async registerCI(input: Omit<ConfigItem, 'updatedAt'> & { ciId?: string }): Promise<ConfigItem> {
    const ciId = input.ciId ?? `CI-${input.name}`;
    const existing = await this.storage.readJson<ConfigItem>(`process/config-items/${ciId}.json`);
    if (existing) throw new ValidationError([`config item already registered: ${ciId} (§8.1 产物首次落盘即登记；变更走 bumpVersion)`]);
    const item: ConfigItem = { ...input, ciId, updatedAt: this.now() };
    await this.storage.writeJson(`process/config-items/${ciId}.json`, item);
    await this.audit('cm.register', ciId, undefined, `version=${item.currentVersion}`, `type=${item.type} owner=${item.owner}`, undefined);
    return item;
  }

  /** 版本递增（§8.3：只增不改；历史版本保留，支持任意回溯与对比）。 */
  async bumpVersion(ciId: string, newVersion: string, reason?: string): Promise<ConfigItem> {
    const path = `process/config-items/${ciId}.json`;
    const loaded = await this.storage.readJson<ConfigItem>(path);
    if (!loaded) throw new NotFoundError('config item', ciId);
    const current = loaded.data.currentVersion;
    if (!versionGreater(newVersion, current)) {
      throw new ValidationError([`${ciId}: version must only increase (§8.3): ${current} → ${newVersion} rejected`]);
    }
    loaded.data.currentVersion = newVersion;
    loaded.data.updatedAt = this.now();
    await this.storage.writeJson(path, loaded.data, loaded.revision);
    await this.audit('cm.bump', ciId, `version=${current}`, `version=${newVersion}`, reason ?? '', undefined);
    this.eventBus.emit('audit.appended', { action: 'cm.bump', ciId }, loaded.data.updatedAt);
    return loaded.data;
  }

  async getConfigItem(ciId: string): Promise<ConfigItem | null> {
    const loaded = await this.storage.readJson<ConfigItem>(`process/config-items/${ciId}.json`);
    return loaded?.data ?? null;
  }

  /** 基线创建（§8.4：关联产物全部已确认且无未决致命/严重意见；记录创建人/依据/纳入清单；不可原地修改）。 */
  async createBaseline(input: {
    baselineId?: string;
    basis: string;
    artifactVersions: string[];
    createdBy: string;
    note?: string;
    gitTag?: string;
    dialogRef?: string;
  }): Promise<Baseline> {
    if (!input.basis) throw new ValidationError(['baseline requires confirmation-record basis (§8.4/ADR-05)']);
    if (this.isVersionConfirmed) {
      for (const ref of input.artifactVersions) {
        const [artifactId, version] = ref.split('@');
        if (!artifactId || !version) throw new ValidationError([`artifact version ref invalid: ${ref} (expect artifactId@version)`]);
        const confirmed = await this.isVersionConfirmed(artifactId, version);
        if (!confirmed) throw new ValidationError([`baseline requires all artifact versions confirmed (§8.4): ${ref} not confirmed`]);
      }
    }
    if (this.hasOpenFatalOpinions) {
      const artifactIds = new Set(input.artifactVersions.map(ref => ref.split('@')[0] as string));
      for (const artifactId of artifactIds) {
        if (await this.hasOpenFatalOpinions(artifactId)) {
          throw new ValidationError([`baseline blocked by open fatal/critical opinions on ${artifactId} (§8.4)`]);
        }
      }
    }
    const existingIds = (await this.storage.listDir('process/baselines'))
      .filter(name => name.endsWith('.json'))
      .map(name => name.slice(0, -5));
    let max = 0;
    for (const id of existingIds) {
      const match = /^B(\d+)$/.exec(id);
      if (match && match[1]) max = Math.max(max, Number.parseInt(match[1], 10));
    }
    const baselineId = input.baselineId ?? `B${max + 1}`;
    if (existingIds.includes(baselineId)) {
      throw new ValidationError([`baseline already exists: ${baselineId} (§8.4 基线不可原地修改；新基线用新编号)`]);
    }
    const baseline: Baseline = {
      baselineId,
      createdAt: this.now(),
      createdBy: input.createdBy,
      basis: input.basis,
      artifactVersions: input.artifactVersions,
      gitTag: input.gitTag ?? baselineId,
      note: input.note,
    };
    if (this.git) {
      try {
        await this.git.tag(this.gitCwd, baseline.gitTag as string, { message: `baseline ${baselineId}` });
      } catch (err) {
        // git tag 锚定失败不阻断基线记录，但如实标注（REQ-013 诚实记录）。
        baseline.note = `${baseline.note ?? ''} | git tag anchor failed: ${String(err)}`.trim();
      }
    } else {
      baseline.note = `${baseline.note ?? ''} | git tag anchor pending (git unavailable)`.trim();
    }
    await this.storage.writeJson(`process/baselines/${baselineId}.json`, baseline);
    await this.audit(AUDIT_ACTIONS.baselineCreated, baselineId, undefined, `versions=${input.artifactVersions.join(',')}`, `basis=${input.basis} createdBy=${input.createdBy}`, input.dialogRef);
    this.eventBus.emit('baseline.created', { baselineId }, baseline.createdAt);
    return baseline;
  }

  async getBaseline(baselineId: string): Promise<Baseline | null> {
    const loaded = await this.storage.readJson<Baseline>(`process/baselines/${baselineId}.json`);
    return loaded?.data ?? null;
  }

  async listBaselines(): Promise<Baseline[]> {
    const names = await this.storage.listDir('process/baselines');
    const result: Baseline[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const loaded = await this.storage.readJson<Baseline>(`process/baselines/${name}`);
      if (loaded) result.push(loaded.data);
    }
    return result;
  }

  /** 任意两基线/版本差异清单（§8.4）。 */
  async compare(a: string, b: string): Promise<{ onlyInA: string[]; onlyInB: string[]; common: string[] }> {
    const baselineA = await this.getBaseline(a);
    const baselineB = await this.getBaseline(b);
    if (!baselineA) throw new NotFoundError('baseline', a);
    if (!baselineB) throw new NotFoundError('baseline', b);
    const setA = new Set(baselineA.artifactVersions);
    const setB = new Set(baselineB.artifactVersions);
    return {
      onlyInA: baselineA.artifactVersions.filter(ref => !setB.has(ref)),
      onlyInB: baselineB.artifactVersions.filter(ref => !setA.has(ref)),
      common: baselineA.artifactVersions.filter(ref => setB.has(ref)),
    };
  }

  /** 发布（§8.2：发布库=不可变快照集合；RL-<NNN> 顺序号；只增不改；REQ-014 正式发布须单独授权）。 */
  async publishRelease(input: {
    tag?: string;
    notes: string;
    includedVersions: string[];
    releasedBy: string;
    authorizationRef: string;
    baselineId?: string;
    snapshotFiles: Array<{ source: string; name?: string }>;
    dialogRef?: string;
  }): Promise<Release> {
    if (!input.authorizationRef) {
      throw new ValidationError(['release requires separate authorization record (REQ-014：正式发布须单独授权；合并不自动触发发布)']);
    }
    const names = await this.storage.listDir('releases');
    let max = 0;
    for (const name of names) {
      const match = /^RL-(\d+)$/.exec(name);
      if (match && match[1]) max = Math.max(max, Number.parseInt(match[1], 10));
    }
    const releaseId = `RL-${String(max + 1).padStart(3, '0')}`;
    if (names.includes(releaseId)) throw new ValidationError([`release already exists: ${releaseId} (§8.3 发布号与快照只增不改)`]);
    const snapshotDir = `releases/${releaseId}/snapshots`;
    const fileNames: string[] = [];
    for (const [index, file] of input.snapshotFiles.entries()) {
      const content = await this.storage.readText(file.source);
      if (content === null) throw new NotFoundError('snapshot source', file.source);
      const name = file.name ?? file.source.split('/').pop() ?? `file-${index}`;
      await this.storage.writeText(`${snapshotDir}/${name}`, content);
      fileNames.push(name);
    }
    const release: Release = {
      releaseId,
      tag: input.tag,
      notes: input.notes,
      includedVersions: input.includedVersions,
      releasedBy: input.releasedBy,
      releasedAt: this.now(),
      baselineId: input.baselineId,
      authorizationRef: input.authorizationRef,
      snapshotDir,
    };
    const manifest = { ...release, files: fileNames };
    await this.storage.writeJson(`releases/${releaseId}/manifest.json`, manifest);
    await this.audit(AUDIT_ACTIONS.releaseCreated, releaseId, undefined, `tag=${input.tag ?? '-'} versions=${input.includedVersions.join(',')}`, `releasedBy=${input.releasedBy} authorization=${input.authorizationRef}`, input.dialogRef);
    if (this.git) {
      try {
        await this.git.tag(this.gitCwd, releaseId, { message: `release ${releaseId}` });
      } catch (err) {
        await this.audit('release.git-tag', releaseId, undefined, 'failed', String(err), input.dialogRef);
      }
    }
    this.eventBus.emit('release.created', { releaseId }, release.releasedAt);
    return release;
  }

  async listReleases(): Promise<Release[]> {
    const names = await this.storage.listDir('releases');
    const result: Release[] = [];
    for (const name of names) {
      const loaded = await this.storage.readJson<Release>(`releases/${name}/manifest.json`);
      if (loaded) result.push(loaded.data);
    }
    return result;
  }

  private async audit(action: string, object: string, before: string | undefined, after: string | undefined, reason: string | undefined, dialogRef: string | undefined): Promise<void> {
    const event = {
      ts: this.now(), actor: this.actor, role: this.role, action, object,
      before: before ?? '', after: after ?? '', reason: reason ?? '', dialogRef: dialogRef ?? '',
    };
    await this.storage.appendAudit(event);
  }
}